import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

import { TripGlobalHeader } from "./trip-global-header";
import { OverviewActionStrip } from "@/features/trips/presentation/overview-action-strip";

const listTrips = vi.fn();
const logout = vi.fn();
const replace = vi.fn();
const start = vi.hoisted(() => vi.fn());
const closeOut = vi.hoisted(() => vi.fn());

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));
vi.mock("@/features/auth/application/auth-context", () => ({ useAuth: () => ({ logout }) }));
vi.mock("@/features/notifications/application/notifications-context", () => ({
  useNotifications: () => ({ unreadCount: 0, fetchNotifications: vi.fn() }),
}));
vi.mock("@/features/trips/infrastructure/trips-api", () => ({
  bffListTrips: (...args: unknown[]) => listTrips(...args),
  bffStartTrip: start,
  bffCancelTrip: vi.fn(),
  bffGetTripCloseOut: closeOut,
  bffCompleteTrip: vi.fn(),
}));

const header = <TripGlobalHeader tripId="one" name="Hội An" status="ONGOING" />;
const refresh = vi.fn(async () => {});

function withManagement(status: "PLANNING" | "ONGOING" = "PLANNING") {
  return <TripGlobalHeader tripId="one" name="Hội An" status={status}
    management={<OverviewActionStrip tripId="one" role="CAPTAIN" status={status} refresh={refresh} />}
  />;
}

beforeEach(() => {
  vi.clearAllMocks();
});

it.each([
  ["2026-12-18", "2026-12-20", "Dec 18–20, 2026"],
  ["2026-12-18", "2026-12-18", "Dec 18, 2026"],
  ["2026-11-30", "2026-12-01", "Nov 30 – Dec 1, 2026"],
  ["2026-12-30", "2027-01-01", "Dec 30, 2026 – Jan 1, 2027"],
])("shows the calendar range for %s to %s without a duration", (startDate, endDate, label) => {
  render(<TripGlobalHeader tripId="one" name="Hội An" status="ONGOING" startDate={startDate} endDate={endDate} />);
  expect(screen.getByText(label)).toBeInTheDocument();
  expect(screen.queryByText(/\d days?/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Manage trip" })).toBeNull();
});

it("supports hover transit, click to pin or close, Escape and outside dismissal", async () => {
  render(withManagement());
  const trigger = screen.getByRole("button", { name: "Manage trip" });
  expect(trigger).toHaveAttribute("aria-expanded", "false");
  fireEvent.mouseEnter(trigger);
  const edit = screen.getByRole("link", { name: "Edit trip" });
  expect(document.getElementById(trigger.getAttribute("aria-controls") ?? "")).toContainElement(edit);
  fireEvent.mouseLeave(trigger);
  fireEvent.mouseEnter(edit);
  fireEvent.mouseLeave(edit);
  await waitFor(() => expect(edit).not.toBeInTheDocument());
  fireEvent.mouseEnter(trigger);
  fireEvent.click(trigger);
  fireEvent.mouseLeave(trigger);
  expect(trigger).toHaveAttribute("aria-expanded", "true");
  fireEvent.click(trigger);
  expect(trigger).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(trigger);
  const link = screen.getByRole("link", { name: "Edit trip" });
  act(() => link.focus());
  fireEvent.keyDown(link, { key: "Escape" });
  expect(trigger).toHaveFocus();
  expect(trigger).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(trigger);
  fireEvent.pointerDown(document.body);
  expect(trigger).toHaveAttribute("aria-expanded", "false");
});

it("keeps confirmation focused and prevents menu dismissal or repeat submission while starting", async () => {
  const request = Promise.withResolvers<void>();
  start.mockReturnValueOnce(request.promise);
  render(withManagement());
  const trigger = screen.getByRole("button", { name: "Manage trip" });
  fireEvent.mouseEnter(trigger);
  const action = screen.getByRole("button", { name: "Start trip" });
  fireEvent.click(action);
  fireEvent.mouseLeave(action);
  expect(start).not.toHaveBeenCalled();
  fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });
  await waitFor(() => expect(action).toHaveFocus());
  expect(trigger).toHaveAttribute("aria-expanded", "true");
  fireEvent.click(action);
  fireEvent.click(screen.getByRole("button", { name: "Yes, start" }));
  fireEvent.pointerDown(document.body);
  fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });
  const pending = screen.getByRole("button", { name: "Starting…" });
  fireEvent.click(pending);
  expect(start).toHaveBeenCalledOnce();
  expect(refresh).not.toHaveBeenCalled();
  await act(async () => request.resolve());
  expect(refresh).toHaveBeenCalledOnce();
});

