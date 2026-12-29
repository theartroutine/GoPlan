import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { TripMemoryVideo } from "@/features/trips/domain/memory-types";
import type { TripPhoto } from "@/features/trips/domain/photo-types";
import * as zonedTime from "@/shared/utils/zoned-time";

const memoriesApiMock = vi.hoisted(() => ({
  bffCreateTripMemory: vi.fn(),
  bffGetTripMemoryCreateOptions: vi.fn(),
}));

const photosApiMock = vi.hoisted(() => ({
  bffFetchTripPhotoAssetBlob: vi.fn(),
  bffListTripPhotos: vi.fn(),
}));

vi.mock("@/features/trips/infrastructure/memories-api", () => memoriesApiMock);
vi.mock("@/features/trips/infrastructure/photos-api", () => photosApiMock);

import { TripPreviewProvider } from "@/features/trips/presentation/trip-previews";
import { CreateMemoryDialog } from "@/features/trips/presentation/create-memory-dialog";

function photo(id: string): TripPhoto {
  return {
    id,
    created_at: "2026-05-24T01:00:00Z",
    uploaded_by: {
      id: "user_1",
      display_name: "Minh",
      identify_tag: "@minh",
      avatar_url: null,
    },
    width: 2400,
    height: 1600,
    thumbnail_width: 480,
    thumbnail_height: 320,
    medium_width: 1600,
    medium_height: 1067,
    can_delete: true,
  };
}

const CREATED_MEMORY: TripMemoryVideo = {
  id: "memory_1",
  trip_id: "trip_1",
  title: "Da Nang recap",
  status: "queued",
  source_mode: "manual",
  source_photo_count: 5,
  music: { key: "sunrise-road", title: "Sunrise Road", artist: "GoPlan" },
  duration_seconds: null,
  created_by: { id: "user_1", display_name: "Minh" },
  can_manage: true,
  can_rename: true,
  can_retry: false,
  can_delete: false,
  can_enable_share: false,
  can_download: false,
  render_error: null,
  share: { enabled: false, url: null },
  created_at: "2026-05-24T01:00:00Z",
  updated_at: "2026-05-24T01:01:00Z",
};

function renderDialog(onCreated = vi.fn(), timeZone?: string) {
  return render(
    <TripPreviewProvider>
      <CreateMemoryDialog
        tripId="trip_1"
        timeZone={timeZone}
        open
        onOpenChange={() => {}}
        onCreated={onCreated}
      />
    </TripPreviewProvider>,
  );
}

