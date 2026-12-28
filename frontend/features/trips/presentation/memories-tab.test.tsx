import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import * as memoryPermissions from "@/features/trips/domain/memory-permissions";
import type { TripMemoryVideo } from "@/features/trips/domain/memory-types";

const memoriesApiMock = vi.hoisted(() => ({
  bffCreateTripMemory: vi.fn(),
  bffDeleteTripMemory: vi.fn(),
  bffDownloadTripMemoryVideo: vi.fn(),
  bffFetchTripMemoryAssetBlob: vi.fn(),
  bffGetTripMemoryCreateOptions: vi.fn(),
  bffListTripMemories: vi.fn(),
  bffListTripMemoryStatuses: vi.fn(),
  bffUpdateTripMemory: vi.fn(),
}));

const photosApiMock = vi.hoisted(() => ({
  bffListTripPhotos: vi.fn(),
}));

vi.mock("@/features/trips/infrastructure/memories-api", () => memoriesApiMock);
vi.mock("@/features/trips/infrastructure/photos-api", () => photosApiMock);
const tripContextMock = vi.hoisted(() => ({ status: "PLANNING" as string | null }));

vi.mock("@/features/trips/presentation/trip-context", () => ({
  useTripContext: () => ({
    tripId: "trip_1",
    data: tripContextMock.status === null ? null : {
      trip: { status: tripContextMock.status },
      my_membership: { role: "CAPTAIN" },
    },
  }),
}));

import { MemoriesTab } from "@/features/trips/presentation/memories-tab";
import { TripPreviewProvider } from "@/features/trips/presentation/trip-previews";

// Radix DropdownMenu needs pointer capture helpers in jsdom to open.
beforeAll(() => {
  if (!Element.prototype.hasPointerCapture) {
    Element.prototype.hasPointerCapture = () => false;
  }
  if (!Element.prototype.releasePointerCapture) {
    Element.prototype.releasePointerCapture = () => {};
  }
});

function openActions(card: HTMLElement) {
  const trigger = within(card).getByRole("button", { name: "Memory actions" });
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: "mouse" });
  fireEvent.pointerUp(trigger, { button: 0, pointerType: "mouse" });
}

function memory(overrides: Partial<TripMemoryVideo> = {}): TripMemoryVideo {
  return {
    id: "memory_1",
    trip_id: "trip_1",
    title: "Da Nang recap",
    status: "ready",
    source_mode: "manual",
    source_photo_count: 8,
    music: { key: "sunrise-road", title: "Sunrise Road", artist: "GoPlan" },
    duration_seconds: 32,
    created_by: { id: "user_1", display_name: "Minh" },
    can_manage: true,
    can_rename: true,
    can_retry: false,
    can_delete: true,
    can_enable_share: true,
    can_download: true,
    render_error: null,
    share: { enabled: false, url: null },
    created_at: "2026-05-24T01:00:00Z",
    updated_at: "2026-05-24T01:01:00Z",
    ...overrides,
  };
}

