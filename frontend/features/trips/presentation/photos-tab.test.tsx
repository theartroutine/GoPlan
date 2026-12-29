import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { TripPhoto } from "@/features/trips/domain/photo-types";

const photosApiMock = vi.hoisted(() => ({
  bffDeleteTripPhoto: vi.fn(),
  bffDownloadTripPhoto: vi.fn(),
  bffDownloadTripPhotosZip: vi.fn(),
  bffFetchTripPhotoAssetBlob: vi.fn(),
  bffListTripPhotos: vi.fn(),
  bffUploadTripPhotos: vi.fn(),
}));

const session = vi.hoisted(() => ({ user: { id: "user_1" }, tripId: "trip_1", status: "PLANNING" }));
vi.mock("@/features/auth/application/auth-context", () => ({ useAuth: () => session }));
vi.mock("@/features/trips/infrastructure/photos-api", () => photosApiMock);
vi.mock("@/features/trips/presentation/trip-context", () => ({
  useTripContext: () => ({
    tripId: session.tripId,
    data: {
      trip: { status: session.status },
      my_membership: { role: "CAPTAIN" },
    },
  }),
}));

// Keep real validation logic but stub preprocessing as identity (jsdom lacks createImageBitmap).
vi.mock("@/features/trips/domain/prepare-trip-photo-files", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/features/trips/domain/prepare-trip-photo-files")>();
  return {
    ...original,
    prepareTripPhotoFiles: vi.fn((files: File[]) =>
      original.prepareTripPhotoFiles(files, (file) =>
        Promise.resolve({ ok: true, file, wasProcessed: false }),
      ),
    ),
  };
});

import { prepareTripPhotoFiles } from "@/features/trips/domain/prepare-trip-photo-files";
import { PhotoGrid } from "@/features/trips/presentation/photo-grid";
import * as thumbnails from "@/features/trips/presentation/photo-thumbnail";
import { TripPreviewProvider } from "@/features/trips/presentation/trip-previews";
import { PhotosTab } from "@/features/trips/presentation/photos-tab";

