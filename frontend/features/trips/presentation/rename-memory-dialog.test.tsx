import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AxiosError, AxiosHeaders } from "axios";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { TripMemoryVideo } from "@/features/trips/domain/memory-types";

const memoriesApiMock = vi.hoisted(() => ({
  bffUpdateTripMemory: vi.fn(),
}));

vi.mock("@/features/trips/infrastructure/memories-api", () => memoriesApiMock);

import { RenameMemoryDialog } from "@/features/trips/presentation/rename-memory-dialog";
import { TripPreviewProvider } from "@/features/trips/presentation/trip-previews";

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

function apiError(status: number, data: Record<string, unknown>): AxiosError {
  const headers = new AxiosHeaders();
  return new AxiosError("Request failed", "ERR_BAD_REQUEST", { headers }, undefined, {
    status,
    statusText: "",
    headers,
    config: { headers },
    data,
  });
}

function renderDialog(props: Partial<Parameters<typeof RenameMemoryDialog>[0]> = {}) {
  const onClose = vi.fn();
  const onRenamed = vi.fn();
  render(
    <RenameMemoryDialog
      tripId="trip_1"
      memory={memory()}
      onClose={onClose}
      onRenamed={onRenamed}
      {...props}
    />,
  );
  return { onClose, onRenamed, field: screen.getByRole("textbox", { name: "Title" }) };
}

describe("RenameMemoryDialog", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it("focuses the current title and saves the trimmed draft on Enter", async () => {
    const renamed = memory({ title: "Hoi An nights", updated_at: "2026-05-24T02:00:00Z" });
    memoriesApiMock.bffUpdateTripMemory.mockResolvedValueOnce(renamed);
    const { field, onRenamed } = renderDialog();

    expect(field).toHaveFocus();
    expect(field).toHaveValue("Da Nang recap");
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();

    fireEvent.change(field, { target: { value: "  Hoi An nights  " } });
    fireEvent.submit(field.closest("form") as HTMLFormElement);

    await waitFor(() => expect(onRenamed).toHaveBeenCalledWith(renamed));
    expect(memoriesApiMock.bffUpdateTripMemory).toHaveBeenCalledWith("trip_1", "memory_1", {
      title: "Hoi An nights",
    });
  });

  it("counts code points like Django and blocks titles over 120 characters without truncating", () => {
    const { field } = renderDialog();
    const tooLong = "🌊".repeat(121);

    fireEvent.change(field, { target: { value: "🌊".repeat(120) } });
    expect(screen.getByText("120/120")).toBeVisible();
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();

    fireEvent.change(field, { target: { value: tooLong } });
    expect(field).toHaveValue(tooLong);
    expect(screen.getByText("121/120")).toBeVisible();
    expect(screen.getByRole("alert")).toHaveTextContent("Use 120 characters or fewer.");
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    fireEvent.submit(field.closest("form") as HTMLFormElement);
    expect(memoriesApiMock.bffUpdateTripMemory).not.toHaveBeenCalled();
  });

  it("requires a non-empty title", () => {
    const { field } = renderDialog();
    fireEvent.change(field, { target: { value: "   " } });
    expect(screen.getByRole("alert")).toHaveTextContent("Enter a title.");
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  });

  it.each([
    [409, { error_code: "TRIP_TERMINAL", detail: "Cancelled trips cannot change memory videos." }, "Cancelled trips cannot change memory videos."],
    [403, { error_code: "MEMORY_FORBIDDEN", detail: "No." }, "You do not have permission to manage this memory video."],
  ])("keeps the draft and shows the %s error", async (status, data, message) => {
    memoriesApiMock.bffUpdateTripMemory.mockRejectedValueOnce(apiError(status, data));
    const { field, onRenamed, onClose } = renderDialog();

    fireEvent.change(field, { target: { value: "Hoi An nights" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(field).toHaveValue("Hoi An nights");
    expect(onRenamed).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
  });

  it("keeps the trip and the draft on a role 403 inside the trip preview provider", async () => {
    memoriesApiMock.bffUpdateTripMemory.mockRejectedValueOnce(
      apiError(403, { error_code: "MEMORY_FORBIDDEN", detail: "No." }),
    );
    render(
      <TripPreviewProvider>
        <RenameMemoryDialog tripId="trip_1" memory={memory()} onClose={vi.fn()} onRenamed={vi.fn()} />
      </TripPreviewProvider>,
    );
    const field = screen.getByRole("textbox", { name: "Title" });

    fireEvent.change(field, { target: { value: "Hoi An nights" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "You do not have permission to manage this memory video.",
    );
    expect(screen.queryByText("Trip access lost. Reload to try again.")).toBeNull();
    expect(screen.getByRole("textbox", { name: "Title" })).toHaveValue("Hoi An nights");
  });

  it("locks Save but keeps the draft when live state blocks renaming", () => {
    const { field } = renderDialog({ blockedReason: "Cancelled trips cannot change memory videos." });
    fireEvent.change(field, { target: { value: "Hoi An nights" } });
    expect(field).toHaveValue("Hoi An nights");
    expect(screen.getByRole("alert")).toHaveTextContent("Cancelled trips cannot change memory videos.");
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  });

  it("closes on Escape and Cancel, but not while saving", async () => {
    let resolve: (value: TripMemoryVideo) => void = () => {};
    memoriesApiMock.bffUpdateTripMemory.mockReturnValueOnce(
      new Promise<TripMemoryVideo>((done) => { resolve = done; }),
    );
    const { field, onClose } = renderDialog();

    fireEvent.change(field, { target: { value: "Hoi An nights" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    fireEvent.keyDown(field, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();

    resolve(memory({ title: "Hoi An nights" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled());
    fireEvent.keyDown(field, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
