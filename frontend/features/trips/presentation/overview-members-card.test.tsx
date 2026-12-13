import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { OverviewMembersCard } from "./overview-members-card";
import type { TripMemberItem } from "@/features/trips/domain/types";

function buildMember(
  id: string,
  displayName: string,
  role: TripMemberItem["role"] = "MEMBER",
): TripMemberItem {
  return {
    membership_id: `m-${id}`,
    role,
    joined_at: "2026-05-01T00:00:00Z",
    user: {
      id: `u-${id}`,
      display_name: displayName,
      identify_tag: id,
      avatar_url: null,
    },
  };
}

describe("OverviewMembersCard", () => {
  it("labels the captain and keeps the invitation link available to managers", () => {
    render(
      <OverviewMembersCard
        canEdit
        tripId="trip-1"
        members={[buildMember("1", "Alice", "CAPTAIN")]}
      />,
    );
    expect(screen.getByText("1 member")).toBeInTheDocument();
    expect(screen.getByText("Alice")).toBeInTheDocument();
    expect(screen.getByText("Captain")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Invite/i })).toHaveAttribute(
      "href",
      "/trips/trip-1/members",
    );
  });

  it("shows the full small roster without a redundant link or invite for members", () => {
    render(
      <OverviewMembersCard
        canEdit={false}
        tripId="trip-1"
        members={[buildMember("0", "Minh"), buildMember("1", "Nguyễn Mai", "CAPTAIN")]}
      />,
    );
    expect(screen.getAllByRole("listitem")[0]).toHaveTextContent("Nguyễn Mai");
    expect(screen.queryByRole("link", { name: "Invite" })).toBeNull();
    expect(screen.queryByRole("link", { name: "View all members" })).toBeNull();
    expect(screen.getByText("Minh")).toBeVisible();
  });

  it("shows all five names instead of leaving a single avatar beside the link", () => {
    const members = [
      buildMember("0", "Alice", "CAPTAIN"),
      buildMember("1", "Bob"),
      buildMember("2", "Carol"),
      buildMember("3", "Dave"),
      buildMember("4", "Eve"),
    ];
    const { container } = render(
      <OverviewMembersCard canEdit tripId="trip-1" members={members} />,
    );
    expect(screen.getByText("5 members")).toBeInTheDocument();
    expect(container.querySelectorAll("[data-member-row]").length).toBe(5);
    expect(screen.getByText("Alice")).toBeInTheDocument();
    expect(screen.getByText("Bob")).toBeInTheDocument();
    expect(screen.getByText("Carol")).toBeInTheDocument();
    expect(screen.getByText("Dave")).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")[4]).toHaveTextContent("Eve");
    expect(container.querySelector('[data-role="cluster"]')).toBeNull();
    expect(screen.queryByText(/\+\d+ more/)).toBeNull();
  });

  it("includes extra avatars in the roster link without changing its accessible name", () => {
    const members = [
      buildMember("0", "Alice", "CAPTAIN"),
      ...["Bob", "Carol", "Dave", "Eve", "Minh"].map((name) => buildMember(name, name)),
    ];
    render(<OverviewMembersCard canEdit={false} tripId="trip-1" members={members} />);
    const link = screen.getByRole("link", { name: "View all members" });
    expect(link.querySelectorAll('[data-role="cluster"]')).toHaveLength(2);
    expect(link).toHaveAccessibleDescription("Eve, Minh");
  });

  it("truncates the list and shows +N more link when count exceeds threshold", () => {
    const members = [
      buildMember("0", "User0", "CAPTAIN"),
      ...Array.from({ length: 11 }, (_, i) =>
        buildMember(`${i + 1}`, `User${i + 1}`),
      ),
    ];
    const { container } = render(
      <OverviewMembersCard canEdit tripId="trip-1" members={members} />,
    );
    expect(screen.getByText("12 members")).toBeInTheDocument();
    expect(screen.getByText("User1")).toBeInTheDocument();
    expect(screen.getByText("User2")).toBeInTheDocument();
    expect(screen.getByText("User3")).toBeInTheDocument();
    expect(container.querySelectorAll("[data-member-row]").length).toBe(9);
    const more = screen.getByRole("link", { name: /\+3 more/ });
    expect(more.querySelectorAll('[data-role="cluster"]')).toHaveLength(5);
    expect(more).toHaveAccessibleDescription("User4, User5, User6, User7, User8");
    expect(more).toHaveAttribute("href", "/trips/trip-1/members");
  });
});
