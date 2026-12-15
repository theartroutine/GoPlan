import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  buildExpenseDetailResponse,
  buildExpenseParticipantContribution,
} from "@/features/trips/presentation/expenses-test-helpers";

vi.mock("@/features/trips/infrastructure/expenses-api", () => ({ setExpenseContribution: vi.fn() }));

import { setExpenseContribution } from "@/features/trips/infrastructure/expenses-api";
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

  it("sends the version it read and asks for a reload when another session saved first", async () => {
    const onChanged = vi.fn().mockResolvedValue(undefined);
    vi.mocked(setExpenseContribution).mockRejectedValueOnce({
      response: {
        status: 409,
        data: { detail: "This expense changed. Reload it and check the amounts.", error_code: "PARTICIPANT_CONFLICT" },
      },
    });
    const detail = buildExpenseDetailResponse({ updated_at: "2026-05-01T12:00:00.123456Z" });
    render(
      <ContributionEditor detail={detail} tripId="trip-1" canManageExpenses mutationLocked={false} onChanged={onChanged} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Edit contribution for Linh Tran" }));
    fireEvent.change(screen.getByLabelText("Amount Linh Tran contributed"), { target: { value: "200000" } });
    fireEvent.click(screen.getByRole("button", { name: "Save contribution for Linh Tran" }));

    expect(await screen.findByText(/Reload to see the latest amounts/)).toBeInTheDocument();
    expect(setExpenseContribution).toHaveBeenCalledWith("trip-1", detail.id, "user-member", {
      amount: "200000",
      expected_updated_at: "2026-05-01T12:00:00.123456Z",
    });
    expect(onChanged).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Save contribution for Linh Tran" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    await waitFor(() => expect(onChanged).toHaveBeenCalledWith(detail.id));
    await waitFor(() => expect(screen.queryByText(/Reload to see the latest amounts/)).not.toBeInTheDocument());
  });

  it("keeps the current amount on the edit button for screen readers", () => {
    renderEditor();

    expect(screen.getByRole("button", { name: "Edit contribution for Linh Tran" })).toHaveAccessibleDescription(
      /^Paid in 300[.,]000\s*₫$/,
    );
  });
});
