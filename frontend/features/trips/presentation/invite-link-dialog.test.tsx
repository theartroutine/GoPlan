import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { changeInviteLink, getInviteLink } from "@/features/trips/infrastructure/invite-link-api";
import { InviteLinkDialog } from "@/features/trips/presentation/invite-link-dialog";

vi.mock("@/features/trips/infrastructure/invite-link-api", () => ({
  getInviteLink: vi.fn(), changeInviteLink: vi.fn(),
}));

const active = {
  status: "active",
  credential: "test-only",
  version: "version-one",
  expires_at: new Date(Date.now() + 60_000).toISOString(),
} as const;

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
  Reflect.deleteProperty(navigator, "clipboard");
});

it("copies the same-origin fragment and reloads status after an uncertain revocation", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  vi.mocked(getInviteLink).mockResolvedValueOnce(active).mockResolvedValueOnce({
    status: "revoked", version: active.version, expires_at: active.expires_at,
  });
  vi.mocked(changeInviteLink).mockRejectedValueOnce(new Error("Offline"));
  render(<InviteLinkDialog tripId="trip" onClose={vi.fn()} />);
  fireEvent.click(await screen.findByText("Copy link"));
  expect(await screen.findByText("Link copied.")).toBeVisible();
  expect(writeText).toHaveBeenCalledWith(window.location.origin + "/join#test-only");
  fireEvent.click(screen.getByText("Revoke link"));
  expect(changeInviteLink).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Confirm revocation"));
  await screen.findByRole("alert");
  expect(changeInviteLink).toHaveBeenCalledWith("trip", "revoke", active.version);
  expect(screen.queryByLabelText("Invitation link")).toBeNull();
  fireEvent.click(screen.getByText("Retry"));
  expect(await screen.findByText("Create link")).toBeVisible();
  expect(changeInviteLink).toHaveBeenCalledOnce();
});

it("removes both copy and QR when an open invitation expires", async () => {
  vi.useFakeTimers();
  vi.mocked(getInviteLink).mockResolvedValueOnce({ ...active, expires_at: new Date(Date.now() + 1000).toISOString() });
  await act(async () => { render(<InviteLinkDialog tripId="trip" onClose={vi.fn()} />); });
  expect(screen.getByText("Copy link")).toBeVisible();
  act(() => { vi.advanceTimersByTime(1000); });
  expect(screen.getByText("Create link")).toBeVisible();
  expect(screen.queryByRole("img")).toBeNull();
  expect(screen.queryByLabelText("Invitation link")).toBeNull();
});

it("shows live and expired link times in the trip's zone", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-10T12:00:00Z"));
  vi.mocked(getInviteLink)
    .mockResolvedValueOnce({ ...active, expires_at: "2026-12-10T16:30:00Z" })
    .mockResolvedValueOnce({ status: "expired", version: active.version, expires_at: "2026-12-10T16:30:00Z" });
  const view = render(<InviteLinkDialog tripId="trip" timeZone="Asia/Tokyo" onClose={vi.fn()} />);
  expect(await screen.findByText("Expires 12/11/2026, 1:30:00 AM")).toBeVisible();
  view.unmount();
  render(<InviteLinkDialog tripId="trip" timeZone="Asia/Tokyo" onClose={vi.fn()} />);
  expect(await screen.findByText("The previous link expired on 12/11/2026, 1:30:00 AM.")).toBeVisible();
});
