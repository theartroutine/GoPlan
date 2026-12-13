import { useState } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  ActivityLocationField,
  type ActivityLocationValue,
} from "@/features/trips/presentation/activity-location-field";
import {
  bffLookupLocation,
  bffSuggestLocations,
  LocationSearchError,
} from "@/features/trips/infrastructure/location-search-api";

vi.mock("@/features/trips/infrastructure/location-search-api", () => {
  class MockLocationSearchError extends Error {
    status?: number;

    constructor(message: string, options: { status?: number } = {}) {
      super(message);
      this.name = "LocationSearchError";
      this.status = options.status;
    }
  }

  return {
    bffLookupLocation: vi.fn(),
    bffSuggestLocations: vi.fn(),
    LocationSearchError: MockLocationSearchError,
  };
});

function Harness({
  initial,
  onChange,
}: {
  initial: ActivityLocationValue;
  onChange: (value: ActivityLocationValue) => void;
}) {
  const [value, setValue] = useState(initial);

  return (
    <ActivityLocationField
      value={value}
      onChange={(nextValue) => {
        setValue(nextValue);
        onChange(nextValue);
      }}
    />
  );
}

describe("ActivityLocationField", () => {
  beforeEach(() => {
    vi.mocked(bffSuggestLocations).mockReset();
    vi.mocked(bffLookupLocation).mockReset();
  });

  it("emits manual location when text is typed without selecting a suggestion", () => {
    const onChange = vi.fn();
    render(<Harness initial={{ label: "", place: null }} onChange={onChange} />);

    fireEvent.change(screen.getByLabelText("Location"), { target: { value: "Hotel lobby" } });

    expect(onChange).toHaveBeenLastCalledWith({
      label: "Hotel lobby",
      place: null,
    } satisfies ActivityLocationValue);
  });

  it("keeps keyboard selection visible and dismisses the list when focus leaves the field", async () => {
    vi.mocked(bffSuggestLocations).mockResolvedValue([
      { provider: "here", provider_id: "one", title: "Hội An", subtitle: "Việt Nam" },
      { provider: "here", provider_id: "two", title: "Hội An Market", subtitle: "Việt Nam" },
    ]);
    render(<Harness initial={{ label: "", place: null }} onChange={vi.fn()} />);
    const field = screen.getByRole("combobox", { name: "Location" });
    fireEvent.change(field, { target: { value: "Hội" } });
    const options = await screen.findAllByRole("option");
    const scroll = vi.fn();
    options[1].scrollIntoView = scroll;
    fireEvent.keyDown(field, { key: "ArrowDown" });
    fireEvent.keyDown(field, { key: "ArrowDown" });
    expect(field).toHaveAttribute("aria-activedescendant", options[1].id);
    expect(scroll).toHaveBeenCalledWith({ block: "nearest" });
    fireEvent.blur(field);
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(field).not.toHaveAttribute("aria-activedescendant");
    expect(field).toHaveValue("Hội");
  });

  it("does not suggest locations for an initial manual value until the user edits it", async () => {
    vi.mocked(bffSuggestLocations).mockResolvedValue([]);
    const onChange = vi.fn();
    render(<Harness initial={{ label: "Hotel lobby", place: null }} onChange={onChange} />);

    await new Promise((resolve) => setTimeout(resolve, 350));

    expect(screen.getByLabelText("Location").getAttribute("aria-expanded")).toBe("false");
    expect(bffSuggestLocations).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("Location"), { target: { value: "Hotel lobby main" } });

    await waitFor(() => {
      expect(bffSuggestLocations).toHaveBeenCalledWith("Hotel lobby main", expect.any(AbortSignal));
    });
  });

  it("emits structured HERE place after suggestion selection", async () => {
    vi.mocked(bffSuggestLocations).mockResolvedValue([
      { provider: "here", provider_id: "here:1", title: "Ho Xuan Huong", subtitle: "Da Lat" },
    ]);
    vi.mocked(bffLookupLocation).mockResolvedValue({
      destination: "Ho Xuan Huong, Da Lat",
      destination_provider: "here",
      destination_provider_id: "here:1",
      destination_lat: 11.94,
      destination_lng: 108.45,
      destination_country_code: "VN",
    });
    const onChange = vi.fn();
    render(<Harness initial={{ label: "", place: null }} onChange={onChange} />);

    fireEvent.change(screen.getByLabelText("Location"), { target: { value: "Ho Xuan" } });
    await waitFor(() => expect(bffSuggestLocations).toHaveBeenCalledWith("Ho Xuan", expect.any(AbortSignal)));
    fireEvent.mouseDown(await screen.findByText("Ho Xuan Huong"));
    await waitFor(() => expect(bffLookupLocation).toHaveBeenCalledWith("here:1", expect.any(AbortSignal)));

    expect(onChange).toHaveBeenLastCalledWith({
      label: "Ho Xuan Huong",
      place: {
        provider: "here",
        provider_id: "here:1",
        title: "Ho Xuan Huong",
        address: "Ho Xuan Huong, Da Lat",
        lat: 11.94,
        lng: 108.45,
      },
    } satisfies ActivityLocationValue);
  });

  it("shows a recoverable search error when suggestions fail", async () => {
    vi.mocked(bffSuggestLocations).mockRejectedValue(
      new LocationSearchError("Location search is disabled.", { status: 503 }),
    );
    const onChange = vi.fn();
    render(<Harness initial={{ label: "", place: null }} onChange={onChange} />);

    fireEvent.change(screen.getByLabelText("Location"), { target: { value: "Da" } });

    expect(
      await screen.findByText("Location search is unavailable. You can still enter a place manually."),
    ).not.toBeNull();
    expect(onChange).toHaveBeenLastCalledWith({
      label: "Da",
      place: null,
    } satisfies ActivityLocationValue);
  });

  it("shows a recoverable search error when selected location lookup fails", async () => {
    vi.mocked(bffSuggestLocations).mockResolvedValue([
      { provider: "here", provider_id: "here:1", title: "Ho Xuan Huong", subtitle: "Da Lat" },
    ]);
    vi.mocked(bffLookupLocation).mockRejectedValue(
      new LocationSearchError("Location lookup is disabled.", { status: 503 }),
    );
    const onChange = vi.fn();
    render(<Harness initial={{ label: "", place: null }} onChange={onChange} />);

    fireEvent.change(screen.getByLabelText("Location"), { target: { value: "Ho Xuan" } });
    await waitFor(() => expect(bffSuggestLocations).toHaveBeenCalledWith("Ho Xuan", expect.any(AbortSignal)));
    fireEvent.mouseDown(await screen.findByText("Ho Xuan Huong"));

    await waitFor(() => expect(bffLookupLocation).toHaveBeenCalledWith("here:1", expect.any(AbortSignal)));
    expect(
      await screen.findByText("Location search is unavailable. You can still enter a place manually."),
    ).not.toBeNull();
    expect(onChange).toHaveBeenLastCalledWith({
      label: "Ho Xuan Huong",
      place: null,
    } satisfies ActivityLocationValue);
  });

  it("does not request suggestions again while lookup is resolving a selected suggestion", async () => {
    let resolveLookup: ((value: Awaited<ReturnType<typeof bffLookupLocation>>) => void) | undefined;
    vi.mocked(bffSuggestLocations).mockResolvedValue([
      { provider: "here", provider_id: "here:1", title: "Ho Xuan Huong", subtitle: "Da Lat" },
    ]);
    vi.mocked(bffLookupLocation).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveLookup = resolve;
        }),
    );
    const onChange = vi.fn();
    render(<Harness initial={{ label: "", place: null }} onChange={onChange} />);

    fireEvent.change(screen.getByLabelText("Location"), { target: { value: "Ho Xuan" } });
    await waitFor(() => expect(bffSuggestLocations).toHaveBeenCalledTimes(1));
    fireEvent.mouseDown(await screen.findByText("Ho Xuan Huong"));

    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(bffSuggestLocations).toHaveBeenCalledTimes(1);

    resolveLookup?.({
      destination: "Ho Xuan Huong, Da Lat",
      destination_provider: "here",
      destination_provider_id: "here:1",
      destination_lat: 11.94,
      destination_lng: 108.45,
      destination_country_code: "VN",
    });
    await waitFor(() => expect(bffLookupLocation).toHaveBeenCalledWith("here:1", expect.any(AbortSignal)));
  });

  it("clears structured place when selected text is edited", () => {
    const onChange = vi.fn();
    render(
      <Harness
        initial={{
          label: "Ho Xuan Huong",
          place: {
            provider: "here",
            provider_id: "here:1",
            title: "Ho Xuan Huong",
            address: "Da Lat",
            lat: 11.94,
            lng: 108.45,
          },
        }}
        onChange={onChange}
      />,
    );

    fireEvent.change(screen.getByLabelText("Location"), { target: { value: "Hotel lobby" } });

    expect(onChange).toHaveBeenLastCalledWith({
      label: "Hotel lobby",
      place: null,
    } satisfies ActivityLocationValue);
  });
});
