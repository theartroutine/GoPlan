import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { TripMemoryVideo } from "@/features/trips/domain/memory-types";

const memoriesApiMock = vi.hoisted(() => ({
  bffDownloadTripMemoryVideo: vi.fn(),
  bffFetchTripMemoryAssetBlob: vi.fn(),
}));

vi.mock("@/features/trips/infrastructure/memories-api", () => memoriesApiMock);

const downloadFileMock = vi.hoisted(() => ({
  triggerBrowserDownload: vi.fn(),
}));

vi.mock("@/features/trips/infrastructure/download-file", () => downloadFileMock);

import { MemoryVideoCard } from "@/features/trips/presentation/memory-video-card";

// Radix DropdownMenu needs hasPointerCapture / releasePointerCapture in jsdom to open.
// ResizeObserver and scrollIntoView are stubbed globally in test/setup.ts.
beforeAll(() => {
  if (!Element.prototype.hasPointerCapture) {
    Element.prototype.hasPointerCapture = () => false;
  }
  if (!Element.prototype.releasePointerCapture) {
    Element.prototype.releasePointerCapture = () => {};
  }
});

function memory(overrides: Partial<TripMemoryVideo> = {}): TripMemoryVideo {
  return {
    id: "memory_1",
    trip_id: "trip_1",
    title: "Da Nang recap",
    status: "ready",
    source_mode: "manual",
    source_photo_count: 12,
    duration_seconds: 95,
    music: { key: "sunrise", title: "Sunrise Road", artist: "GoPlan", license: "CC-BY" },
    created_by: { id: "user_1", display_name: "Minh" },
    can_manage: true,
    can_rename: true,
    can_retry: false,
    can_delete: true,
    can_enable_share: true,
    can_download: true,
    share: { enabled: false, url: null },
    render_error: null,
    updated_at: "2026-05-24T01:00:00Z",
    created_at: "2026-05-24T00:00:00Z",
    ...overrides,
  };
}

function openMenu() {
  // Radix's uncontrolled DropdownMenu opens on pointerDown (button 0, ctrlKey false).
  // We stop at pointerUp — a trailing click would re-toggle the menu closed.
  const trigger = screen.getByRole("button", { name: "Memory actions" });
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: "mouse" });
  fireEvent.pointerUp(trigger, { button: 0, pointerType: "mouse" });
}

