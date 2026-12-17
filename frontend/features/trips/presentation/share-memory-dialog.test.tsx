import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { TripMemoryVideo } from "@/features/trips/domain/memory-types";

const memoriesApiMock = vi.hoisted(() => ({
  bffDisableTripMemoryShareLink: vi.fn(),
  bffEnableTripMemoryShareLink: vi.fn(),
}));

vi.mock("@/features/trips/infrastructure/memories-api", () => memoriesApiMock);

import { ShareMemoryDialog } from "@/features/trips/presentation/share-memory-dialog";

const MEMORY: TripMemoryVideo = {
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
};

describe("ShareMemoryDialog", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    Object.assign(navigator, {
      clipboard: { writeText: vi.fn().mockResolvedValue(undefined) },
      share: undefined,
    });
  });

  it("requires confirmation before enabling a public link", async () => {
    memoriesApiMock.bffEnableTripMemoryShareLink.mockResolvedValue({
      enabled: true,
      url: "https://goplan.test/m/share-1",
    });

    render(
      <ShareMemoryDialog
        tripStatus="PLANNING"
        tripId="trip_1"
        memory={MEMORY}
        onClose={() => {}}
        onShareChanged={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Enable public link" }));
    expect(memoriesApiMock.bffEnableTripMemoryShareLink).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Make link public" }));

    await waitFor(() => {
      expect(memoriesApiMock.bffEnableTripMemoryShareLink).toHaveBeenCalledWith(
        "trip_1",
        "memory_1",
      );
    });
  });

  it("keeps an enable failure in the confirmation so the user can retry", async () => {
    memoriesApiMock.bffEnableTripMemoryShareLink.mockRejectedValueOnce(new Error("offline"));
    render(
      <ShareMemoryDialog tripStatus="PLANNING" tripId="trip_1" memory={MEMORY} onClose={vi.fn()} onShareChanged={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Enable public link" }));
    fireEvent.click(screen.getByRole("button", { name: "Make link public" }));
    expect(screen.getByRole("dialog")).toContainElement(await screen.findByRole("alert"));
    expect(screen.getByRole("button", { name: "Make link public" })).toBeEnabled();
  });

  it("does not claim success without clipboard support", async () => {
    Object.assign(navigator, { clipboard: undefined });
    render(
      <ShareMemoryDialog
        tripStatus="PLANNING"
        tripId="trip_1"
        memory={{ ...MEMORY, share: { enabled: true, url: "https://goplan.test/m/share-1" } }}
        onClose={vi.fn()}
        onShareChanged={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Could not copy link.");
  });

  it("copies and disables an enabled share link", async () => {
    memoriesApiMock.bffDisableTripMemoryShareLink.mockResolvedValue({
      enabled: false,
      url: null,
    });
    const onShareChanged = vi.fn();

    render(
      <ShareMemoryDialog
        tripStatus="PLANNING"
        tripId="trip_1"
        memory={{
          ...MEMORY,
          share: { enabled: true, url: "https://goplan.test/m/share-1" },
        }}
        onClose={() => {}}
        onShareChanged={onShareChanged}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Copy link" }));

    await waitFor(() => {
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
        "https://goplan.test/m/share-1",
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Disable link" }));

    await waitFor(() => {
      expect(memoriesApiMock.bffDisableTripMemoryShareLink).toHaveBeenCalledWith(
        "trip_1",
        "memory_1",
      );
      expect(onShareChanged).toHaveBeenCalledWith({ enabled: false, url: null });
    });
  });

  it("shows a message when clipboard copy is blocked", async () => {
    Object.assign(navigator, {
      clipboard: { writeText: vi.fn().mockRejectedValue(new Error("blocked")) },
    });

    render(
      <ShareMemoryDialog
        tripStatus="PLANNING"
        tripId="trip_1"
        memory={{
          ...MEMORY,
          share: { enabled: true, url: "https://goplan.test/m/share-1" },
        }}
        onClose={() => {}}
        onShareChanged={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Copy link" }));

    expect(await screen.findByText("Could not copy link.")).toBeInTheDocument();
  });

  it("ignores native share cancellation without showing an error", async () => {
    Object.assign(navigator, {
      share: vi.fn().mockRejectedValue(new DOMException("Cancelled", "AbortError")),
    });

    render(
      <ShareMemoryDialog
        tripStatus="PLANNING"
        tripId="trip_1"
        memory={{
          ...MEMORY,
          share: { enabled: true, url: "https://goplan.test/m/share-1" },
        }}
        onClose={() => {}}
        onShareChanged={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Share" }));

    await waitFor(() => {
      expect(navigator.share).toHaveBeenCalled();
    });
    expect(screen.queryByText("Could not share link.")).not.toBeInTheDocument();
  });

  it("shows a message when native share fails", async () => {
    Object.assign(navigator, {
      share: vi.fn().mockRejectedValue(new Error("share blocked")),
    });

    render(
      <ShareMemoryDialog
        tripStatus="PLANNING"
        tripId="trip_1"
        memory={{
          ...MEMORY,
          share: { enabled: true, url: "https://goplan.test/m/share-1" },
        }}
        onClose={() => {}}
        onShareChanged={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Share" }));

    expect(await screen.findByText("Could not share link.")).toBeInTheDocument();
  });
  it("lets a manager disable an enabled link on a cancelled trip but not turn it back on", async () => {
    memoriesApiMock.bffDisableTripMemoryShareLink.mockResolvedValue({ enabled: false, url: null });
    const onShareChanged = vi.fn();
    render(
      <ShareMemoryDialog
        tripStatus="CANCELLED"
        tripId="trip_1"
        memory={{
          ...MEMORY,
          can_rename: false,
          can_delete: false,
          can_enable_share: false,
          share: { enabled: true, url: "https://goplan.test/m/share-1" },
        }}
        onClose={vi.fn()}
        onShareChanged={onShareChanged}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Disable link" }));

    await waitFor(() => {
      expect(onShareChanged).toHaveBeenCalledWith({ enabled: false, url: null });
    });
    expect(screen.queryByRole("button", { name: "Enable public link" })).not.toBeInTheDocument();
    expect(screen.getByText("This trip was cancelled, so the public link cannot be turned back on."))
      .toBeVisible();
  });

  it("drops an open enable confirmation when stale flags meet a cancelled trip", () => {
    const { rerender } = render(
      <ShareMemoryDialog tripStatus="ONGOING" tripId="trip_1" memory={MEMORY} onClose={vi.fn()} onShareChanged={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Enable public link" }));
    expect(screen.getByRole("button", { name: "Make link public" })).toBeVisible();

    rerender(
      <ShareMemoryDialog tripStatus="CANCELLED" tripId="trip_1" memory={MEMORY} onClose={vi.fn()} onShareChanged={vi.fn()} />,
    );

    expect(screen.queryByRole("button", { name: "Make link public" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Enable public link" })).not.toBeInTheDocument();
    expect(memoriesApiMock.bffEnableTripMemoryShareLink).not.toHaveBeenCalled();
  });
});
