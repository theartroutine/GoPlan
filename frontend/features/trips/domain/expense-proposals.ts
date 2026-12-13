import type { ExpensePerson, SplitMode, SplitPayload } from "@/features/trips/domain/expenses-types";

export type ProposalDecision = "APPROVED" | "REJECTED";

type ProposalDetails = {
  title: string;
  description: string;
  total_amount: string;
  currency_code: string;
};

export type SubmitProposal = ProposalDetails & SplitPayload & {
  request_id: string;
  participant_membership_ids?: string[];
  participant_ids: string[];
};

export type ExpenseProposal = ProposalDetails & {
  id: string;
  proposer: ExpensePerson;
  split_mode: SplitMode;
  participants: (ExpensePerson & { share_amount: string; percentage?: string })[];
  status: "PENDING" | ProposalDecision;
  created_at: string;
  decided_at: string | null;
  decided_by: ExpensePerson | null;
  expense_id: string | null;
};