describe("MemoryVideoCard", () => {
  beforeEach(() => {
    let index = 0;
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: vi.fn(() => `blob:poster-${(index += 1)}`),
    });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: vi.fn() });
    memoriesApiMock.bffFetchTripMemoryAssetBlob.mockResolvedValue(
      new Blob(["poster"], { type: "image/webp" }),
    );
    memoriesApiMock.bffDownloadTripMemoryVideo.mockResolvedValue({
      blob: new Blob(["video"], { type: "video/mp4" }),
      filename: "da-nang-recap.mp4",
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders the play target and a duration badge for a ready memory", () => {
    render(
      <MemoryVideoCard tripStatus="PLANNING" onRetry={vi.fn()} memory={memory()} onDelete={vi.fn()} onPlay={vi.fn()} onShare={vi.fn()} />,
    );
    expect(screen.getByRole("button", { name: "Play Da Nang recap" })).toBeInTheDocument();
    expect(screen.getByText("1:35")).toBeInTheDocument();
    expect(screen.getByText("12 photos")).toBeInTheDocument();
  });

  it("uses the latest retry handler even when the video is unchanged", () => {
    const props = {
      memory: memory({ status: "failed", can_retry: true }),
      onDelete: vi.fn(), onPlay: vi.fn(), onShare: vi.fn(), onRetry: vi.fn(),
    };
    const { rerender } = render(<MemoryVideoCard {...props} tripStatus="ONGOING" />);
    const retry = vi.fn();
    rerender(<MemoryVideoCard {...props} tripStatus="ONGOING" onRetry={retry} />);

    fireEvent.click(screen.getByRole("button", { name: "Choose photos again" }));
    expect(retry).toHaveBeenCalledOnce();
    expect(props.onRetry).not.toHaveBeenCalled();
  });

  it("announces a download until it finishes", async () => {
    let finish: (download: { blob: Blob; filename: string }) => void = () => {};
    memoriesApiMock.bffDownloadTripMemoryVideo.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    render(
      <MemoryVideoCard tripStatus="PLANNING" onRetry={vi.fn()} memory={memory()} onDelete={vi.fn()} onPlay={vi.fn()} onShare={vi.fn()} />,
    );
    openMenu();
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Download" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Downloading video…");

    finish({ blob: new Blob(["video"]), filename: "recap.mp4" });
    await waitFor(() => expect(screen.queryByRole("status")).not.toBeInTheDocument());
  });

  it("plays when the poster is clicked", () => {
    const onPlay = vi.fn();
    render(
      <MemoryVideoCard tripStatus="PLANNING" onRetry={vi.fn()} memory={memory()} onDelete={vi.fn()} onPlay={onPlay} onShare={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Play Da Nang recap" }));
    expect(onPlay).toHaveBeenCalledTimes(1);
  });

  it("exposes share, authenticated download, and delete in the actions menu for a manageable ready memory", async () => {
    const onShare = vi.fn();
    const onDelete = vi.fn();
    render(
      <MemoryVideoCard tripStatus="PLANNING" onRetry={vi.fn()} memory={memory()} onDelete={onDelete} onPlay={vi.fn()} onShare={onShare} />,
    );
    openMenu();
    const menu = screen.getByRole("menu");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Share" }));
    expect(onShare).toHaveBeenCalledTimes(1);

    openMenu();
    fireEvent.click(
      within(screen.getByRole("menu")).getByRole("menuitem", { name: "Download" }),
    );
    await waitFor(() =>
      expect(memoriesApiMock.bffDownloadTripMemoryVideo).toHaveBeenCalledWith(
        "trip_1",
        "memory_1",
        "da-nang-recap.mp4",
      ),
    );
    expect(downloadFileMock.triggerBrowserDownload).toHaveBeenCalledWith(
      expect.any(Blob),
      "da-nang-recap.mp4",
    );

    openMenu();
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Delete memory" }));
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  it("does not render an actions menu while queued or rendering", () => {
    render(
      <MemoryVideoCard
        tripStatus="PLANNING"
        onRetry={vi.fn()}
        memory={memory({ status: "queued" })}
        onDelete={vi.fn()}
        onPlay={vi.fn()}
        onShare={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: "Memory actions" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Play/ })).not.toBeInTheDocument();
  });

  it("shows the rendering badge and no actions while rendering", () => {
    render(
      <MemoryVideoCard
        tripStatus="PLANNING"
        onRetry={vi.fn()}
        memory={memory({ status: "rendering" })}
        onDelete={vi.fn()} onPlay={vi.fn()} onShare={vi.fn()}
      />,
    );
    expect(screen.getByText("Rendering…")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Memory actions" })).not.toBeInTheDocument();
  });

  it("offers rename while rendering when the server and live trip allow it, and never delete", async () => {
    const onRename = vi.fn();
    const rendering = memory({ status: "rendering" });
    render(
      <MemoryVideoCard
        tripStatus="COMPLETED"
        memory={rendering}
        onRename={onRename}
        onRetry={vi.fn()} onDelete={vi.fn()} onPlay={vi.fn()} onShare={vi.fn()}
      />,
    );
    openMenu();
    const menu = screen.getByRole("menu");
    expect(within(menu).queryByRole("menuitem", { name: "Delete memory" })).not.toBeInTheDocument();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Rename" }));
    await waitFor(() => expect(onRename).toHaveBeenCalledWith(
      rendering,
      screen.getByRole("button", { name: "Memory actions" }),
    ));
  });

  it.each([
    ["a cancelled trip", "CANCELLED", true],
    ["an unknown trip state", null, true],
    ["a server flag that denies it", "PLANNING", false],
  ] as const)("hides rename for %s", (_label, tripStatus, canRename) => {
    render(
      <MemoryVideoCard
        tripStatus={tripStatus}
        memory={memory({ status: "rendering", can_rename: canRename })}
        onRename={vi.fn()}
        onRetry={vi.fn()} onDelete={vi.fn()} onPlay={vi.fn()} onShare={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: "Memory actions" })).not.toBeInTheDocument();
  });

  it("shows the failed badge and error, and offers only delete in the menu", () => {
    const onRetry = vi.fn();
    render(
      <MemoryVideoCard
        tripStatus="PLANNING"
        onRetry={onRetry}
        memory={memory({
          status: "failed",
          can_download: false,
          can_retry: true,
          can_enable_share: false,
          render_error: { code: "MEMORY_SOURCE_UNAVAILABLE", message: "A source photo file is missing." },
        })}
        onDelete={vi.fn()}
        onPlay={vi.fn()}
        onShare={vi.fn()}
      />,
    );
    expect(screen.getByText("Render failed")).toBeInTheDocument();
    expect(screen.getByText("A source photo file is missing.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Choose photos again" }));
    expect(onRetry).toHaveBeenCalledOnce();
    openMenu();
    const menu = screen.getByRole("menu");
    expect(within(menu).queryByRole("menuitem", { name: "Share" })).not.toBeInTheDocument();
    expect(within(menu).queryByRole("menuitem", { name: "Download" })).not.toBeInTheDocument();
    expect(within(menu).getByRole("menuitem", { name: "Delete memory" })).toBeInTheDocument();
  });
  it("keeps watch, download and disable link but no retry or delete on a cancelled trip", () => {
    const onShare = vi.fn();
    const { rerender } = render(
      <MemoryVideoCard
        tripStatus="CANCELLED"
        onRetry={vi.fn()}
        memory={memory({ share: { enabled: true, url: "https://goplan.test/s/1" } })}
        onDelete={vi.fn()} onPlay={vi.fn()} onShare={onShare}
      />,
    );
    expect(screen.getByRole("button", { name: "Play Da Nang recap" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Manage link" }));
    expect(onShare).toHaveBeenCalledOnce();
    openMenu();
    const menu = screen.getByRole("menu");
    expect(within(menu).getByRole("menuitem", { name: "Download" })).toBeInTheDocument();
    expect(within(menu).queryByRole("menuitem", { name: "Delete memory" })).not.toBeInTheDocument();

    rerender(
      <MemoryVideoCard
        tripStatus="CANCELLED"
        onRetry={vi.fn()}
        memory={memory()}
        onDelete={vi.fn()} onPlay={vi.fn()} onShare={onShare}
      />,
    );
    expect(screen.queryByRole("button", { name: "Share" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Manage link" })).not.toBeInTheDocument();

    rerender(
      <MemoryVideoCard
        tripStatus="CANCELLED"
        onRetry={vi.fn()}
        memory={memory({ status: "failed", can_download: false, can_retry: true })}
        onDelete={vi.fn()} onPlay={vi.fn()} onShare={onShare}
      />,
    );
    expect(screen.queryByRole("button", { name: "Choose photos again" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Memory actions" })).not.toBeInTheDocument();
  });

  it("hides manage actions from members who are not the creator or captain", () => {
    render(
      <MemoryVideoCard
        tripStatus="ONGOING"
        onRetry={vi.fn()}
        memory={memory({
          can_manage: false, can_rename: false, can_delete: false, can_enable_share: false,
          share: { enabled: true, url: "https://goplan.test/s/1" },
        })}
        onDelete={vi.fn()} onPlay={vi.fn()} onShare={vi.fn()}
      />,
    );
    expect(screen.getByText("Anyone with the link")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Manage link" })).not.toBeInTheDocument();
    openMenu();
    const menu = screen.getByRole("menu");
    expect(within(menu).queryByRole("menuitem", { name: "Share" })).not.toBeInTheDocument();
    expect(within(menu).queryByRole("menuitem", { name: "Delete memory" })).not.toBeInTheDocument();
  });
});