describe("MemoriesTab", () => {
  beforeEach(() => {
    vi.stubGlobal("IntersectionObserver", undefined);
    vi.resetAllMocks();
    tripContextMock.status = "PLANNING";
    let objectUrlIndex = 0;
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: vi.fn(() => {
        objectUrlIndex += 1;
        return `blob:trip-memory-${objectUrlIndex}`;
      }),
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      value: vi.fn(),
    });
    memoriesApiMock.bffFetchTripMemoryAssetBlob.mockResolvedValue(
      new Blob(["poster"], { type: "image/webp" }),
    );
    memoriesApiMock.bffGetTripMemoryCreateOptions.mockResolvedValue({
      photo_limits: {
        min: 5,
        max: 50,
        auto_pick: 20,
      },
    });
    photosApiMock.bffListTripPhotos.mockResolvedValue({
      results: [],
      nextCursor: null,
      previousCursor: null,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("distinguishes a failed first read from empty and retries only the missing page", async () => {
    const first = memory({ title: "First" });
    memoriesApiMock.bffListTripMemories
      .mockRejectedValueOnce(new Error())
      .mockResolvedValueOnce({ results: [first], nextCursor: "older" })
      .mockRejectedValueOnce(new Error())
      .mockResolvedValueOnce({ results: [first, memory({ id: "2", title: "Second" })], nextCursor: null });
    render(<MemoriesTab />);
    const retry = await screen.findByRole("button", { name: "Retry" });
    expect(screen.queryByText("No memories yet.")).toBeNull();
    fireEvent.click(retry);
    fireEvent.click(await screen.findByRole("button", { name: "Load more" }));
    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Second")).toBeVisible();
    expect(screen.getAllByText("First")).toHaveLength(1);
    expect(memoriesApiMock.bffListTripMemories.mock.calls.map(([, options]) => options.cursor))
      .toEqual([undefined, undefined, "older", "older"]);
  });

  it("shows an empty state with create memory action", async () => {
    memoriesApiMock.bffListTripMemories.mockResolvedValueOnce({
      results: [],
      nextCursor: null,
      previousCursor: null,
    });

    render(<MemoriesTab />);

    expect(await screen.findByText("No memories yet.")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Create memory" }).length).toBeGreaterThan(0);
  });

  it("opens the viewer from a ready memory preview", async () => {
    memoriesApiMock.bffListTripMemories.mockResolvedValueOnce({
      results: [memory()],
      nextCursor: null,
      previousCursor: null,
    });

    render(<MemoriesTab />);

    const previewImage = await screen.findByRole("img", { name: "Da Nang recap preview" });
    expect(previewImage).toHaveAttribute("src", "blob:trip-memory-1");
    expect(memoriesApiMock.bffFetchTripMemoryAssetBlob).toHaveBeenCalledWith(
      "trip_1",
      "memory_1",
      "poster",
      { signal: expect.any(AbortSignal) },
    );
    expect(screen.queryByRole("button", { name: "Play memory" })).not.toBeInTheDocument();

    fireEvent.error(previewImage);
    const readyCard = screen.getByTestId("memory-card-memory_1");
    expect(readyCard.querySelector("video")).toBeNull();
    expect(within(readyCard).queryByText("Ready")).not.toBeInTheDocument();

    fireEvent.click(await screen.findByRole("button", { name: "Play Da Nang recap" }));

    const viewerVideo = await screen.findByLabelText("Da Nang recap video");
    expect(viewerVideo).toHaveAttribute("src", "blob:trip-memory-3");
    expect(memoriesApiMock.bffFetchTripMemoryAssetBlob).toHaveBeenCalledWith(
      "trip_1",
      "memory_1",
      "video",
      { signal: expect.any(AbortSignal), timeoutMs: 120_000 },
    );
    expect(screen.getByRole("button", { name: "Close viewer" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Close dialog" })).not.toBeInTheDocument();
  });

  it("renders queued, rendering, and failed states", async () => {
    memoriesApiMock.bffListTripMemories.mockResolvedValueOnce({
      results: [
        memory({ id: "queued_1", status: "queued", title: "Queued memory" }),
        memory({ id: "rendering_1", status: "rendering", title: "Rendering memory" }),
        memory({
          id: "failed_1",
          status: "failed",
          title: "Failed",
          can_download: false,
          render_error: {
            code: "MEMORY_SOURCE_UNAVAILABLE",
            message: "A source photo file is missing.",
          },
        }),
      ],
      nextCursor: null,
      previousCursor: null,
    });

    render(<MemoriesTab />);

    expect(await screen.findByText("Queued memory")).toBeInTheDocument();
    expect(screen.getByText("Rendering memory")).toBeInTheDocument();
    const queuedCard = screen.getByTestId("memory-card-queued_1");
    const renderingCard = screen.getByTestId("memory-card-rendering_1");
    expect(queuedCard).toHaveClass("memory-progress-border");
    expect(renderingCard).toHaveClass("memory-progress-border");
    expect(within(queuedCard).getByText("Queued")).toBeInTheDocument();
    expect(within(renderingCard).getByText("Rendering…")).toBeInTheDocument();
    expect(screen.getByTestId("memory-card-failed_1")).not.toHaveClass("memory-progress-border");
    expect(screen.getByText("Failed")).toBeInTheDocument();
    expect(screen.getByText("Render failed")).toBeInTheDocument();
    expect(screen.getByText("A source photo file is missing.")).toBeInTheDocument();
  });

  it("polls while memories are queued or rendering and stops after terminal results", async () => {
    vi.useFakeTimers();
    memoriesApiMock.bffListTripMemories.mockResolvedValueOnce({
      results: [memory({ status: "queued" })],
      nextCursor: null,
      previousCursor: null,
    });
    memoriesApiMock.bffListTripMemoryStatuses
      .mockResolvedValueOnce({
        results: [memory({ status: "rendering", updated_at: "2026-05-24T01:02:00Z" })],
      })
      .mockResolvedValueOnce({
        results: [memory({ status: "ready", updated_at: "2026-05-24T01:03:00Z" })],
      });

    render(<MemoriesTab />);

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByTestId("memory-card-memory_1")).toHaveAttribute("aria-busy", "true");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(memoriesApiMock.bffListTripMemories).toHaveBeenCalledTimes(1);
    expect(memoriesApiMock.bffListTripMemoryStatuses).toHaveBeenCalledWith(
      "trip_1",
      ["memory_1"],
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(screen.getByTestId("memory-card-memory_1")).toHaveAttribute("aria-busy", "true");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(memoriesApiMock.bffListTripMemories).toHaveBeenCalledTimes(1);
    expect(memoriesApiMock.bffListTripMemoryStatuses).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("memory-card-memory_1")).not.toHaveAttribute("aria-busy");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(memoriesApiMock.bffListTripMemoryStatuses).toHaveBeenCalledTimes(2);
  });

  it("does not recreate the polling interval on every in-progress update", async () => {
    vi.useFakeTimers();
    const setIntervalSpy = vi.spyOn(window, "setInterval");
    memoriesApiMock.bffListTripMemories.mockResolvedValueOnce({
      results: [memory({ status: "queued" })],
      nextCursor: null,
      previousCursor: null,
    });
    memoriesApiMock.bffListTripMemoryStatuses.mockResolvedValueOnce({
      results: [memory({ status: "rendering", updated_at: "2026-05-24T01:02:00Z" })],
    });

    render(<MemoriesTab />);

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });

    expect(memoriesApiMock.bffListTripMemories).toHaveBeenCalledTimes(1);
    expect(memoriesApiMock.bffListTripMemoryStatuses).toHaveBeenCalledTimes(1);
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);
  });

  it("backs off and eventually stops polling a stuck in-progress memory", async () => {
    vi.useFakeTimers();
    memoriesApiMock.bffListTripMemories.mockResolvedValueOnce({
      results: [memory({ status: "rendering" })],
      nextCursor: null,
      previousCursor: null,
    });
    memoriesApiMock.bffListTripMemoryStatuses.mockResolvedValue({
      results: [memory({ status: "rendering" })],
    });

    render(<MemoriesTab />);

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByTestId("memory-card-memory_1")).toHaveAttribute("aria-busy", "true");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * 60_000);
    });
    const callsAtBackoffStart = memoriesApiMock.bffListTripMemoryStatuses.mock.calls.length;
    expect(callsAtBackoffStart).toBeGreaterThan(0);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(45_000);
    });
    expect(memoriesApiMock.bffListTripMemoryStatuses).toHaveBeenCalledTimes(
      callsAtBackoffStart,
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    const callsAfterBackoffTick = memoriesApiMock.bffListTripMemoryStatuses.mock.calls.length;
    expect(callsAfterBackoffTick).toBe(callsAtBackoffStart + 1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(20 * 60_000);
    });
    const callsAfterStopWindow = memoriesApiMock.bffListTripMemoryStatuses.mock.calls.length;

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2 * 60_000);
    });
    expect(memoriesApiMock.bffListTripMemoryStatuses).toHaveBeenCalledTimes(
      callsAfterStopWindow,
    );
  });

  describe("while a video is being made", () => {
    const MINUTE = 60_000;
    let hidden: boolean;
    let online: boolean;

    beforeEach(() => {
      vi.useFakeTimers();
      hidden = false;
      online = true;
      vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
      vi.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
      memoriesApiMock.bffListTripMemoryStatuses.mockImplementation(async (_trip: string, ids: string[]) => ({
        results: ids.map((id) => memory({ id, status: "rendering" })),
      }));
    });

    const checks = () => memoriesApiMock.bffListTripMemoryStatuses.mock.calls.map(([, ids]) => ids);
    // Commit after every tick, as a browser would.
    async function advance(ms: number) {
      for (let left = ms; left > 0; left -= 15_000) {
        await act(async () => { await vi.advanceTimersByTimeAsync(Math.min(left, 15_000)); });
      }
    }
    async function openTab(rows: TripMemoryVideo[] = [memory({ status: "rendering" })]) {
      memoriesApiMock.bffListTripMemories.mockResolvedValueOnce({ results: rows, nextCursor: null });
      const view = render(<TripPreviewProvider><MemoriesTab /></TripPreviewProvider>);
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      return view;
    }
    async function setHidden(value: boolean) {
      hidden = value;
      await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    }
    async function setOnline(value: boolean) {
      online = value;
      await act(async () => { window.dispatchEvent(new Event(value ? "online" : "offline")); });
    }
    async function press(name: string) {
      await act(async () => { fireEvent.click(screen.getByRole("button", { name })); });
    }
    const failure = (status: number, headers = {}, data = {}) =>
      ({ isAxiosError: true, response: { status, headers, data } });

    it("updates permissions on the polled card without rendering its ready neighbor", async () => {
      const queued = memory({ status: "queued", can_delete: false, can_download: false, can_enable_share: false });
      const ready = memory({ id: "ready", title: "Ready" });
      await openTab([queued, ready]);
      const card = within(screen.getByTestId("memory-card-memory_1"));
      expect(card.getByRole("button", { name: "Memory actions" })).toBeVisible();
      expect(screen.getByRole("img", { name: "Ready preview" })).toBeVisible();

      // Each card computes its actions during render. Permissions can change
      // even when the status and updated_at are identical.
      const actions = vi.spyOn(memoryPermissions, "getMemoryActions");
      const restricted = { ...queued, can_manage: false, can_rename: false };
      memoriesApiMock.bffListTripMemoryStatuses.mockResolvedValueOnce({ results: [restricted] });
      await advance(15_000);
      expect(card.queryByRole("button", { name: "Memory actions" })).toBeNull();
      expect(actions).toHaveBeenCalledWith(restricted, "PLANNING");
      expect(actions).not.toHaveBeenCalledWith(ready, "PLANNING");

      await advance(15_000);
      expect(card.getByText("Rendering…")).toBeVisible();
      expect(actions).not.toHaveBeenCalledWith(ready, "PLANNING");
      expect(memoriesApiMock.bffFetchTripMemoryAssetBlob).toHaveBeenCalledTimes(1);
    });

    it("sends nothing while hidden or offline and shows a late result on return", async () => {
      await openTab();
      await setHidden(true);
      await advance(40 * MINUTE);
      await setOnline(false);
      await setHidden(false);
      expect(checks()).toHaveLength(0);

      memoriesApiMock.bffListTripMemoryStatuses.mockResolvedValue({
        results: [memory({ updated_at: "2026-05-24T02:00:00Z" })],
      });
      await setOnline(true);
      expect(screen.getByRole("button", { name: "Play Da Nang recap" })).toBeVisible();
      await advance(5 * MINUTE);
      expect(checks()).toHaveLength(1);
    });

    it("spaces out checks when the tab changes quickly and bounds failed ones", async () => {
      await openTab();
      await advance(40 * MINUTE);
      const before = checks().length;
      memoriesApiMock.bffListTripMemoryStatuses.mockRejectedValue(new Error("offline"));
      for (let i = 0; i < 5; i += 1) {
        await setHidden(true);
        await setHidden(false);
        await setOnline(true);
      }
      expect(checks().length - before).toBe(1);
      // The last return still has its three attempts.
      await advance(10 * MINUTE);
      expect(checks().length - before).toBe(4);
      expect(screen.getByRole("button", { name: "Check status" })).toBeVisible();
    });

    it("offers a manual check after the cutoff that only reads status", async () => {
      await openTab();
      await advance(31 * MINUTE);
      const before = checks().length;
      const card = screen.getByTestId("memory-card-memory_1");
      expect(within(card).getByRole("status")).toHaveTextContent("This is taking longer than usual.");

      await press("Check status");
      expect(within(card).getByRole("status")).toHaveTextContent("Still being made.");
      memoriesApiMock.bffListTripMemoryStatuses.mockRejectedValueOnce(new Error("offline"));
      await press("Check status");
      expect(within(card).getByRole("status")).toHaveTextContent("Could not check this video. Try again.");

      let finish: (value: { results: TripMemoryVideo[] }) => void = () => {};
      memoriesApiMock.bffListTripMemoryStatuses.mockReturnValueOnce(new Promise((done) => { finish = done; }));
      screen.getByRole("button", { name: "Check status" }).focus();
      await press("Check status");
      const checking = screen.getByRole("button", { name: "Checking…" });
      expect(checking).toHaveFocus();
      await press("Checking…");
      expect(checks().length - before).toBe(3);
      await act(async () => {
        finish({ results: [memory({ status: "failed", updated_at: "2026-05-24T02:00:00Z" })] });
      });
      expect(within(card).getByText("Render failed")).toBeVisible();
      expect(screen.queryByRole("button", { name: "Check status" })).toBeNull();
      expect(card).toHaveFocus();
      expect(memoriesApiMock.bffCreateTripMemory).not.toHaveBeenCalled();
    });

    it.each([
      ["Retry-After", { "retry-after": "120" }, 120_000, "2 minutes"],
      ["one minute without it", {}, 60_000, "1 minute"],
    ])("waits out %s on a 429, even on return", async (_label, headers, waitMs, wait) => {
      await openTab();
      await advance(31 * MINUTE);
      memoriesApiMock.bffListTripMemoryStatuses.mockRejectedValueOnce(failure(429, headers));
      await press("Check status");
      const refused = checks().length;
      const status = within(screen.getByTestId("memory-card-memory_1")).getByRole("status");
      expect(status).toHaveTextContent(`Too many requests. Try again in ${wait}.`);

      await advance(waitMs - 15_000);
      await setHidden(false);
      await press("Check status");
      expect(status).toHaveTextContent("Too many requests. Try again in 15 seconds.");
      expect(checks()).toHaveLength(refused);
      await advance(30_000);
      expect(checks()).toHaveLength(refused + 1);
    });

    it("restarts automatic checks when rendering starts, not when the title changes", async () => {
      await openTab([memory({ status: "queued" })]);
      const answer = (row: Partial<TripMemoryVideo>) => memoriesApiMock.bffListTripMemoryStatuses
        .mockResolvedValue({ results: [memory({ updated_at: "2026-05-24T02:00:00Z", ...row })] });
      answer({ status: "queued", title: "Renamed elsewhere" });
      await advance(31 * MINUTE);
      const stopped = checks().length;
      expect(stopped).toBe(58);
      expect(screen.getByRole("button", { name: "Check status" })).toBeVisible();

      answer({ status: "rendering", updated_at: "2026-05-24T03:00:00Z" });
      await press("Check status");
      expect(screen.queryByRole("button", { name: "Check status" })).toBeNull();
      await advance(31 * MINUTE);
      expect(checks()).toHaveLength(stopped + 1 + 58);
      expect(screen.getByRole("button", { name: "Check status" })).toBeVisible();
    });

    it("checks every video in batches of ten, longest wait first", async () => {
      const ids = Array.from({ length: 12 }, (_, index) => `video_${index}`);
      await openTab(ids.map((id) => memory({ id, status: "queued" })));
      await advance(30_000);
      expect(checks()[0]).toEqual(ids.slice(0, 10));
      expect(checks()[1]).toHaveLength(10);
      expect(checks()[1].slice(0, 2)).toEqual(ids.slice(10));
    });

    it("removes a deleted video but keeps an open rename draft locked", async () => {
      await openTab();
      openActions(screen.getByTestId("memory-card-memory_1"));
      fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Rename" }));
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      const dialog = screen.getByRole("dialog", { name: "Rename memory" });
      const field = within(dialog).getByRole("textbox", { name: "Title" });
      fireEvent.change(field, { target: { value: "Hoi An nights" } });

      memoriesApiMock.bffListTripMemoryStatuses.mockRejectedValueOnce(
        failure(401, {}, { code: "refresh_auth_soft_failed" }),
      );
      await advance(15_000);
      expect(within(dialog).getByRole("button", { name: "Save" })).toBeEnabled();

      memoriesApiMock.bffListTripMemoryStatuses.mockResolvedValueOnce({ results: [] });
      await advance(15_000);
      expect(screen.queryByTestId("memory-card-memory_1")).toBeNull();
      expect(field).toHaveValue("Hoi An nights");
      expect(within(dialog).getByRole("alert")).toHaveTextContent("This memory video is no longer available.");
      expect(within(dialog).getByRole("button", { name: "Save" })).toBeDisabled();
    });

    it.each([
      ["no list", {}],
      ["a row without an ID", { results: [{}] }],
      ["an incomplete row", { results: [{ ...memory(), music: undefined }] }],
      ["a video nobody asked for", { results: [memory({ id: "other" })] }],
    ])("ignores a response with %s", async (_label, response) => {
      const rows = ["memory_1", "memory_2"].map((id) => memory({ id, status: "rendering" }));
      await openTab(rows);
      memoriesApiMock.bffListTripMemoryStatuses.mockResolvedValueOnce(response);
      await advance(15_000);
      expect(checks()).toEqual([["memory_1", "memory_2"]]);
      for (const { id } of rows) {
        expect(screen.getByTestId(`memory-card-${id}`)).toHaveAttribute("aria-busy", "true");
      }
      expect(screen.queryByTestId("memory-card-other")).toBeNull();
    });

    it("cancels the check in flight on leaving", async () => {
      const { unmount } = await openTab();
      memoriesApiMock.bffListTripMemoryStatuses.mockReturnValue(new Promise(() => {}));
      await advance(60_000);
      expect(checks()).toHaveLength(1);
      unmount();
      const [, , { signal }] = memoriesApiMock.bffListTripMemoryStatuses.mock.calls[0];
      expect(signal.aborted).toBe(true);
      await setHidden(false);
      await advance(60_000);
      expect(checks()).toHaveLength(1);
    });
  });

  it("keeps visible memories when silent status polling fails", async () => {
    vi.useFakeTimers();
    memoriesApiMock.bffListTripMemories.mockResolvedValueOnce({
      results: [memory({ status: "rendering" })],
      nextCursor: null,
      previousCursor: null,
    });
    memoriesApiMock.bffListTripMemoryStatuses.mockRejectedValueOnce(new Error("rate limit"));

    render(<MemoriesTab />);

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByText("Da Nang recap")).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });

    expect(screen.getByText("Da Nang recap")).toBeInTheDocument();
    expect(screen.queryByText("Could not load trip memories.")).not.toBeInTheDocument();
    expect(screen.queryByText("No memories yet.")).not.toBeInTheDocument();
  });

  it("inserts a created memory into the list", async () => {
    memoriesApiMock.bffListTripMemories.mockResolvedValueOnce({
      results: [],
      nextCursor: null,
      previousCursor: null,
    });
    memoriesApiMock.bffCreateTripMemory.mockResolvedValue(memory({
      id: "created_1",
      title: "Created memory",
      status: "queued",
      can_download: false,
    }));

    render(<MemoriesTab />);

    fireEvent.click(await screen.findByRole("button", { name: "Create memory" }));
    fireEvent.click(await screen.findByRole("button", { name: "Auto" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Create memory" }).at(-1)!);

    expect(await screen.findByText("Created memory")).toBeInTheDocument();
  });

  it("loads additional memory pages", async () => {
    memoriesApiMock.bffListTripMemories
      .mockResolvedValueOnce({
        results: [memory({ id: "memory_first", title: "First memory" })],
        nextCursor: "cursor_2",
        previousCursor: null,
      })
      .mockResolvedValueOnce({
        results: [memory({ id: "memory_second", title: "Older memory" })],
        nextCursor: null,
        previousCursor: null,
      });

    render(<MemoriesTab />);

    expect(await screen.findByText("First memory")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));

    expect(await screen.findByText("Older memory")).toBeInTheDocument();
    expect(memoriesApiMock.bffListTripMemories).toHaveBeenLastCalledWith(
      "trip_1",
      { cursor: "cursor_2", signal: expect.any(AbortSignal) },
    );
  });

  it("does not offer delete for queued or rendering memories", async () => {
    memoriesApiMock.bffListTripMemories.mockResolvedValueOnce({
      results: [
        memory({ id: "queued_1", status: "queued", title: "Queued memory" }),
        memory({ id: "rendering_1", status: "rendering", title: "Rendering memory" }),
      ],
      nextCursor: null,
      previousCursor: null,
    });

    render(<MemoriesTab />);

    for (const card of [
      await screen.findByTestId("memory-card-queued_1"),
      screen.getByTestId("memory-card-rendering_1"),
    ]) {
      openActions(card);
      const menu = screen.getByRole("menu");
      expect(within(menu).getByRole("menuitem", { name: "Rename" })).toBeInTheDocument();
      expect(within(menu).queryByRole("menuitem", { name: "Delete memory" })).not.toBeInTheDocument();
      fireEvent.keyDown(menu, { key: "Escape" });
    }
  });

  it("renames a memory, returns focus and shows the new title in the card and share dialog", async () => {
    const original = memory({ share: { enabled: true, url: "https://example.test/m/abc" } });
    const renamed = { ...original, title: "Hoi An nights", updated_at: "2026-05-24T02:00:00Z" };
    memoriesApiMock.bffListTripMemories.mockResolvedValueOnce({
      results: [original],
      nextCursor: null,
      previousCursor: null,
    });
    memoriesApiMock.bffUpdateTripMemory.mockResolvedValueOnce(renamed);

    render(<MemoriesTab />);
    const card = await screen.findByTestId("memory-card-memory_1");
    openActions(card);
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Rename" }));

    const dialog = await screen.findByRole("dialog", { name: "Rename memory" });
    const field = within(dialog).getByRole("textbox", { name: "Title" });
    await waitFor(() => expect(field).toHaveFocus());
    fireEvent.change(field, { target: { value: "Hoi An nights" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Rename memory" })).toBeNull());
    await waitFor(() => expect(within(card).getByRole("button", { name: "Memory actions" })).toHaveFocus());
    expect(within(card).getByRole("heading", { name: "Hoi An nights" })).toBeVisible();
    expect(screen.queryByText("Da Nang recap")).toBeNull();

    fireEvent.click(within(card).getByRole("button", { name: "Manage link" }));
    const share = await screen.findByRole("dialog", { name: "Share memory" });
    expect(within(share).getByText("Hoi An nights")).toBeVisible();
  });

  it("keeps a renamed title when an older status poll resolves afterwards", async () => {
    vi.useFakeTimers();
    const rendering = memory({ status: "rendering", updated_at: "2026-05-24T01:01:00Z" });
    let resolvePoll: (value: { results: TripMemoryVideo[] }) => void = () => {};
    memoriesApiMock.bffListTripMemories.mockResolvedValueOnce({
      results: [rendering],
      nextCursor: null,
      previousCursor: null,
    });
    memoriesApiMock.bffListTripMemoryStatuses.mockReturnValueOnce(
      new Promise((done) => { resolvePoll = done; }),
    );
    memoriesApiMock.bffUpdateTripMemory.mockResolvedValueOnce({
      ...rendering,
      title: "Hoi An nights",
      updated_at: "2026-05-24T01:05:00Z",
    });
    const flush = () => act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    render(<MemoriesTab />);
    await flush();
    const card = screen.getByTestId("memory-card-memory_1");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(memoriesApiMock.bffListTripMemoryStatuses).toHaveBeenCalledTimes(1);

    openActions(card);
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Rename" }));
    // The dialog opens once the menu has closed and returned focus.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const dialog = screen.getByRole("dialog", { name: "Rename memory" });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Title" }), {
      target: { value: "Hoi An nights" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await flush();
    expect(within(card).getByRole("heading", { name: "Hoi An nights" })).toBeVisible();

    await act(async () => {
      resolvePoll({ results: [{ ...rendering, updated_at: "2026-05-24T01:02:00Z" }] });
      await Promise.resolve();
    });
    expect(within(card).getByRole("heading", { name: "Hoi An nights" })).toBeVisible();
  });

  it.each([
    ["a cancelled trip", "CANCELLED", true],
    ["an unknown trip state", null, true],
    ["a server flag that denies it, even for a manager", "COMPLETED", false],
  ])("hides rename for %s", async (_label, status, canRename) => {
    tripContextMock.status = status;
    memoriesApiMock.bffListTripMemories.mockResolvedValueOnce({
      results: [memory({ status: "rendering", can_delete: false, can_rename: canRename })],
      nextCursor: null,
      previousCursor: null,
    });

    render(<MemoriesTab />);
    const card = await screen.findByTestId("memory-card-memory_1");
    expect(within(card).queryByRole("button", { name: "Memory actions" })).toBeNull();
  });

  it("locks Save but keeps the draft when the trip is cancelled while renaming", async () => {
    memoriesApiMock.bffListTripMemories.mockResolvedValueOnce({
      results: [memory()],
      nextCursor: null,
      previousCursor: null,
    });

    const { rerender } = render(<MemoriesTab />);
    openActions(await screen.findByTestId("memory-card-memory_1"));
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Rename" }));
    const dialog = await screen.findByRole("dialog", { name: "Rename memory" });
    const field = within(dialog).getByRole("textbox", { name: "Title" });
    fireEvent.change(field, { target: { value: "Hoi An nights" } });

    tripContextMock.status = "CANCELLED";
    rerender(<MemoriesTab />);

    expect(field).toHaveValue("Hoi An nights");
    expect(within(dialog).getByRole("alert")).toHaveTextContent("Cancelled trips cannot change memory videos.");
    expect(within(dialog).getByRole("button", { name: "Save" })).toBeDisabled();
    expect(memoriesApiMock.bffUpdateTripMemory).not.toHaveBeenCalled();
  });

  it("offers rename on a completed trip", async () => {
    tripContextMock.status = "COMPLETED";
    memoriesApiMock.bffListTripMemories.mockResolvedValueOnce({
      results: [memory({ status: "rendering" })],
      nextCursor: null,
      previousCursor: null,
    });

    render(<MemoriesTab />);
    openActions(await screen.findByTestId("memory-card-memory_1"));
    expect(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Rename" })).toBeInTheDocument();
  });
  it("keeps create memory on completed trips", async () => {
    tripContextMock.status = "COMPLETED";
    memoriesApiMock.bffListTripMemories.mockResolvedValueOnce({ results: [], nextCursor: null });

    render(<MemoriesTab />);

    expect(await screen.findByText("No memories yet.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create memory" })).toBeVisible();
  });

  it("hides create in the empty state of a cancelled trip and while the trip is loading", async () => {
    tripContextMock.status = "CANCELLED";
    memoriesApiMock.bffListTripMemories.mockResolvedValue({ results: [], nextCursor: null });

    const { unmount } = render(<MemoriesTab />);

    expect(await screen.findByText("No memories yet.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Create memory" })).not.toBeInTheDocument();
    expect(screen.getByText("This trip was cancelled, so new memory videos cannot be made."))
      .toBeVisible();
    unmount();

    tripContextMock.status = null;
    render(<MemoriesTab />);
    expect(await screen.findByText("No memories yet.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Create memory" })).not.toBeInTheDocument();
  });

  it("follows a cancel with stale list flags: no create, retry or delete, but disable link stays", async () => {
    memoriesApiMock.bffListTripMemories.mockResolvedValueOnce({
      results: [
        memory({ id: "shared_1", title: "Shared", share: { enabled: true, url: "https://goplan.test/s/1" } }),
        memory({
          id: "failed_1",
          title: "Broken",
          status: "failed",
          can_download: false,
          can_retry: true,
          can_enable_share: false,
          render_error: { code: "MEMORY_RENDER_FAILED", message: "Render failed again." },
        }),
      ],
      nextCursor: null,
    });

    const { rerender } = render(<MemoriesTab />);
    const failedCard = await screen.findByTestId("memory-card-failed_1");
    expect(within(failedCard).getByRole("button", { name: "Choose photos again" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Create memory" }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();

    tripContextMock.status = "CANCELLED";
    rerender(<MemoriesTab />);

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Create memory" })).not.toBeInTheDocument();
    expect(within(failedCard).queryByRole("button", { name: "Choose photos again" }))
      .not.toBeInTheDocument();
    expect(within(failedCard).queryByRole("button", { name: "Memory actions" }))
      .not.toBeInTheDocument();

    const sharedCard = screen.getByTestId("memory-card-shared_1");
    fireEvent.click(within(sharedCard).getByRole("button", { name: "Manage link" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("button", { name: "Disable link" })).toBeEnabled();
  });

  it("closes an open delete confirmation when the trip is cancelled", async () => {
    memoriesApiMock.bffListTripMemories.mockResolvedValueOnce({ results: [memory()], nextCursor: null });
    vi.stubGlobal("PointerEvent", MouseEvent);
    Element.prototype.hasPointerCapture ??= () => false;
    Element.prototype.releasePointerCapture ??= () => {};

    const { rerender } = render(<MemoriesTab />);
    const trigger = await screen.findByRole("button", { name: "Memory actions" });
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: "mouse" });
    fireEvent.pointerUp(trigger, { button: 0, pointerType: "mouse" });
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Delete memory" }));
    expect(await screen.findByRole("alertdialog")).toBeInTheDocument();

    tripContextMock.status = "CANCELLED";
    rerender(<MemoriesTab />);

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(memoriesApiMock.bffDeleteTripMemory).not.toHaveBeenCalled();
  });

  it("reports a failed delete inside the open confirmation and clears it on close", async () => {
    memoriesApiMock.bffListTripMemories.mockResolvedValueOnce({ results: [memory()], nextCursor: null });
    memoriesApiMock.bffDeleteTripMemory.mockRejectedValueOnce(new Error("offline"));
    vi.stubGlobal("PointerEvent", MouseEvent);
    Element.prototype.hasPointerCapture ??= () => false;
    Element.prototype.releasePointerCapture ??= () => {};
    const openDelete = () => {
      const trigger = screen.getByRole("button", { name: "Memory actions" });
      fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: "mouse" });
      fireEvent.pointerUp(trigger, { button: 0, pointerType: "mouse" });
      fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Delete memory" }));
      return screen.findByRole("alertdialog");
    };

    render(<MemoriesTab />);
    await screen.findByRole("button", { name: "Memory actions" });
    const dialog = await openDelete();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete memory" }));

    // getByRole ignores content that the modal hides from screen readers.
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Could not delete this memory video.");
    expect(within(dialog).getByRole("button", { name: "Delete memory" })).toBeEnabled();

    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(screen.queryByText("Could not delete this memory video.")).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Memory actions" })).toHaveFocus());
    expect(within(await openDelete()).queryByRole("alert")).not.toBeInTheDocument();
  });

  it("moves focus to the page when the deleted card takes its menu button away", async () => {
    memoriesApiMock.bffListTripMemories.mockResolvedValueOnce({ results: [memory()], nextCursor: null });
    memoriesApiMock.bffDeleteTripMemory.mockResolvedValueOnce(undefined);
    vi.stubGlobal("PointerEvent", MouseEvent);
    Element.prototype.hasPointerCapture ??= () => false;
    Element.prototype.releasePointerCapture ??= () => {};

    render(<main id="main-content" tabIndex={-1}><MemoriesTab /></main>);
    const trigger = await screen.findByRole("button", { name: "Memory actions" });
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: "mouse" });
    fireEvent.pointerUp(trigger, { button: 0, pointerType: "mouse" });
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Delete memory" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete memory" }));

    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole("main")).toHaveFocus());
  });
});
