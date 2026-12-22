import { act, fireEvent, render, screen } from "@testing-library/react";
import { AxiosError, AxiosHeaders, type InternalAxiosRequestConfig } from "axios";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const routerPush = vi.hoisted(() => vi.fn());
const preprocessImageFile = vi.hoisted(() => vi.fn());

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: routerPush }) }));
vi.mock("@/shared/lib/image-preprocess", () => ({ IMAGE_INPUT_ACCEPT: "image/*", preprocessImageFile }));
vi.mock("@/shared/ui/date-picker", () => ({
  DatePicker({ id, value, onChange }: { id?: string; value?: string; onChange: (date?: string) => void }) {
    return <input id={id} type="date" value={value ?? ""} onChange={(event) => onChange(event.target.value)} />;
  },
}));

import type { TripDetail } from "@/features/trips/domain/types";
import { CreateTripForm } from "@/features/trips/presentation/create-trip-form";
import { EditTripForm } from "@/features/trips/presentation/edit-trip-form";
import { bff } from "@/shared/http/bff-client";

type PendingRequest = {
  method: string;
  path: string;
  body: Record<string, unknown>;
  signal: InternalAxiosRequestConfig["signal"];
  reply: (data: unknown) => void;
  fail: (status?: number) => void;
};

const TRIP: TripDetail = {
  id: "trip-1",
  name: "Summer Trip",
  destination: "Da Nang",
  destination_provider: "here",
  destination_provider_id: "here:da-nang",
  destination_lat: "16.050000",
  destination_lng: "108.200000",
  destination_country_code: "VN",
  cover_image_url: "/media/trip-covers/original.webp",
  start_date: "2026-06-01",
  end_date: "2026-06-05",
  description: "",
  status: "PLANNING",
  currency_code: "VND",
  timezone: "Asia/Ho_Chi_Minh",
  budget_estimate: null,
  cancelled_at: null,
  updated_at: "2026-04-20T00:00:00Z",
  created_at: "2026-04-20T00:00:00Z",
};
const HOI_AN = { provider: "here", provider_id: "here:hoi-an", title: "Hoi An", subtitle: "Quang Nam" };
const HOI_AN_DETAILS = {
  destination: "Hoi An, Quang Nam",
  destination_provider: "here",
  destination_provider_id: "here:hoi-an",
  destination_lat: 15.88,
  destination_lng: 108.33,
  destination_country_code: "VN",
};

const originalAdapter = bff.defaults.adapter;
let requests: PendingRequest[];

const sent = (path: string) => requests.filter((item) => item.path === path);
const writes = () => requests.filter((item) => /^\/api\/trips(\/trip-1)?$/.test(item.path));
const uploads = () => sent("/api/trips/cover-upload");
const settle = (run: () => void) => act(async () => {
  run();
  await vi.advanceTimersByTimeAsync(0);
});

const field = (name: RegExp) => screen.getByLabelText(name);
const form = () => field(/trip name/i).closest("form")!;
const submitButton = () => form().querySelector<HTMLButtonElement>('button[type="submit"]')!;
const cover = () => screen.getByAltText("Trip cover preview").getAttribute("src");
const photo = (name: string) => new File([name], name, { type: "image/jpeg" });

async function chooseCover(name = "beach.jpg") {
  await settle(() => {
    fireEvent.change(form().querySelector('input[type="file"]')!, { target: { files: [photo(name)] } });
  });
}

async function typeDestination(text: string) {
  fireEvent.change(field(/destination/i), { target: { value: text } });
  await act(() => vi.advanceTimersByTimeAsync(300));
}

async function chooseHoiAn() {
  await typeDestination("Hoi");
  await settle(() => sent("/api/location-search/suggest").at(-1)!.reply({ suggestions: [HOI_AN] }));
  await settle(() => { fireEvent.mouseDown(screen.getByRole("option", { name: /Hoi An/ })); });
  return sent("/api/location-search/lookup").at(-1)!;
}

/** Every way to submit: the button, and the event that Enter or a script raises. */
async function trySubmit() {
  await settle(() => { fireEvent.click(submitButton()); });
  await settle(() => { fireEvent.submit(form()); });
}

const submitOnce = () => settle(() => { fireEvent.submit(form()); });