const PHOTO: TripPhoto = {
  id: "photo_1",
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

const SECOND_PHOTO: TripPhoto = {
  ...PHOTO,
  id: "photo_2",
  created_at: "2026-05-25T01:00:00Z",
  uploaded_by: {
    id: "user_2",
    display_name: "Lan",
    identify_tag: "@lan",
    avatar_url: null,
  },
};

describe("PhotosTab", () => {
  beforeEach(() => {
    vi.stubGlobal("IntersectionObserver", undefined);
    vi.resetAllMocks();
    session.user.id = "user_1";
    session.tripId = "trip_1";
    session.status = "PLANNING";
    let objectUrlIndex = 0;
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: vi.fn(() => {
        objectUrlIndex += 1;
        return `blob:trip-photo-${objectUrlIndex}`;
      }),
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      value: vi.fn(),
    });
    photosApiMock.bffFetchTripPhotoAssetBlob.mockResolvedValue(
      new Blob(["image"], { type: "image/webp" }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("only shows an empty album after a successful retry", async () => {
    photosApiMock.bffListTripPhotos
      .mockRejectedValueOnce({ response: { status: 503, data: { detail: "internal" } } })
      .mockResolvedValueOnce({ results: [], nextCursor: null });
    render(<PhotosTab />);
    const retry = await screen.findByRole("button", { name: "Retry" });
    expect(screen.queryByText("No photos yet.")).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("Could not load trip photos.");
    fireEvent.click(retry);
    expect(await screen.findByText("No photos yet.")).toBeVisible();
  });

  it("keeps previews while retrying one page and aborts the retry on exit", async () => {
    const late = Promise.withResolvers<never>();
    photosApiMock.bffListTripPhotos
      .mockResolvedValueOnce({ results: [PHOTO], nextCursor: "older" })
      .mockRejectedValueOnce(new Error())
      .mockReturnValueOnce(late.promise);
    const view = render(<TripPreviewProvider><PhotosTab /></TripPreviewProvider>);
    fireEvent.click(await screen.findByRole("button", { name: "Load more photos" }));
    const retry = await screen.findByRole("button", { name: "Retry" });
    fireEvent.click(retry);
    fireEvent.click(retry);
    expect(photosApiMock.bffListTripPhotos).toHaveBeenCalledTimes(3);
    const options = photosApiMock.bffListTripPhotos.mock.calls[2][1];
    expect(options.cursor).toBe("older");
    const more = screen.getByRole("button", { name: "Load more photos" });
    expect(more).toBeDisabled();
    expect(more).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("button", { name: /Open photo/ })).toBeVisible();
    view.rerender(<TripPreviewProvider>New tab</TripPreviewProvider>);
    expect(options.signal.aborted).toBe(true);
    await act(async () => late.reject({ response: { status: 403 } }));
    expect(screen.getByText("New tab")).toBeVisible();
  });

  it("shows an empty state when the trip has no photos", async () => {
    photosApiMock.bffListTripPhotos.mockResolvedValueOnce({
      results: [],
      nextCursor: null,
      previousCursor: null,
    });

    render(<PhotosTab />);

    expect(await screen.findByText("No photos yet.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Upload photos" })).toBeInTheDocument();
  });

  it("skips unchanged tiles on individual toggles and downloads in gallery order", async () => {
    const thumbnail = vi.spyOn(thumbnails, "PhotoThumbnail");
    photosApiMock.bffListTripPhotos.mockResolvedValueOnce({
      results: [PHOTO, SECOND_PHOTO], nextCursor: null,
    });
    photosApiMock.bffDownloadTripPhotosZip.mockRejectedValueOnce(new Error("offline"));
    render(<TripPreviewProvider><PhotosTab /></TripPreviewProvider>);
    await screen.findByAltText("Photo uploaded by Minh");
    await screen.findByAltText("Photo uploaded by Lan");
    fireEvent.click(screen.getByRole("button", { name: "Select" }));
    const first = screen.getByRole("button", { name: "Select photo uploaded by Minh, 1" });
    const second = screen.getByRole("button", { name: "Select photo uploaded by Lan, 2" });

    thumbnail.mockClear();
    fireEvent.click(second);
    expect(second).toHaveAttribute("aria-pressed", "true");
    expect(first).toHaveAttribute("aria-pressed", "false");
    expect(thumbnail.mock.calls.map(([props]) => props.photo.id)).toEqual([SECOND_PHOTO.id]);
    fireEvent.click(first);
    fireEvent.click(screen.getByRole("button", { name: "Download 2 selected photos" }));
    await screen.findByRole("alert");
    expect(photosApiMock.bffDownloadTripPhotosZip).toHaveBeenCalledWith(
      "trip_1", [PHOTO.id, SECOND_PHOTO.id],
    );
    fireEvent.click(second);
    expect(second).toHaveAccessibleName("Select photo uploaded by Lan, 2");
    expect(first).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(photosApiMock.bffFetchTripPhotoAssetBlob).toHaveBeenCalledTimes(2);
  });

  it("blocks duplicate context menu downloads only while the photo is downloading", async () => {
    const pending = Promise.withResolvers<never>();
    photosApiMock.bffListTripPhotos.mockResolvedValueOnce({ results: [PHOTO], nextCursor: null });
    photosApiMock.bffDownloadTripPhoto.mockReturnValueOnce(pending.promise)
      .mockRejectedValueOnce(new Error("offline"));
    render(<PhotosTab />);
    const tile = await screen.findByRole("button", { name: /Open photo uploaded by Minh/ });
    async function download() {
      fireEvent.contextMenu(tile);
      fireEvent.click(await screen.findByRole("menuitem", { name: "Download" }));
    }

    await download();
    await download();
    expect(photosApiMock.bffDownloadTripPhoto).toHaveBeenCalledOnce();
    await act(async () => pending.reject(new Error("offline")));
    await download();
    expect(photosApiMock.bffDownloadTripPhoto).toHaveBeenCalledTimes(2);
    expect(photosApiMock.bffDownloadTripPhoto).toHaveBeenLastCalledWith("trip_1", PHOTO.id);
  });

  it("updates thumbnail metadata and opens the current photo when its ID stays the same", async () => {
    const props = {
      tripId: "trip_1", selectionMode: false, selectedIds: new Set<string>(),
      onOpen: vi.fn(), onToggleSelect: vi.fn(), onRequestDownload: vi.fn(), onEnterSelection: vi.fn(),
    };
    const view = render(<PhotoGrid {...props} photos={[PHOTO]} />);
    await screen.findByAltText("Photo uploaded by Minh");
    const updated = { ...PHOTO, uploaded_by: SECOND_PHOTO.uploaded_by, thumbnail_width: 240 };
    view.rerender(<PhotoGrid {...props} photos={[updated]} />);
    expect(screen.getByAltText("Photo uploaded by Lan")).toHaveAttribute("width", "240");
    fireEvent.click(screen.getByRole("button", { name: "Open photo uploaded by Lan, 1" }));
    expect(props.onOpen).toHaveBeenCalledWith(updated);
  });

  it("distinguishes loaded photos and keeps ZIP errors next to the selection", async () => {
    photosApiMock.bffListTripPhotos
      .mockResolvedValueOnce({ results: [PHOTO], nextCursor: "older" })
      .mockResolvedValueOnce({ results: [SECOND_PHOTO], nextCursor: null });
    photosApiMock.bffDownloadTripPhotosZip.mockRejectedValue(new Error("offline"));
    render(<PhotosTab />);
    const button = (name: string) => screen.getByRole("button", { name });
    fireEvent.click(await screen.findByRole("button", { name: "Select" }));
    fireEvent.click(button("Select loaded"));
    fireEvent.click(button("Download 1 selected photo"));
    const toolbar = screen.getByRole("group", { name: "Photo selection" });
    expect(await within(toolbar).findByRole("alert")).toHaveTextContent("Could not download photos.");
    expect(photosApiMock.bffDownloadTripPhotosZip).toHaveBeenCalledWith("trip_1", [PHOTO.id]);
    expect(within(toolbar).getByText("1 selected")).toBeVisible();
    fireEvent.click(button("Load more photos"));
    fireEvent.click(await screen.findByRole("button", { name: "Select all" }));
    fireEvent.click(button("Download 2 selected photos"));
    await within(toolbar).findByRole("alert");
    expect(photosApiMock.bffDownloadTripPhotosZip).toHaveBeenLastCalledWith(
      "trip_1", [PHOTO.id, SECOND_PHOTO.id],
    );
    fireEvent.click(button("Exit selection mode"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("renders gallery photos and loads the next page on demand", async () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      bottom: 1080,
      height: 991,
      left: 0,
      right: 1596,
      toJSON: () => ({}),
      top: 89,
      width: 1596,
      x: 0,
      y: 89,
    });
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 1920,
    });
    Object.defineProperty(window, "innerHeight", {
      configurable: true,
      value: 1080,
    });
    photosApiMock.bffListTripPhotos
      .mockResolvedValueOnce({
        results: [PHOTO],
        nextCursor: "page-2",
        previousCursor: null,
      })
      .mockResolvedValueOnce({
        results: [{ ...PHOTO, id: "photo_2" }],
        nextCursor: null,
        previousCursor: null,
      });

    render(<PhotosTab />);

    expect(await screen.findByRole("button", { name: /Open photo uploaded by Minh/i }))
      .toBeInTheDocument();
    expect(photosApiMock.bffListTripPhotos).toHaveBeenNthCalledWith(
      1,
      "trip_1",
      expect.objectContaining({
        pageSize: 28,
        signal: expect.any(AbortSignal),
      }),
    );
    await waitFor(() => {
      expect(screen.getByAltText("Photo uploaded by Minh")).toHaveAttribute(
        "src",
        "blob:trip-photo-1",
      );
    });
    expect(photosApiMock.bffFetchTripPhotoAssetBlob).toHaveBeenCalledWith(
      "trip_1",
      "photo_1",
      "thumbnail",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Load more photos" }));

    await waitFor(() => {
      expect(photosApiMock.bffListTripPhotos).toHaveBeenNthCalledWith(
        2,
        "trip_1",
        expect.objectContaining({ cursor: "page-2", pageSize: 28 }),
      );
    });
    await waitFor(() => {
      expect(screen.getAllByAltText("Photo uploaded by Minh")).toHaveLength(2);
    });
    await waitFor(() => {
      expect(screen.getAllByAltText("Photo uploaded by Minh")[1]).toHaveAttribute(
        "src",
        "blob:trip-photo-2",
      );
    });
  });

  it("keeps the gallery visible when one thumbnail request fails", async () => {
    photosApiMock.bffListTripPhotos.mockResolvedValueOnce({
      results: [PHOTO, SECOND_PHOTO],
      nextCursor: null,
      previousCursor: null,
    });
    photosApiMock.bffFetchTripPhotoAssetBlob.mockImplementation(
      async (_tripId: string, photoId: string) => {
        if (photoId === "photo_1") {
          throw new Error("thumbnail unavailable");
        }
        return new Blob(["image"], { type: "image/webp" });
      },
    );

    render(<PhotosTab />);

    expect(await screen.findByRole("button", { name: /Open photo uploaded by Minh/i }))
      .toBeInTheDocument();
    expect(await screen.findByRole("button", { name: /Open photo uploaded by Lan/i }))
      .toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByAltText("Photo uploaded by Lan")).toHaveAttribute(
        "src",
        "blob:trip-photo-1",
      );
    });
    await waitFor(() => {
      expect(screen.queryByText("Could not load trip photos.")).not.toBeInTheDocument();
    });
  });

  it("opens a medium-image lightbox from the thumbnail gallery", async () => {
    photosApiMock.bffListTripPhotos.mockResolvedValueOnce({
      results: [PHOTO],
      nextCursor: null,
      previousCursor: null,
    });

    render(<PhotosTab />);

    fireEvent.click(await screen.findByRole("button", { name: /Open photo uploaded by Minh/i }));

    const dialog = await screen.findByRole("dialog", { name: "Photo detail" });
    await waitFor(() => {
      expect(within(dialog).getByAltText("Selected photo uploaded by Minh")).toHaveAttribute(
        "src",
        "blob:trip-photo-2",
      );
    });
    expect(photosApiMock.bffFetchTripPhotoAssetBlob).toHaveBeenCalledWith(
      "trip_1",
      "photo_1",
      "medium",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("navigates the opened lightbox through adjacent album photos", async () => {
    photosApiMock.bffListTripPhotos.mockResolvedValueOnce({
      results: [PHOTO, SECOND_PHOTO],
      nextCursor: null,
      previousCursor: null,
    });

    render(<PhotosTab />);

    fireEvent.click(await screen.findByRole("button", { name: /Open photo uploaded by Minh/i }));

    const dialog = await screen.findByRole("dialog", { name: "Photo detail" });
    await waitFor(() => {
      expect(within(dialog).getByAltText("Selected photo uploaded by Minh")).toHaveAttribute(
        "src",
        expect.stringMatching(/^blob:trip-photo-/),
      );
    });

    const stage = dialog.querySelector("[data-photo-lightbox-stage]");
    if (!(stage instanceof HTMLElement)) {
      throw new Error("Photo lightbox stage was not rendered.");
    }
    fireEvent.mouseEnter(stage);

    expect(within(dialog).getByRole("button", { name: "Previous photo" })).toBeDisabled();
    const nextButton = within(dialog).getByRole("button", { name: "Next photo" });
    expect(nextButton).toBeEnabled();
    fireEvent.click(nextButton);

    await waitFor(() => {
      expect(photosApiMock.bffFetchTripPhotoAssetBlob).toHaveBeenCalledWith(
        "trip_1",
        "photo_2",
        "medium",
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
    });
    await waitFor(() => {
      expect(within(dialog).getByAltText("Selected photo uploaded by Lan")).toHaveAttribute(
        "src",
        expect.stringMatching(/^blob:trip-photo-/),
      );
    });

    expect(within(dialog).getByRole("button", { name: "Previous photo" })).toBeEnabled();
    expect(within(dialog).getByRole("button", { name: "Next photo" })).toBeDisabled();

    fireEvent.keyDown(dialog, { key: "ArrowLeft" });

    await waitFor(() => {
      expect(photosApiMock.bffFetchTripPhotoAssetBlob).toHaveBeenCalledWith(
        "trip_1",
        "photo_1",
        "medium",
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
    });
    await waitFor(() => {
      expect(within(dialog).getByAltText("Selected photo uploaded by Minh")).toHaveAttribute(
        "src",
        expect.stringMatching(/^blob:trip-photo-/),
      );
    });
  });

  it("surfaces preprocess failure copy when a photo cannot be read", async () => {
    photosApiMock.bffListTripPhotos.mockResolvedValueOnce({
      results: [],
      nextCursor: null,
      previousCursor: null,
    });
    vi.mocked(prepareTripPhotoFiles).mockResolvedValueOnce({
      ok: false,
      message: "Could not read this photo. Convert it to JPEG and try again.",
    });

    render(<PhotosTab />);
    await screen.findByText("No photos yet.");

    const uploadButton = screen.getByRole("button", { name: "Upload photos" });
    const targetInput = uploadButton.parentElement?.querySelector('input[type="file"]');
    if (!(targetInput instanceof HTMLInputElement)) {
      throw new Error("Empty-state file input was not rendered next to the CTA.");
    }
    fireEvent.change(targetInput, {
      target: {
        files: [new File(["bad"], "broken.jpg", { type: "image/jpeg" })],
      },
    });

    expect(
      await screen.findByText(
        "Could not read this photo. Convert it to JPEG and try again.",
      ),
    ).toBeInTheDocument();
    expect(photosApiMock.bffUploadTripPhotos).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog", { name: "Review photos" })).not.toBeInTheDocument();
  });

  it("ignores overlapping picks and a late decode after changing users", async () => {
    photosApiMock.bffListTripPhotos.mockResolvedValue({ results: [], nextCursor: null });
    const file = new File(["a"], "a.jpg", { type: "image/jpeg" });
    let finish!: () => void;
    vi.mocked(prepareTripPhotoFiles).mockImplementationOnce(() => new Promise((resolve) => {
      finish = () => resolve({ ok: true, files: [file] });
    }));
    const view = render(<PhotosTab />);
    await screen.findByText("No photos yet.");
    const inputs = view.container.querySelectorAll("input");
    for (const input of inputs) fireEvent.change(input, { target: { files: [file] } });
    expect(prepareTripPhotoFiles).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Optimizing photos…")).toBeVisible();
    session.user.id = "user_2";
    view.rerender(<PhotosTab />);
    await act(async () => finish());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it.each(["user", "trip", "cancelled"])("drops the review and cancels a slow upload on %s change", async (change) => {
    photosApiMock.bffListTripPhotos.mockResolvedValue({ results: [], nextCursor: null });
    photosApiMock.bffUploadTripPhotos.mockReturnValue(new Promise(() => {}));
    const view = render(<PhotosTab />);
    await screen.findByText("No photos yet.");
    const input = view.container.querySelector('input[capture="environment"]');
    if (!input) throw new Error("Missing camera input");
    fireEvent.change(input, { target: { files: [new File(["x"], "private.jpg")] } });
    const submit = await screen.findByRole("button", { name: "Upload 1 photo" });
    fireEvent.click(submit);
    fireEvent.click(submit);
    expect(photosApiMock.bffUploadTripPhotos).toHaveBeenCalledTimes(1);
    const { signal } = photosApiMock.bffUploadTripPhotos.mock.calls[0][2];
    if (change === "user") session.user.id = "user_2";
    if (change === "trip") session.tripId = "trip_2";
    if (change === "cancelled") session.status = "CANCELLED";
    view.rerender(<PhotosTab />);
    expect(signal.aborted).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:trip-photo-1");
    if (change === "cancelled") expect(screen.queryByText("Take photo")).toBeNull();
  });

  it("deletes a removable photo after confirmation", async () => {
    photosApiMock.bffListTripPhotos.mockResolvedValueOnce({
      results: [PHOTO],
      nextCursor: null,
      previousCursor: null,
    });
    photosApiMock.bffDeleteTripPhoto.mockResolvedValueOnce(undefined);

    render(<PhotosTab />);

    fireEvent.click(await screen.findByRole("button", { name: /Open photo uploaded by Minh/i }));
    const dialog = await screen.findByRole("dialog", { name: "Photo detail" });
    const stage = dialog.querySelector("[data-photo-lightbox-stage]");
    if (!(stage instanceof HTMLElement)) {
      throw new Error("Photo lightbox stage was not rendered.");
    }
    fireEvent.mouseEnter(stage);
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete photo uploaded by Minh" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete photo" }));

    await waitFor(() => {
      expect(photosApiMock.bffDeleteTripPhoto).toHaveBeenCalledWith("trip_1", "photo_1");
    });
    await waitFor(() => {
      expect(screen.queryByAltText("Photo uploaded by Minh")).not.toBeInTheDocument();
    });
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:trip-photo-1");
  });

  it("stages selected files and only uploads after the user confirms", async () => {
    photosApiMock.bffListTripPhotos.mockResolvedValueOnce({
      results: [],
      nextCursor: null,
      previousCursor: null,
    });
    const uploaded: TripPhoto = { ...PHOTO, id: "photo_new" };
    photosApiMock.bffUploadTripPhotos.mockResolvedValueOnce([uploaded]);

    render(<PhotosTab />);
    await screen.findByText("No photos yet.");

    const uploadButton = screen.getByRole("button", { name: "Upload photos" });
    const stagedInput = uploadButton.parentElement?.querySelector('input[type="file"]');
    if (!(stagedInput instanceof HTMLInputElement)) {
      throw new Error("Empty-state file input was not rendered next to the CTA.");
    }
    const file = new File(["x"], "trip.jpg", { type: "image/jpeg" });
    fireEvent.change(stagedInput, { target: { files: [file] } });

    const dialog = await screen.findByRole("dialog", { name: "Review photos" });
    expect(within(dialog).getByAltText("trip.jpg")).toBeInTheDocument();
    expect(photosApiMock.bffUploadTripPhotos).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole("button", { name: "Upload 1 photo" }));

    await waitFor(() => {
      expect(photosApiMock.bffUploadTripPhotos).toHaveBeenCalledWith("trip_1", [file], {
        id: expect.any(String), actorId: "user_1", signal: expect.any(AbortSignal),
      });
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Review photos" })).not.toBeInTheDocument();
    });
  });

  it("cancels staging without calling the upload API", async () => {
    photosApiMock.bffListTripPhotos.mockResolvedValueOnce({
      results: [],
      nextCursor: null,
      previousCursor: null,
    });

    render(<PhotosTab />);
    await screen.findByText("No photos yet.");

    const uploadButton = screen.getByRole("button", { name: "Upload photos" });
    const stagedInput = uploadButton.parentElement?.querySelector('input[type="file"]');
    if (!(stagedInput instanceof HTMLInputElement)) {
      throw new Error("Empty-state file input was not rendered next to the CTA.");
    }
    fireEvent.change(stagedInput, {
      target: { files: [new File(["x"], "trip.jpg", { type: "image/jpeg" })] },
    });

    const dialog = await screen.findByRole("dialog", { name: "Review photos" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Review photos" })).not.toBeInTheDocument();
    });
    expect(photosApiMock.bffUploadTripPhotos).not.toHaveBeenCalled();
  });

  it("keeps a confirmed storage failure distinct from an earlier lost response", async () => {
    photosApiMock.bffListTripPhotos.mockResolvedValue({ results: [], nextCursor: null });
    const failure = { response: { status: 500, data: { error_code: "PHOTO_STORAGE_ERROR" } } };
    photosApiMock.bffUploadTripPhotos
      .mockRejectedValueOnce(failure)
      .mockRejectedValueOnce(new Error("lost"))
      .mockRejectedValueOnce(failure);
    const view = render(<PhotosTab />);
    await screen.findByText("No photos yet.");
    const input = view.container.querySelector("input[capture]");
    if (!input) throw new Error("Missing camera input");
    fireEvent.change(input, { target: { files: [new File(["x"], "trip.jpg")] } });
    const submit = await screen.findByRole("button", { name: "Upload 1 photo" });
    fireEvent.click(submit);
    expect(await screen.findByRole("alert")).toHaveTextContent(/^We could not save the photos. Please try again.$/);
    fireEvent.click(submit);
    await screen.findByText(/may already be saved/);
    fireEvent.click(submit);
    await screen.findByText(/Please try again.*may already be saved/);
    expect(submit).toBeEnabled();
  });

  it.each(["remove", "cancel", "retake"])("refreshes after an uncertain upload and %s", async (action) => {
    photosApiMock.bffListTripPhotos
      .mockResolvedValueOnce({ results: [], nextCursor: null })
      .mockResolvedValueOnce({
        results: action === "retake" ? [SECOND_PHOTO, PHOTO] : [PHOTO], nextCursor: null,
      });
    photosApiMock.bffUploadTripPhotos
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce([SECOND_PHOTO]);
    const view = render(<PhotosTab />);
    await screen.findByText("No photos yet.");
    const input = view.container.querySelector("input[capture]");
    if (!input) throw new Error("Missing camera input");
    fireEvent.change(input, { target: { files: [new File(["x"], "trip.jpg")] } });
    const dialog = await screen.findByRole("dialog", { name: "Review photos" });
    const button = (name: string) => within(dialog).getByRole("button", { name });
    fireEvent.click(button("Upload 1 photo"));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("may already be saved");
    if (action === "retake") {
      const camera = dialog.querySelector("input[capture]");
      if (!camera) throw new Error("Missing retake input");
      fireEvent.change(camera, { target: { files: [new File(["y"], "replacement.jpg")] } });
      await within(dialog).findByAltText("replacement.jpg");
      expect(within(dialog).getByRole("alert")).toHaveTextContent("may already be saved");
      fireEvent.click(button("Retry upload"));
      await screen.findByAltText("Photo uploaded by Lan");
    } else {
      fireEvent.click(button(action === "remove" ? "Remove trip.jpg" : "Cancel"));
    }
    expect(await screen.findByAltText("Photo uploaded by Minh")).toBeVisible();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(photosApiMock.bffUploadTripPhotos).toHaveBeenCalledTimes(action === "retake" ? 2 : 1);
  });

  it("revokes thumbnail and medium object URLs on cleanup", async () => {
    photosApiMock.bffListTripPhotos.mockResolvedValueOnce({
      results: [PHOTO],
      nextCursor: null,
      previousCursor: null,
    });

    const { unmount } = render(<PhotosTab />);

    fireEvent.click(await screen.findByRole("button", { name: /Open photo uploaded by Minh/i }));
    const dialog = await screen.findByRole("dialog", { name: "Photo detail" });
    await waitFor(() => {
      expect(within(dialog).getByAltText("Selected photo uploaded by Minh")).toHaveAttribute(
        "src",
        "blob:trip-photo-2",
      );
    });

    unmount();

    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:trip-photo-1");
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:trip-photo-2");
  });

  it("only mounts nearby previews, reauthorizes a revisit and drops them on access loss", async () => {
    const intersections = new Map<Element, (near: boolean) => void>();
    vi.stubGlobal("IntersectionObserver", class {
      constructor(private callback: (entries: { isIntersecting: boolean }[]) => void) {}
      observe(element: Element) {
        intersections.set(element, (isIntersecting) => this.callback([{ isIntersecting }]));
      }
      disconnect() {}
    });
    photosApiMock.bffListTripPhotos.mockResolvedValue({
      results: [PHOTO, SECOND_PHOTO], nextCursor: null, previousCursor: null,
    });
    const gallery = <TripPreviewProvider><PhotosTab /></TripPreviewProvider>;
    const { rerender } = render(gallery);
    async function showFirst() {
      const button = await screen.findByRole("button", { name: /Open photo uploaded by Minh/i });
      const observe = intersections.get(button.children[0]);
      if (!observe) throw new Error("Thumbnail was not observed");
      act(() => observe(true));
      return screen.findByAltText("Photo uploaded by Minh");
    }
    await screen.findByRole("button", { name: /Open photo uploaded by Minh/i });
    expect(photosApiMock.bffFetchTripPhotoAssetBlob).not.toHaveBeenCalled();
    expect(await showFirst()).toHaveAttribute("src", "blob:trip-photo-1");
    rerender(<TripPreviewProvider>{null}</TripPreviewProvider>);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:trip-photo-1");
    rerender(gallery);
    expect(await showFirst()).toHaveAttribute("src", "blob:trip-photo-2");
    expect(photosApiMock.bffListTripPhotos).toHaveBeenCalledTimes(2);
    expect(photosApiMock.bffFetchTripPhotoAssetBlob).toHaveBeenCalledOnce();
    photosApiMock.bffFetchTripPhotoAssetBlob.mockRejectedValueOnce({
      response: { status: 404, data: { error_code: "TRIP_NOT_FOUND" } },
    });
    const other = screen.getByRole("button", { name: /Open photo uploaded by Lan/i });
    act(() => intersections.get(other.children[0])?.(true));
    expect(await screen.findByRole("alert")).toHaveTextContent("Trip access lost");
    // The alert commits before React flushes the unmounted preview's effect cleanup.
    await waitFor(() => expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:trip-photo-2"));
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
  });

  it("releases the gallery and lightbox when a download reveals lost membership", async () => {
    photosApiMock.bffListTripPhotos.mockResolvedValue({ results: [PHOTO], nextCursor: null });
    photosApiMock.bffDownloadTripPhoto.mockRejectedValue({
      response: { status: 404, data: { error_code: "TRIP_NOT_FOUND" } },
    });
    render(<TripPreviewProvider><PhotosTab /></TripPreviewProvider>);
    fireEvent.click(await screen.findByRole("button", { name: /Open photo uploaded by Minh/i }));
    const selected = await screen.findByAltText("Selected photo uploaded by Minh");
    fireEvent.mouseMove(selected);
    fireEvent.click(screen.getByRole("button", { name: "Download photo uploaded by Minh" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Trip access lost");
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:trip-photo-1");
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:trip-photo-2");
  });

  it("allows a fresh list request after a temporary authentication failure", async () => {
    photosApiMock.bffListTripPhotos
      .mockRejectedValueOnce({ response: { status: 401, data: { code: "refresh_auth_soft_failed" } } })
      .mockResolvedValueOnce({ results: [PHOTO], nextCursor: null });
    render(<TripPreviewProvider><PhotosTab /></TripPreviewProvider>);
    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    expect(await screen.findByAltText("Photo uploaded by Minh")).toBeInTheDocument();
  });
});
