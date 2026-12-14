import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  buildExpenseDetailResponse,
  buildExpenseParticipantContribution,
} from "@/features/trips/presentation/expenses-test-helpers";

vi.mock("@/features/trips/infrastructure/expenses-api", () => ({ setExpenseContribution: vi.fn() }));

import { ContributionEditor } from "@/features/trips/presentation/contribution-editor";

function renderEditor(participants = buildExpenseDetailResponse().participants) {
  render(
    <ContributionEditor
      detail={buildExpenseDetailResponse({ participants })}
      tripId="trip-1"
      canManageExpenses
      mutationLocked={false}
      onChanged={vi.fn()}
    />,
  );
}

describe("ContributionEditor", () => {
  it("tells people who share a name apart by their tag", () => {
    renderEditor([
      buildExpenseParticipantContribution({ user_id: "an-1", display_name: "An", identify_tag: "@an.hn" }),
      buildExpenseParticipantContribution({ user_id: "an-2", display_name: "An", identify_tag: "@an.sg" }),
      buildExpenseParticipantContribution({ user_id: "linh", display_name: "Linh", identify_tag: "@linh" }),
    ]);

    expect(screen.getByRole("button", { name: "Edit contribution for An @an.sg" })).toBeInTheDocument();
    // A unique name stays plain.
    fireEvent.click(screen.getByRole("button", { name: "Edit contribution for Linh" }));
    expect(screen.getByLabelText("Amount Linh contributed")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Edit contribution for An @an.hn" }));
    expect(screen.getByLabelText("Amount An @an.hn contributed")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save contribution for An @an.hn" })).toBeInTheDocument();
  });

  it("keeps the current amount on the edit button for screen readers", () => {
    renderEditor();

    expect(screen.getByRole("button", { name: "Edit contribution for Linh Tran" })).toHaveAccessibleDescription(
      /^Paid in 300[.,]000\s*₫$/,
    );
  });
});
