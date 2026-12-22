import { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { AxiosError, AxiosHeaders, type InternalAxiosRequestConfig } from "axios";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ActivityLocationField,
  type ActivityLocationValue,
} from "@/features/trips/presentation/activity-location-field";
import { DestinationPicker } from "@/features/trips/presentation/destination-picker";
import { bff } from "@/shared/http/bff-client";

type PendingRequest = {
  key: string;
  signal: InternalAxiosRequestConfig["signal"];
  reply: (data: unknown) => void;
  fail: (status: number) => void;
};

const originalAdapter = bff.defaults.adapter;
let requests: PendingRequest[];

function request(key: string): PendingRequest {
  const found = requests.find((item) => item.key === key);
  if (!found) throw new Error(`No request for ${key}; saw ${requests.map((item) => item.key).join(", ")}`);
  return found;
}

const settle = (run: () => void) => act(async () => {
  run();
  await vi.advanceTimersByTimeAsync(0);
});
const debounce = () => act(() => vi.advanceTimersByTimeAsync(300));

const HOI_AN = { provider: "here", provider_id: "here:hoi-an", title: "Hoi An", subtitle: "Quang Nam" };
const HA_NOI = { provider: "here", provider_id: "here:ha-noi", title: "Ha Noi", subtitle: "Viet Nam" };
const HOI_AN_DETAILS = {
  destination: "Hoi An, Quang Nam",
  destination_provider: "here",
  destination_provider_id: "here:hoi-an",
  destination_lat: 15.88,
  destination_lng: 108.33,
  destination_country_code: "VN",
};

function ActivityHarness({ onChange }: { onChange: (value: ActivityLocationValue) => void }) {
  const [value, setValue] = useState<ActivityLocationValue>({ label: "", place: null });
  return (
    <ActivityLocationField value={value} onChange={(next) => { setValue(next); onChange(next); }} />
  );
}

describe.each([
  {
    name: "ActivityLocationField",
    Field: ActivityHarness,
    withoutPosition: {
      label: "Hoi An",
      place: {
        provider: "here", provider_id: "here:hoi-an", title: "Hoi An", address: "Quang Nam", lat: null, lng: null,
      },
    },
  },
  {
    name: "DestinationPicker",
    Field: DestinationPicker,
    withoutPosition: {
      destination: "Hoi An, Quang Nam",
      destination_provider: "here",
      destination_provider_id: "here:hoi-an",
      destination_lat: null,
      destination_lng: null,
      destination_country_code: "",
    },
  },
])("$name over HTTP", ({ Field, withoutPosition }) => {
  const onChange = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    onChange.mockReset();
    requests = [];
    // Replies ignore abort on purpose, so a late response can still arrive.
    bff.defaults.adapter = (config) => new Promise((resolve, reject) => {
      const response = (status: number, data: unknown) => ({
        status, statusText: "", data, headers: new AxiosHeaders(), config,
      });
      requests.push({
        key: config.params.q ?? config.params.id,
        signal: config.signal,
        reply: (data) => resolve(response(200, data)),
        fail: (status) => reject(new AxiosError(
          "Request failed", "ERR_BAD_RESPONSE", config, null, response(status, { detail: "Unavailable." }),
        )),
      });
    });
  });

  afterEach(() => {
    bff.defaults.adapter = originalAdapter;
    vi.useRealTimers();
  });

  async function openHoiAn() {
    render(<Field onChange={onChange} />);
    const field = screen.getByRole("combobox");
    fireEvent.change(field, { target: { value: "Hoi" } });
    await debounce();
    await settle(() => request("Hoi").reply({ suggestions: [HOI_AN] }));
    return field;
  }

  it("drops old choices as soon as the text changes", async () => {
    const field = await openHoiAn();
    fireEvent.keyDown(field, { key: "ArrowDown" });
    expect(field).toHaveAttribute("aria-activedescendant", screen.getByRole("option").id);

    fireEvent.change(field, { target: { value: "Ha Noi" } });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(field).toHaveAttribute("aria-expanded", "false");
    expect(field).not.toHaveAttribute("aria-activedescendant");
    fireEvent.keyDown(field, { key: "Enter" });
    await debounce();

    expect(field).toHaveValue("Ha Noi");
    expect(requests.map((item) => item.key)).toEqual(["Hoi", "Ha Noi"]);
  });

  it("ignores suggestions that arrive after a newer query", async () => {
    render(<Field onChange={onChange} />);
    const field = screen.getByRole("combobox");
    fireEvent.change(field, { target: { value: "Hoi" } });
    await debounce();
    fireEvent.change(field, { target: { value: "Ha Noi" } });
    await debounce();
    expect(request("Hoi").signal?.aborted).toBe(true);

    await settle(() => request("Ha Noi").reply({ suggestions: [HA_NOI] }));
    await settle(() => request("Hoi").reply({ suggestions: [HOI_AN] }));

    expect(screen.getAllByRole("option")).toHaveLength(1);
    expect(screen.getByRole("option", { name: /Ha Noi/ })).toBeInTheDocument();
  });

  it("treats a lookup canceled by typing as canceled, not failed", async () => {
    const field = await openHoiAn();
    await settle(() => { fireEvent.mouseDown(screen.getByRole("option")); });
    fireEvent.change(field, { target: { value: "My hotel" } });
    expect(request("here:hoi-an").signal?.aborted).toBe(true);
    const calls = onChange.mock.calls.length;

    await settle(() => request("here:hoi-an").reply(HOI_AN_DETAILS));

    expect(field).toHaveValue("My hotel");
    expect(onChange).toHaveBeenCalledTimes(calls);
    expect(screen.queryByText(/unavailable/i)).toBeNull();
  });

  it("keeps the chosen place without coordinates and says so when lookup returns 503", async () => {
    const field = await openHoiAn();
    await settle(() => { fireEvent.mouseDown(screen.getByRole("option")); });
    await settle(() => request("here:hoi-an").fail(503));

    expect(onChange).toHaveBeenLastCalledWith(withoutPosition);
    expect(field).toHaveAccessibleDescription(/^Map position is unavailable\./);

    fireEvent.change(field, { target: { value: "My hotel" } });
    expect(screen.queryByText(/unavailable/i)).toBeNull();
  });
});
