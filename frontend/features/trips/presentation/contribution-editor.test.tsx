import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import * as money from "@/features/trips/domain/expenses-money";
import type { ContributionResponse } from "@/features/trips/domain/expenses-types";
import {
  buildExpenseDetailResponse,
  buildExpenseParticipantContribution,
  buildExpensePerson,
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
  beforeEach(() => {
    vi.mocked(setExpenseContribution).mockClear();
  });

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

  it("keeps typing local and resets the amount on switch or cancel", () => {
    const format = vi.spyOn(money, "formatExpenseMoney");
    onTestFinished(() => format.mockRestore());
    renderEditor();
    const editLinh = () => fireEvent.click(screen.getByRole("button", { name: "Edit contribution for Linh Tran" }));
    editLinh();
    const input = screen.getByLabelText("Amount Linh Tran contributed");
    input.focus();
    format.mockClear();
    for (const value of ["1", "12", "123"]) {
      fireEvent.change(input, { target: { value } });
      expect(input).toHaveFocus();
      expect(input).toHaveValue(value);
    }
    expect(format).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Edit contribution for Minh Nguyen" }));
    expect(screen.getByLabelText("Amount Minh Nguyen contributed")).toHaveValue("300000.00");
    editLinh();
    const reopened = screen.getByLabelText("Amount Linh Tran contributed");
    expect(reopened).toHaveValue("300000.00");
    fireEvent.change(reopened, { target: { value: "456" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    editLinh();
    expect(screen.getByLabelText("Amount Linh Tran contributed")).toHaveValue("300000.00");
  });

  it("restores a returning participant's draft but blocks saving over a changed amount", () => {
    const [minh, linh] = buildExpenseDetailResponse().participants;
    const unpaid = { ...linh, contributed_amount: "0.00" };
    const detail = buildExpenseDetailResponse({ participants: [minh, unpaid] });
    const props = { tripId: "trip-1", canManageExpenses: true, mutationLocked: false, onChanged: vi.fn() };
    const view = (participants: typeof detail.participants, revision: number) => (
      <ContributionEditor
        {...props}
        detail={{ ...detail, participants, updated_at: `2026-05-02T12:00:0${revision}Z` }}
      />
    );
    const { rerender } = render(view([minh, unpaid], 1));
    fireEvent.click(screen.getByRole("button", { name: "Edit contribution for Linh Tran" }));
    const field = () => screen.getByLabelText("Amount Linh Tran contributed");
    const save = () => screen.getByRole("button", { name: "Save contribution for Linh Tran" });
    fireEvent.change(field(), { target: { value: "17300" } });
    rerender(view([unpaid, minh], 2));
    expect(field()).toHaveValue("17300");
    rerender(view([minh], 3));
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    rerender(view([minh, { ...unpaid }], 4));
    expect(field()).toHaveValue("17300");
    expect(save()).toBeEnabled();

    rerender(view([minh], 5));
    rerender(view([minh, linh], 6));
    expect(field()).toHaveValue("17300");
    expect(screen.getByRole("alert")).toHaveTextContent("This contribution changed");
    expect(save()).toBeDisabled();
    expect(setExpenseContribution).not.toHaveBeenCalled();
  });

  it("discards the draft when changing expenses even for the same participant", () => {
    const detail = buildExpenseDetailResponse();
    const props = { tripId: "trip-1", canManageExpenses: true, mutationLocked: false, onChanged: vi.fn() };
    const { rerender } = render(<ContributionEditor {...props} detail={detail} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit contribution for Linh Tran" }));
    fireEvent.change(screen.getByLabelText("Amount Linh Tran contributed"), { target: { value: "123" } });
    rerender(<ContributionEditor {...props} detail={{ ...detail, id: "expense-other" }} />);
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    rerender(<ContributionEditor {...props} detail={detail} />);
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("keeps a new edit open when an earlier save succeeds", async () => {
    const save = Promise.withResolvers<ContributionResponse>();
    vi.mocked(setExpenseContribution).mockReturnValueOnce(save.promise);
    renderEditor();
    fireEvent.click(screen.getByRole("button", { name: "Edit contribution for Linh Tran" }));
    fireEvent.change(screen.getByLabelText("Amount Linh Tran contributed"), { target: { value: "410000" } });
    fireEvent.click(screen.getByRole("button", { name: "Save contribution for Linh Tran" }));
    expect(setExpenseContribution).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Edit contribution for Minh Nguyen" }));
    fireEvent.change(screen.getByLabelText("Amount Minh Nguyen contributed"), { target: { value: "520000" } });
    await act(async () => {
      save.resolve({
        id: "contribution-1",
        user: buildExpensePerson({ id: "user-member", display_name: "Linh Tran" }),
        amount: "410000",
        updated_at: "2026-05-02T12:00:00Z",
      });
      await save.promise;
    });
    expect(screen.getByLabelText("Amount Minh Nguyen contributed")).toHaveValue("520000");
  });

  it("retains the exact draft across access changes and saves with the latest version and callback", async () => {
    const detail = buildExpenseDetailResponse({ currency_code: "USD" });
    const props = { detail, tripId: "trip-1", canManageExpenses: true, mutationLocked: false, onChanged: vi.fn() };
    const { rerender } = render(<ContributionEditor {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit contribution for Linh Tran" }));
    const input = screen.getByLabelText("Amount Linh Tran contributed");
    const save = screen.getByRole("button", { name: "Save contribution for Linh Tran" });
    fireEvent.change(input, { target: { value: "90,071,992,547,409.91" } });
    rerender(<ContributionEditor {...props} canManageExpenses={false} />);
    expect(save).toBeDisabled();
    rerender(<ContributionEditor {...props} mutationLocked />);
    expect(save).toBeDisabled();
    rerender(<ContributionEditor {...props} detail={{ ...detail, locked: true }} />);
    expect(save).toBeDisabled();

    const refreshed = { ...detail, updated_at: "2026-05-02T12:00:00.123456Z" };
    const onChanged = vi.fn();
    rerender(<ContributionEditor {...props} detail={refreshed} onChanged={onChanged} />);
    expect(input).toHaveValue("90,071,992,547,409.91");
    expect(save).toBeEnabled();
    fireEvent.click(save);
    expect(input).toBeDisabled();
    expect(save).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(setExpenseContribution).toHaveBeenCalledWith("trip-1", detail.id, "user-member", {
      amount: "90071992547409.91",
      expected_updated_at: refreshed.updated_at,
    });
    await waitFor(() => expect(onChanged).toHaveBeenCalledWith(detail.id));
    expect(props.onChanged).not.toHaveBeenCalled();
    expect(input).not.toBeInTheDocument();
  });

  it("keeps the typed amount after a network failure and submits the corrected draft on retry", async () => {
    vi.mocked(setExpenseContribution).mockRejectedValueOnce(new Error("Network Error"));
    renderEditor();
    fireEvent.click(screen.getByRole("button", { name: "Edit contribution for Linh Tran" }));
    const input = screen.getByLabelText("Amount Linh Tran contributed");
    const save = screen.getByRole("button", { name: "Save contribution for Linh Tran" });
    fireEvent.change(input, { target: { value: "150,000" } });
    fireEvent.click(save);

    expect(await screen.findByRole("alert")).toHaveTextContent("Could not save Linh Tran's contribution.");
    expect(input).toHaveValue("150,000");
    expect(save).toBeEnabled();
    fireEvent.change(input, { target: { value: "150,001" } });
    fireEvent.click(save);
    await waitFor(() => expect(input).not.toBeInTheDocument());
    expect(setExpenseContribution).toHaveBeenLastCalledWith(
      "trip-1", "expense-food", "user-member", expect.objectContaining({ amount: "150001" }),
    );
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
    expect(screen.getByLabelText("Amount Linh Tran contributed")).toHaveValue("200000");
    expect(screen.getByRole("button", { name: "Save contribution for Linh Tran" })).toBeEnabled();
  });

  it("keeps the current amount on the edit button for screen readers", () => {
    renderEditor();

    expect(screen.getByRole("button", { name: "Edit contribution for Linh Tran" })).toHaveAccessibleDescription(
      /^Paid in 300[.,]000\s*₫$/,
    );
  });
});
