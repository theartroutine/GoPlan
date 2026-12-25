import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { TripListResponse } from "@/features/trips/domain/types";

const tripsApiMock = vi.hoisted(() => ({
  bffListTrips: vi.fn(),
  push: vi.fn(),
  query: "",
  notifications: [],
}));

vi.mock("@/features/auth/application/auth-context", () => ({ useAuth: () => ({ user: { id: "viewer" } }) }));
vi.mock("@/features/notifications/application/notifications-context", () => ({ useNotifications: () => tripsApiMock }));
vi.mock("./dashboard-next-action", () => ({ DashboardNextAction: () => null }));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(tripsApiMock.query),
  useRouter: () => ({ push: tripsApiMock.push }),
}));

vi.mock("@/features/trips/infrastructure/trips-api", () => tripsApiMock);

import { DashboardNavbar } from "@/features/shell/presentation/dashboard-navbar";
import { DashboardContent } from "@/features/trips/presentation/dashboard-content";

function makeTripListResponse(): TripListResponse {
  return {
    next: null,
    previous: null,
    results: [
      {
        id: "trip-1",
        name: "Beach Escape",
        destination: "Da Nang",
        cover_image_url: "",
        start_date: "2026-06-01",
        end_date: "2026-06-05",
        status: "PLANNING",
        currency_code: "VND",
        budget_estimate: "5000000.00",
        member_count: 4,
        my_role: "CAPTAIN",
      },
    ],
  };
}

function makeAxiosError(status: number, data?: Record<string, unknown>) {
  return Object.assign(new Error(`Request failed with status ${status}`), {
    isAxiosError: true,
    response: {
      status,
      data,
      headers: {},
    },
  });
}