function openCreate() {
  render(<CreateTripForm />);
  fireEvent.change(field(/trip name/i), { target: { value: "Summer Trip" } });
  fireEvent.change(field(/destination/i), { target: { value: "Da Nang" } });
  fireEvent.change(field(/start date/i), { target: { value: "2026-06-01" } });
  fireEvent.change(field(/end date/i), { target: { value: "2026-06-05" } });
}

const openEdit = () => { render(<EditTripForm trip={TRIP} />); };

beforeEach(() => {
  vi.useFakeTimers();
  routerPush.mockReset();
  preprocessImageFile.mockReset();
  preprocessImageFile.mockImplementation(async (file: File) => ({ ok: true, file, wasProcessed: false }));
  requests = [];
  // Replies ignore abort on purpose, so a late response can still arrive.
  bff.defaults.adapter = (config) => new Promise((resolve, reject) => {
    const response = (status: number, data: unknown) => ({
      status, statusText: "", data, headers: new AxiosHeaders(), config,
    });
    requests.push({
      method: config.method ?? "",
      path: config.url ?? "",
      body: typeof config.data === "string" ? JSON.parse(config.data) : {},
      signal: config.signal,
      reply: (data) => resolve(response(200, data)),
      fail: (status) => reject(new AxiosError(
        "Request failed", "ERR", config, null, status ? response(status, {}) : undefined,
      )),
    });
  });
});

afterEach(() => {
  bff.defaults.adapter = originalAdapter;
  vi.useRealTimers();
});

describe.each([
  { name: "CreateTripForm", open: openCreate, idle: "Create trip", original: undefined },
  { name: "EditTripForm", open: openEdit, idle: "Save changes", original: "/media/trip-covers/original.webp" },
])("$name with an unresolved choice", ({ open, idle, original }) => {
  it("waits for a chosen cover from photo processing to the end of the upload", async () => {
    const processed = Promise.withResolvers<unknown>();
    preprocessImageFile.mockReturnValueOnce(processed.promise);
    open();
    await chooseCover();

    await trySubmit();
    expect(writes()).toHaveLength(0);
    expect(submitButton()).toBeDisabled();
    expect(submitButton()).toHaveTextContent("Waiting for cover…");

    await settle(() => processed.resolve({ ok: true, file: photo("beach.webp"), wasProcessed: true }));
    expect(uploads()).toHaveLength(1);
    await trySubmit();
    expect(writes()).toHaveLength(0);

    await settle(() => uploads()[0].reply({ url: "/media/trip-covers/beach.webp" }));
    expect(submitButton()).toHaveTextContent(idle);
    await submitOnce();
    expect(writes().map((item) => item.body.cover_image_url)).toEqual(["/media/trip-covers/beach.webp"]);
  });

  it("waits for the details of a chosen destination", async () => {
    open();
    const lookup = await chooseHoiAn();

    await trySubmit();
    expect(writes()).toHaveLength(0);
    expect(submitButton()).toBeDisabled();
    expect(submitButton()).toHaveTextContent("Checking destination…");

    await settle(() => lookup.reply(HOI_AN_DETAILS));
    await submitOnce();
    expect(writes()).toHaveLength(1);
    expect(writes()[0].body).toMatchObject(HOI_AN_DETAILS);
  });

  it("never waits for suggestions, and typing over a pending choice releases the form", async () => {
    open();
    await typeDestination("Hoi");
    expect(sent("/api/location-search/suggest")).toHaveLength(1);
    expect(submitButton()).toBeEnabled();

    const lookup = await chooseHoiAn();
    expect(submitButton()).toBeDisabled();
    await typeDestination("My hotel");
    expect(submitButton()).toBeEnabled();
    await settle(() => lookup.reply(HOI_AN_DETAILS));

    await submitOnce();
    expect(writes()[0].body.destination).toBe("My hotel");
    expect(writes()[0].body.destination_provider_id || "").toBe("");
  });

  it("keeps the place without a map position when its lookup fails", async () => {
    open();
    const lookup = await chooseHoiAn();
    await settle(() => lookup.fail(503));
    expect(submitButton()).toBeEnabled();
    await submitOnce();
    expect(writes()[0].body).toMatchObject({
      destination: "Hoi An, Quang Nam", destination_provider_id: "here:hoi-an", destination_lat: null,
    });
  });

  it("cancels a pending cover, stops the transfer and ignores its late result", async () => {
    open();
    const before = cover();
    await chooseCover("first.jpg");
    const cancel = screen.getByRole("button", { name: "Cancel upload" });
    cancel.focus();
    await settle(() => { fireEvent.click(cancel); });
    expect(uploads()[0].signal?.aborted).toBe(true);
    expect(submitButton()).toBeEnabled();
    expect(screen.getByRole("button", { name: "Change cover image" })).toHaveFocus();

    // The abandoned upload must neither replace nor release the next choice.
    await chooseCover("second.jpg");
    await settle(() => uploads()[0].reply({ url: "/media/trip-covers/first.webp" }));
    expect(cover()).toBe(before);
    expect(submitButton()).toBeDisabled();

    await settle(() => uploads()[1].fail(500));
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(cover()).toBe(before);
    expect(submitButton()).toBeEnabled();
    await submitOnce();
    expect(writes()[0].body.cover_image_url || undefined).toBeUndefined();
  });

  it("does not upload a photo that was canceled during processing", async () => {
    const processed = Promise.withResolvers<unknown>();
    preprocessImageFile.mockReturnValueOnce(processed.promise);
    open();
    await chooseCover();
    await settle(() => { fireEvent.click(screen.getByRole("button", { name: "Cancel upload" })); });
    await settle(() => processed.resolve({ ok: true, file: photo("beach.webp"), wasProcessed: true }));
    expect(uploads()).toHaveLength(0);
    expect(submitButton()).toBeEnabled();
  });

  it("previews the new cover over the original", async () => {
    open();
    if (original) expect(cover()).toContain(original);
    await chooseCover();
    await settle(() => uploads()[0].reply({ url: "/media/trip-covers/beach.webp" }));
    expect(cover()).toContain("/media/trip-covers/beach.webp");
  });
});