it("aborts a pending completion review when the management slot is removed", () => {
  closeOut.mockReturnValueOnce(new Promise(() => {}));
  const { rerender } = render(withManagement("ONGOING"));
  fireEvent.click(screen.getByRole("button", { name: "Manage trip" }));
  fireEvent.click(screen.getByRole("button", { name: "Complete trip" }));
  expect(screen.getByRole("alertdialog")).toBeVisible();
  rerender(header);
  expect(closeOut.mock.lastCall?.[1].aborted).toBe(true);
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

it("only reads trips on demand, marks the current one and releases private results on dismissal", async () => {
  listTrips.mockResolvedValueOnce({
    results: [{ id: "one", name: "Hội An", status: "ONGOING" }],
    next: "more",
  }).mockResolvedValueOnce({
    results: [{ id: "two", name: "Đà Lạt", status: "PLANNING" }],
    next: null,
  });
  render(header);
  const trigger = screen.getByRole("button", { name: /Switch trip, Hội An Ongoing/ });
  expect(listTrips).not.toHaveBeenCalled();
  fireEvent.click(trigger);
  expect(await screen.findByRole("link", { name: /Hội An/ })).toHaveAttribute("aria-current", "true");
  fireEvent.click(screen.getByRole("button", { name: "Load more trips" }));
  expect(await screen.findByRole("link", { name: /Đà Lạt/ })).toHaveAttribute("href", "/trips/two/overview");
  expect(listTrips).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: "more" }), expect.any(AbortSignal));
  fireEvent.keyDown(document, { key: "Escape" });
  await waitFor(() => expect(trigger).toHaveFocus());
  expect(screen.queryByText("Đà Lạt")).not.toBeInTheDocument();
  expect(listTrips.mock.lastCall?.[1].aborted).toBe(true);
});

it("drops previously loaded links when pagination loses access", async () => {
  listTrips.mockResolvedValueOnce({
    results: [{ id: "two", name: "Đà Lạt", status: "PLANNING" }],
    next: "more",
  }).mockRejectedValueOnce({ response: { status: 403 } });
  render(header);
  fireEvent.click(screen.getByRole("button", { name: /Switch trip/ }));
  expect(await screen.findByRole("link", { name: /Đà Lạt/ })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Load more trips" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Trips unavailable");
  expect(screen.queryByText("Đà Lạt")).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "View all trips" })).toHaveAttribute("href", "/");
});

it("keeps personal destinations outside the trip and finishes logout before redirecting", async () => {
  const session = Promise.withResolvers<void>();
  logout.mockReturnValueOnce(session.promise);
  render(header);
  expect(screen.getByRole("link", { name: "Friends" })).toHaveAttribute("href", "/friends");
  expect(screen.getByRole("link", { name: "My payments" })).toHaveAttribute("href", "/payments");
  fireEvent.click(screen.getByRole("button", { name: "Account" }));
  expect(screen.getByRole("link", { name: "Profile" })).toHaveAttribute("href", "/profile");
  expect(screen.getByRole("link", { name: "Settings" })).toHaveAttribute("href", "/settings");
  fireEvent.click(screen.getByRole("button", { name: "Log out" }));
  expect(screen.getByRole("button", { name: "Logging out..." })).toBeDisabled();
  expect(replace).not.toHaveBeenCalled();
  session.resolve();
  await waitFor(() => expect(replace).toHaveBeenCalledWith("/login"));
});
