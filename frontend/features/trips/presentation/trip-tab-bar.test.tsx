import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const navigationMock = vi.hoisted(() => ({
  pathname: "/trips/trip-1/photos",
  push: vi.fn(),
  role: "CAPTAIN",
  status: "PLANNING",
  leave: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("@/features/trips/infrastructure/trips-api", () => ({ bffLeaveTrip: navigationMock.leave }));

vi.mock("next/navigation", () => ({
  usePathname: () => navigationMock.pathname,
  useRouter: () => ({ push: navigationMock.push }),
}));

vi.mock("@/features/trips/presentation/trip-context", () => ({
  useTripContext: () => ({
    tripId: "trip-1",
    refresh: navigationMock.refresh,
    data: {
      trip: { status: navigationMock.status },
      my_membership: { role: navigationMock.role },
    },
  }),
}));

import { TripTabBar } from "@/features/trips/presentation/trip-tab-bar";

describe("TripTabBar", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    navigationMock.role = "CAPTAIN";
    navigationMock.status = "PLANNING";
    navigationMock.pathname = "/trips/trip-1/photos";
  });

  it("includes a Photos tab inside trips", () => {
    render(<TripTabBar />);

    expect(screen.getByRole("navigation", { name: "Trip" })).toBeVisible();
    expect(screen.getByRole("link", { current: "page" })).toHaveTextContent("Photos");
    expect(screen.queryByRole("button", { name: "Leave Trip" })).toBeNull();
    expect(screen.getByRole("link", { name: "Photos" })).toHaveAttribute(
      "href",
      "/trips/trip-1/photos",
    );
  });

  it("includes a Memories tab between Photos and Chat", () => {
    render(<TripTabBar />);

    const links = screen.getAllByRole("link").map((link) => ({
      href: link.getAttribute("href"),
      name: link.textContent,
    }));

    expect(links).toEqual(
      expect.arrayContaining([
        { href: "/trips/trip-1/memories", name: "Memories" },
      ]),
    );
    expect(links.findIndex((link) => link.name === "Photos")).toBeLessThan(
      links.findIndex((link) => link.name === "Memories"),
    );
    expect(links.findIndex((link) => link.name === "Memories")).toBeLessThan(
      links.findIndex((link) => link.name === "Chat"),
    );
  });

  it("focuses Cancel and returns to Leave Trip without leaving on Escape", async () => {
    navigationMock.role = "MEMBER";
    render(<TripTabBar />);
    const trigger = screen.getByRole("button", { name: "Leave Trip" });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = screen.getByRole("alertdialog", { name: "Leave this trip?" });
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(navigationMock.leave).not.toHaveBeenCalled();
  });

  it("keeps the confirmation focused after a failed leave and allows a retry", async () => {
    navigationMock.role = "MEMBER";
    navigationMock.leave.mockRejectedValueOnce(new Error()).mockResolvedValueOnce(undefined);
    render(<TripTabBar />);
    fireEvent.click(screen.getByRole("button", { name: "Leave Trip" }));
    const confirm = screen.getByRole("button", { name: "Yes, leave" });
    confirm.focus();
    fireEvent.click(confirm);
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not leave trip.");
    expect(confirm).toHaveFocus();
    expect(navigationMock.push).not.toHaveBeenCalled();
    fireEvent.click(confirm);
    await waitFor(() => expect(navigationMock.push).toHaveBeenCalledWith("/"));
  });

  it("directs a newly promoted captain to Members on a stale leave attempt", async () => {
    navigationMock.role = "MEMBER";
    navigationMock.leave.mockRejectedValueOnce({
      response: { status: 400, data: { error_code: "CAPTAIN_CANNOT_LEAVE" } },
    });
    render(<TripTabBar />);
    fireEvent.click(screen.getByRole("button", { name: "Leave Trip" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, leave" }));
    await waitFor(() => expect(navigationMock.refresh).toHaveBeenCalledOnce());
    expect(navigationMock.push).toHaveBeenCalledWith("/trips/trip-1/members");
  });

  it.each(["COMPLETED", "CANCELLED"])("hides Leave for %s trips", (status) => {
    navigationMock.role = "MEMBER";
    navigationMock.status = status;
    render(<TripTabBar />);
    expect(screen.queryByRole("button", { name: "Leave Trip" })).toBeNull();
  });
});