describe("CreateTripForm retries", () => {
  /** Django keeps one trip per request_id, so distinct keys are distinct trips. */
  const trips = () => new Set(writes().map((item) => item.body.request_id)).size;

  it("creates one trip when a response is lost around a pending cover", async () => {
    openCreate();
    await chooseCover();
    await submitOnce();
    // Before the fix this early create reached Django and only its reply was lost.
    if (writes().length) await settle(() => writes()[0].fail());
    await settle(() => uploads()[0].reply({ url: "/media/trip-covers/beach.webp" }));

    await submitOnce();
    await settle(() => writes().at(-1)!.fail());
    await submitOnce();
    await settle(() => writes().at(-1)!.reply({ trip: { id: "trip-1" } }));

    expect(trips()).toBe(1);
    expect(writes().at(-1)!.body.cover_image_url).toBe("/media/trip-covers/beach.webp");
    expect(routerPush).toHaveBeenCalledWith("/trips/trip-1");
  });

  it.each([undefined, 504])("keeps the key after %s when a new cover is abandoned", async (status) => {
    openCreate();
    await submitOnce();
    await settle(() => writes()[0].fail(status));

    await chooseCover("canceled.jpg");
    await settle(() => { fireEvent.click(screen.getByRole("button", { name: "Cancel upload" })); });
    await chooseCover("failed.jpg");
    await settle(() => uploads()[1].fail(413));

    await submitOnce();
    expect(writes()).toHaveLength(2);
    expect(trips()).toBe(1);
  });

  it("starts a new request after a deliberate new cover", async () => {
    openCreate();
    await submitOnce();
    await settle(() => writes()[0].fail(504));
    await chooseCover();
    await settle(() => uploads()[0].reply({ url: "/media/trip-covers/beach.webp" }));
    await submitOnce();
    expect(trips()).toBe(2);
  });

  it("sends one request when submit fires twice", async () => {
    openCreate();
    await trySubmit();
    expect(writes()).toHaveLength(1);
  });
});

describe("EditTripForm", () => {
  it("omits an untouched cover and destination", async () => {
    openEdit();
    await submitOnce();
    expect(writes()[0].method).toBe("patch");
    expect(Object.keys(writes()[0].body).filter((key) => /cover|destination/.test(key))).toEqual([]);
  });
});