describe("DashboardContent", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    tripsApiMock.query = "";
  });

  it("does not automatically repeat a throttled read or announce zero trips on failure", async () => {
    tripsApiMock.bffListTrips.mockRejectedValue(makeAxiosError(429));
    render(<DashboardContent />);
    expect(screen.getAllByRole("status")).toHaveLength(1);
    await screen.findByRole("alert");
    expect(screen.queryByText("0 trips loaded")).toBeNull();
    expect(tripsApiMock.bffListTrips).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByRole("alert");
    expect(tripsApiMock.bffListTrips).toHaveBeenCalledTimes(2);
  });

  it("retries transient soft-auth failures and renders trips after recovery", async () => {
    tripsApiMock.bffListTrips
      .mockRejectedValueOnce(
        makeAxiosError(401, { code: "refresh_auth_soft_failed" }),
      )
      .mockResolvedValueOnce(makeTripListResponse());

    render(<DashboardContent />);

    await waitFor(() => {
      expect(tripsApiMock.bffListTrips).toHaveBeenCalledTimes(1);
    });

    await waitFor(() => {
      expect(tripsApiMock.bffListTrips).toHaveBeenCalledTimes(2);
    }, { timeout: 1000 });

    expect(await screen.findByText("Beach Escape")).not.toBeNull();
    expect(screen.queryByText("Failed to load trips.")).toBeNull();
  });

  it("names an ongoing trip once and includes the details needed to reopen it", async () => {
    const response = makeTripListResponse();
    response.results[0].status = "ONGOING";
    response.results[0].name = "Thả đèn hoa đăng";
    tripsApiMock.bffListTrips.mockResolvedValueOnce(response);

    render(<DashboardContent />);

    const row = await screen.findByRole("link", { name: /Thả đèn hoa đăng/ });
    expect(row).toHaveAttribute("href", "/trips/trip-1");
    expect(row).toHaveAccessibleName(/Ongoing Thả đèn hoa đăng Da Nang Jun 1, 2026.*4 members/);
    expect(row).not.toHaveAccessibleName(/cover/);
  });

  it("formats non-VND trip budgets with the selected currency locale", async () => {
    tripsApiMock.bffListTrips.mockResolvedValueOnce({
      next: null,
      previous: null,
      results: [
        {
          id: "trip-2",
          name: "US Road Trip",
          destination: "California",
          cover_image_url: "",
          start_date: "2026-06-01",
          end_date: "2026-06-05",
          status: "PLANNING",
          currency_code: "USD",
          budget_estimate: "5000.00",
          member_count: 4,
          my_role: "CAPTAIN",
        },
      ],
    } satisfies TripListResponse);

    render(<DashboardContent />);

    expect(await screen.findByText("~1,250 USD/person")).not.toBeNull();
  });

  it("shows Try again after retries are exhausted and reloads trips on demand", async () => {
    tripsApiMock.bffListTrips
      .mockRejectedValueOnce(makeAxiosError(503))
      .mockRejectedValueOnce(makeAxiosError(503))
      .mockRejectedValueOnce(makeAxiosError(503))
      .mockResolvedValueOnce(makeTripListResponse());

    render(<DashboardContent />);

    await waitFor(() => {
      expect(tripsApiMock.bffListTrips).toHaveBeenCalledTimes(1);
    });

    await waitFor(() => {
      expect(tripsApiMock.bffListTrips).toHaveBeenCalledTimes(3);
    }, { timeout: 1200 });

    expect(await screen.findByText("Failed to load trips.")).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    await waitFor(() => {
      expect(tripsApiMock.bffListTrips).toHaveBeenCalledTimes(4);
    });

    expect(await screen.findByText("Beach Escape")).not.toBeNull();
  });

  it("submits a trimmed search with status and restores URL filters on navigation", async () => {
    tripsApiMock.query = "status=PLANNING";
    tripsApiMock.bffListTrips.mockResolvedValue({ results: [], next: null, previous: null });
    const dashboard = <><DashboardNavbar /><DashboardContent /></>;
    const view = render(dashboard);
    const input = screen.getByRole("searchbox");
    fireEvent.change(input, { target: { value: "  Porto & Sintra " } });
    fireEvent.click(screen.getByRole("button", { name: "Search trips" }));
    expect(tripsApiMock.push).toHaveBeenCalledWith("/?status=PLANNING&q=Porto+%26+Sintra");

    tripsApiMock.query = "status=PLANNING&q=Porto+%26+Sintra";
    view.rerender(<><DashboardNavbar /><DashboardContent /></>);
    expect(screen.getByRole("link", { name: "Completed" })).toHaveAttribute(
      "href", "/?status=COMPLETED&q=Porto+%26+Sintra",
    );
    expect(screen.getByRole("link", { name: "All" })).toHaveAttribute("href", "/?q=Porto+%26+Sintra");
    expect(screen.getByRole("link", { name: "Reset filters" })).toHaveAttribute("href", "/");
    expect(await screen.findByText("No trips match your filters.")).toBeInTheDocument();
    expect(screen.queryByText("No trips yet.")).toBeNull();

    tripsApiMock.query = "";
    view.rerender(dashboard);
    expect(screen.getByRole("searchbox")).toHaveValue("");
    expect(await screen.findByText("No trips yet.")).toBeInTheDocument();
  });

  it("keeps Reset filters focused when a search finishes without matches", async () => {
    tripsApiMock.query = "q=Kyoto";
    tripsApiMock.bffListTrips.mockResolvedValueOnce({ results: [], next: null, previous: null });
    render(<DashboardContent />);
    const reset = screen.getByRole("link", { name: "Reset filters" });
    reset.focus();
    await screen.findByText("No trips match your filters.");
    expect(reset).toHaveFocus();
  });

  it("keeps rows on page failure and retries the same filtered cursor without duplicates", async () => {
    tripsApiMock.query = "status=PLANNING&q=Beach";
    const first = makeTripListResponse();
    tripsApiMock.bffListTrips
      .mockResolvedValueOnce({ ...first, next: "page+2" })
      .mockRejectedValueOnce(makeAxiosError(400))
      .mockResolvedValueOnce({
        ...first,
        results: [...first.results, { ...first.results[0], id: "trip-2", name: "Beach Walk" }],
      });
    render(<DashboardContent />);
    fireEvent.click(await screen.findByRole("button", { name: "Load more trips" }));
    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(screen.getByText("Beach Escape")).toBeInTheDocument();
    // The failed page's focus effect runs after its alert appears. Let it finish before retrying.
    await act(async () => {});
    fireEvent.click(retry);
    expect(await screen.findByText("Beach Walk")).toBeInTheDocument();
    // Focus also moves in an effect, after the new row appears.
    await waitFor(() => expect(screen.getByRole("link", { name: /Beach Walk/ })).toHaveFocus());
    expect(screen.getAllByText("Beach Escape")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Load more trips" })).toBeNull();
    expect(tripsApiMock.bffListTrips).toHaveBeenCalledTimes(3);
    for (const [params] of tripsApiMock.bffListTrips.mock.calls.slice(1)) {
      expect(params).toEqual({ cursor: "page+2", status: "PLANNING", q: "Beach" });
    }
  });

  it("ignores an old page after switching filters and starts again without a cursor", async () => {
    let finish!: (page: TripListResponse) => void;
    const pending = new Promise<TripListResponse>((resolve) => { finish = resolve; });
    tripsApiMock.bffListTrips
      .mockResolvedValueOnce({ ...makeTripListResponse(), next: "more" })
      .mockReturnValueOnce(pending)
      .mockResolvedValueOnce({ results: [], next: null, previous: null });
    const view = render(<DashboardContent />);
    fireEvent.click(await screen.findByRole("button", { name: "Load more trips" }));
    tripsApiMock.query = "status=COMPLETED";
    view.rerender(<DashboardContent />);
    expect(tripsApiMock.bffListTrips.mock.calls[1][1].aborted).toBe(true);
    expect(screen.queryByText("Beach Escape")).toBeNull();
    expect(await screen.findByText("No trips match your filters.")).toBeInTheDocument();
    await act(async () => finish(makeTripListResponse()));
    expect(screen.queryByText("Beach Escape")).toBeNull();
    expect(tripsApiMock.bffListTrips.mock.lastCall?.[0]).toEqual({ status: "COMPLETED" });
  });
});