describe("CreateMemoryDialog", () => {
  beforeEach(() => {
    vi.stubGlobal("IntersectionObserver", undefined);
    vi.resetAllMocks();
    let objectUrlIndex = 0;
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: vi.fn(() => {
        objectUrlIndex += 1;
        return `blob:memory-photo-${objectUrlIndex}`;
      }),
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      value: vi.fn(),
    });
    photosApiMock.bffListTripPhotos.mockResolvedValue({
      results: Array.from({ length: 6 }, (_, index) => photo(`photo_${index + 1}`)),
      nextCursor: null,
      previousCursor: null,
    });
    photosApiMock.bffFetchTripPhotoAssetBlob.mockResolvedValue(
      new Blob(["image"], { type: "image/webp" }),
    );
    memoriesApiMock.bffGetTripMemoryCreateOptions.mockResolvedValue({
      photo_limits: {
        min: 5,
        max: 50,
        auto_pick: 20,
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("shows manual photos as a thumbnail album", async () => {
    renderDialog();

    expect(
      await screen.findByRole("checkbox", {
        name: /select photo photo_1 uploaded by Minh/i,
      }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getAllByAltText("Trip photo uploaded by Minh")).toHaveLength(6);
    });
    expect(screen.queryByText("photo_1")).not.toBeInTheDocument();
    expect(photosApiMock.bffFetchTripPhotoAssetBlob).toHaveBeenCalledWith(
      "trip_1",
      "photo_1",
      "thumbnail",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("dates picker photos in the trip's zone", async () => {
    photosApiMock.bffListTripPhotos.mockResolvedValue({
      results: [{ ...photo("photo_1"), created_at: "2026-12-10T16:30:00Z" }],
      nextCursor: null,
      previousCursor: null,
    });
    renderDialog(vi.fn(), "Asia/Tokyo");

    expect(await screen.findByText("Dec 11")).toBeInTheDocument();
  });

  it("reuses photo dates while editing the title and changing playback order", async () => {
    memoriesApiMock.bffGetTripMemoryCreateOptions.mockResolvedValueOnce({
      photo_limits: { min: 1, max: 2, auto_pick: 2 },
    });
    const format = vi.spyOn(zonedTime, "formatTripInstant");
    renderDialog(vi.fn(), "Asia/Tokyo");
    const [first, second, third] = await screen.findAllByRole("checkbox");
    expect(format).toHaveBeenCalled();
    format.mockClear();

    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Morning" } });
    fireEvent.click(second);
    fireEvent.click(first);
    expect(first.closest("label")).toContainElement(screen.getByText("2"));
    expect(third).toBeDisabled();
    fireEvent.click(second);
    expect(first.closest("label")).toContainElement(screen.getByText("1"));
    expect(third).toBeEnabled();
    expect(format).not.toHaveBeenCalled();
  });

  it("requires 5 to 50 selected photos in manual mode", async () => {
    renderDialog();

    await screen.findByRole("checkbox", { name: /photo_1/i });
    const create = screen.getByRole("button", { name: "Create memory" });
    expect(create).toBeDisabled();
    const photos = screen.getAllByRole("checkbox");
    for (const photo of photos.slice(0, 4)) fireEvent.click(photo);
    expect(create).toBeDisabled();
    fireEvent.click(photos[4]);
    expect(create).toBeEnabled();
    fireEvent.click(photos[0]);
    expect(create).toBeDisabled();
    expect(memoriesApiMock.bffCreateTripMemory).not.toHaveBeenCalled();
  });

  it("uses backend photo limits and still creates without music_key", async () => {
    memoriesApiMock.bffGetTripMemoryCreateOptions.mockResolvedValueOnce({
      photo_limits: {
        min: 3,
        max: 4,
        auto_pick: 4,
      },
    });
    memoriesApiMock.bffCreateTripMemory.mockResolvedValue(CREATED_MEMORY);
    const onCreated = vi.fn();
    renderDialog(onCreated);

    await screen.findByRole("checkbox", { name: /photo_1/i });
    expect(screen.getByText("0/4 selected")).toBeInTheDocument();

    for (const id of ["photo_1", "photo_2", "photo_3", "photo_4"]) {
      fireEvent.click(screen.getByRole("checkbox", { name: new RegExp(id, "i") }));
    }
    fireEvent.click(screen.getByRole("button", { name: "Create memory" }));

    await waitFor(() => {
      expect(memoriesApiMock.bffCreateTripMemory).toHaveBeenCalledWith("trip_1", {
        source_mode: "manual",
        photo_ids: ["photo_1", "photo_2", "photo_3", "photo_4"],
        title: "",
      });
      expect(onCreated).toHaveBeenCalledWith(CREATED_MEMORY);
    });
  });

  it("submits auto mode without photo ids", async () => {
    memoriesApiMock.bffCreateTripMemory.mockResolvedValue({
      ...CREATED_MEMORY,
      source_mode: "auto",
      source_photo_count: 0,
    });
    const onCreated = vi.fn();
    renderDialog(onCreated);

    fireEvent.click(screen.getByRole("button", { name: "Auto" }));
    fireEvent.click(screen.getByRole("button", { name: "Create memory" }));

    await waitFor(() => {
      expect(memoriesApiMock.bffCreateTripMemory).toHaveBeenCalledWith("trip_1", {
        source_mode: "auto",
        title: "",
      });
      expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({ source_mode: "auto" }));
    });
  });

  it("does not show a user-facing music picker", () => {
    renderDialog();

    expect(screen.queryByText("Music")).not.toBeInTheDocument();
  });

  it("keeps the manual selection and title when a later photo page fails", async () => {
    photosApiMock.bffListTripPhotos
      .mockResolvedValueOnce({ results: [photo("one")], nextCursor: "older" })
      .mockRejectedValueOnce({ response: { status: 401, data: { code: "refresh_auth_soft_failed" } } })
      .mockResolvedValueOnce({ results: [photo("two")], nextCursor: null });
    renderDialog();
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Morning" } });
    fireEvent.click(await screen.findByRole("checkbox", { name: /photo one/i }));
    fireEvent.click(screen.getByRole("button", { name: "Load more photos" }));
    const retry = await screen.findByRole("button", { name: "Retry" });
    expect(screen.getByRole("checkbox", { name: /photo one/i })).toBeChecked();
    fireEvent.click(retry);
    expect(await screen.findByRole("checkbox", { name: /photo two/i })).toBeVisible();
    expect(screen.getByLabelText("Title")).toHaveValue("Morning");
    expect(photosApiMock.bffListTripPhotos.mock.lastCall?.[1].cursor).toBe("older");
    expect(memoriesApiMock.bffCreateTripMemory).not.toHaveBeenCalled();
  });

  it("loads later photo pages and can submit selected photos from them", async () => {
    photosApiMock.bffListTripPhotos
      .mockResolvedValueOnce({
        results: Array.from({ length: 4 }, (_, index) => photo(`photo_${index + 1}`)),
        nextCursor: "photo_cursor_2",
        previousCursor: null,
      })
      .mockResolvedValueOnce({
        results: [photo("photo_5"), photo("photo_6")],
        nextCursor: null,
        previousCursor: null,
      });
    memoriesApiMock.bffCreateTripMemory.mockResolvedValue(CREATED_MEMORY);
    renderDialog();

    expect(await screen.findByRole("checkbox", { name: /photo_1/i }))
      .toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Load more photos" }));

    expect(await screen.findByRole("checkbox", { name: /photo_5/i }))
      .toBeInTheDocument();
    for (const id of ["photo_1", "photo_2", "photo_3", "photo_4", "photo_5"]) {
      fireEvent.click(screen.getByRole("checkbox", { name: new RegExp(id, "i") }));
    }
    fireEvent.click(screen.getByRole("button", { name: "Create memory" }));

    await waitFor(() => {
      expect(photosApiMock.bffListTripPhotos).toHaveBeenLastCalledWith("trip_1", {
        cursor: "photo_cursor_2",
        pageSize: 50,
        signal: expect.any(AbortSignal),
      });
      expect(memoriesApiMock.bffCreateTripMemory).toHaveBeenCalledWith("trip_1", {
        source_mode: "manual",
        photo_ids: ["photo_1", "photo_2", "photo_3", "photo_4", "photo_5"],
        title: "",
      });
    });
  });

  it("keeps the dialog open and maps create errors", async () => {
    memoriesApiMock.bffCreateTripMemory.mockRejectedValue({
      response: {
        data: {
          error_code: "MEMORY_INVALID_MUSIC",
          detail: "Bad music",
        },
      },
    });
    renderDialog();

    fireEvent.click(screen.getByRole("button", { name: "Auto" }));
    fireEvent.click(screen.getByRole("button", { name: "Create memory" }));

    expect(
      await screen.findByText("Selected music track is not available."),
    ).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Create memory" })).toBeInTheDocument();
  });
});
