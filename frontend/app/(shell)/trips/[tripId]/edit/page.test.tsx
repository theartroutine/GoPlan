import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import EditTripPage from "./page";

const replace = vi.fn();
const data = {
  trip: { id: "trip-1", status: "PLANNING" },
  my_membership: { role: "CAPTAIN" },
};

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));
vi.mock("@/features/trips/presentation/trip-context", () => ({
  useTripContext: () => ({ data }),
}));
vi.mock("@/features/trips/presentation/edit-trip-form", () => ({
  EditTripForm: () => <form aria-label="Edit trip" />,
}));

describe("EditTripPage", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    ["CAPTAIN", "PLANNING", true],
    ["CAPTAIN", "ONGOING", true],
    ["CAPTAIN", "COMPLETED", false],
    ["CAPTAIN", "CANCELLED", false],
    ["MEMBER", "PLANNING", false],
    ["MEMBER", "ONGOING", false],
  ] as const)("guards direct access for %s on %s trips", (role, status, allowed) => {
    data.my_membership.role = role;
    data.trip.status = status;
    render(<EditTripPage />);
    if (allowed) {
      expect(screen.getByRole("form")).toBeInTheDocument();
      expect(replace).not.toHaveBeenCalled();
    } else {
      expect(screen.queryByRole("form")).toBeNull();
      expect(replace).toHaveBeenCalledWith("/trips/trip-1/overview");
    }
  });
});
