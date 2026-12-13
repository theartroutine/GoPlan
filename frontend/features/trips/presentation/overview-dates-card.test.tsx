import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { OverviewDatesCard } from "./overview-dates-card";

describe("OverviewDatesCard", () => {
  it("shows both years across New Year and avoids repeating a single date", () => {
    const props = { start: "2026-12-31", status: "PLANNING", today: "2026-12-01" } as const;
    const { rerender } = render(<OverviewDatesCard {...props} end="2027-01-02" />);
    expect(screen.getByText("Dec 31, 2026 – Jan 2, 2027")).toBeVisible();
    expect(screen.queryByText("3 days")).toBeNull();
    rerender(<OverviewDatesCard {...props} end={props.start} />);
    expect(screen.getByText("Dec 31, 2026")).toBeVisible();
    expect(screen.queryByText("1 day")).toBeNull();
  });

  it("renders the dates without a redundant day count", () => {
    render(
      <OverviewDatesCard
        start="2026-05-30"
        end="2026-06-02"
        status="PLANNING"
        today="2026-05-18"
      />,
    );
    expect(screen.getByText(/May 30/)).toBeInTheDocument();
    expect(screen.getByText(/Jun 2, 2026/)).toBeInTheDocument();
    expect(screen.queryByText("4 days")).toBeNull();
  });

  it("shows 'Scheduled start in 12 days' for future trips", () => {
    render(
      <OverviewDatesCard
        start="2026-05-30"
        end="2026-06-02"
        status="PLANNING"
        today="2026-05-18"
      />,
    );
    expect(screen.getByText("Scheduled start in 12 days")).toBeInTheDocument();
  });

  it("shows 'Trip in progress' when ongoing", () => {
    render(
      <OverviewDatesCard
        start="2026-05-15"
        end="2026-05-22"
        status="ONGOING"
        today="2026-05-18"
      />,
    );
    expect(screen.getByText("Trip in progress")).toBeInTheDocument();
  });

  it("does not infer the completion date from the schedule", () => {
    render(
      <OverviewDatesCard
        start="2026-05-01"
        end="2026-05-10"
        status="COMPLETED"
        today="2026-05-18"
      />,
    );
    expect(screen.getByText("Trip completed")).toBeInTheDocument();
  });

  it("shows 'Trip cancelled' when status is CANCELLED", () => {
    render(
      <OverviewDatesCard
        start="2026-05-30"
        end="2026-06-02"
        status="CANCELLED"
        today="2026-05-18"
      />,
    );
    expect(screen.getByText("Trip cancelled")).toBeInTheDocument();
  });
});
