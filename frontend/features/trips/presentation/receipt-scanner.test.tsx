import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

import { submitProposal } from "@/features/trips/infrastructure/expense-proposals-api";
import { drawReceipt, scanReceipt } from "@/features/trips/infrastructure/receipt-scan";
import { ExpenseProposalForm } from "./expense-proposal-form";

vi.mock("@/features/trips/infrastructure/expense-proposals-api", () => ({ submitProposal: vi.fn() }));
vi.mock("@/features/trips/infrastructure/receipt-scan", () => ({ drawReceipt: vi.fn(), scanReceipt: vi.fn() }));

const props = {
  userId: "payer", tripId: "trip", currencyCode: "USD", onClose: vi.fn(), onSent: vi.fn(),
  members: ["payer", "other"].map((id) => ({
    user: { id, display_name: id, identify_tag: null, avatar_url: null }, role: "MEMBER" as const,
    membership_id: `join-${id}`, joined_at: "2026-01-01",
  })),
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(drawReceipt).mockResolvedValue();
});

async function preview() {
  fireEvent.click(screen.getByText("Scan a receipt"));
  const input = screen.getByRole("region", { name: "Receipt scanner" }).querySelector("input");
  if (!input) throw new Error("No file picker");
  fireEvent.change(input, { target: { files: [new File([], "receipt.png")] } });
  await screen.findByRole("img", { name: "Receipt preview" });
  expect(scanReceipt).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Scan receipt"));
}

it("ignores a late result after the signed-in traveler changes", async () => {
  const job = Promise.withResolvers<Awaited<ReturnType<typeof scanReceipt>>>();
  vi.mocked(scanReceipt).mockReturnValue(job.promise);
  const view = render(<ExpenseProposalForm key="payer" {...props} />);
  await preview();
  view.rerender(<ExpenseProposalForm key="other" {...props} userId="other" />);
  expect(vi.mocked(scanReceipt).mock.calls[0][5].aborted).toBe(true);
  await act(async () => job.resolve({ title: "Taxi", amount: "123", warnings: [] }));
  expect(screen.queryByText("Use scanned details")).toBeNull();
  expect(screen.getByLabelText("Expense name")).toHaveValue("");
  expect(submitProposal).not.toHaveBeenCalled();
});

it("requires review again after a correction and submits only the checked custom shares", async () => {
  vi.mocked(scanReceipt).mockResolvedValue({ title: "Taxi", amount: "9.99", warnings: [] });
  vi.mocked(submitProposal).mockRejectedValue(new Error());
  render(<ExpenseProposalForm {...props} />);
  await preview();
  fireEvent.click(await screen.findByText("Use scanned details"));
  const check = () => screen.getByRole("checkbox", { name: /I checked/ });
  fireEvent.click(check());
  fireEvent.change(screen.getByLabelText("Amount you paid (USD)"), { target: { value: "10.01" } });
  expect(check()).not.toBeChecked();
  fireEvent.click(screen.getByText("Amounts"));
  for (const [name, value] of [["payer", "6.01"], ["other", "4"]]) {
    fireEvent.change(screen.getByLabelText(`Amount for ${name}`), { target: { value } });
  }
  fireEvent.click(screen.getByText("Remove image"));
  fireEvent.click(screen.getByText("Send proposal"));
  expect(submitProposal).not.toHaveBeenCalled();
  fireEvent.click(check());
  fireEvent.click(screen.getByText("Send proposal"));
  await screen.findByText(/Could not send/);
  expect(submitProposal).toHaveBeenCalledWith("trip", {
    title: "Taxi", description: "", total_amount: "10.01", currency_code: "USD", request_id: expect.any(String),
    participant_ids: ["payer", "other"], participant_membership_ids: ["join-payer", "join-other"],
    check_participant_order: true, split_mode: "AMOUNT",
    split_values: [{ user_id: "payer", value: "6.01" }, { user_id: "other", value: "4" }],
  });
});
