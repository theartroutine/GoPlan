export type ExpenseStatus = "UNDERFUNDED" | "FUNDED" | "OVERFUNDED";

export type SplitMode = "EQUAL" | "PERCENTAGE" | "AMOUNT";

export type SplitPayload = {
  check_participant_order?: boolean;
  split_mode?: SplitMode;
  split_values?: { user_id: string; value: string }[];
};

export type ExpenseMoneySummary = {
  total_amount: string;
  paid_amount: string;
  missing_amount: string;
  surplus_amount: string;
};

export type ExpensePerson = {
  id: string;
  display_name: string;
  identify_tag: string | null;
};

export type ExpenseListItem = ExpenseMoneySummary & {
  id: string;
  split_mode: SplitMode;
  updated_at: string;
  title: string;
  description: string;
  currency_code: string;
  status: ExpenseStatus;
  collector: ExpensePerson;
  locked: boolean;
};

export type ExpenseParticipantContribution = {
  user_id: string;
  display_name: string;
  identify_tag: string | null;
  share_amount: string;
  percentage?: string | null;
  contributed_amount: string;
  balance: string;
  surplus_held?: string;
};

export type ExpenseDetailResponse = ExpenseListItem & {
  locked_at: string | null;
  created_at: string;
  permissions: { can_manage_expenses: boolean };
  participants: ExpenseParticipantContribution[];
};

export type SettlementTransfer = {
  id: string;
  payer: ExpensePerson;
  recipient: ExpensePerson;
  amount: string;
  payer_marked_sent_at: string | null;
  recipient_confirmed_at: string | null;
};

export type MyPayment = SettlementTransfer & {
  trip_id: string;
  trip_name: string;
  currency_code: string;
};

export type MyPaymentsPage = {
  count: number;
  results: MyPayment[];
};

export type TripSettlement = {
  id: string;
  status: "FINALIZED" | "REOPENED";
  finalized_at: string | null;
  transfers: SettlementTransfer[];
};

/** Server-side list filters. "attention" is every expense with money missing or left over. */
export type ExpenseListFilter = "all" | "attention" | "missing" | "overfunded";

export type ExpenseDashboardResponse = {
  currency_code: string;
  budget_estimate: string | null;
  /** Totals cover every expense in the trip, not just the rows below. */
  summary: ExpenseMoneySummary;
  permissions: { can_manage_expenses: boolean };
  my_balance: { balance: string; surplus_held?: string };
  member_balances: Record<string, { balance: string }>;
  /** One page, newest first, matching the requested filter and search. */
  expenses: ExpenseListItem[];
  /** Every expense in the trip, regardless of filter. */
  expense_count: number;
  expense_counts: Record<ExpenseListFilter, number>;
  /** Pass back as `cursor` to read the next page; null on the last page. */
  next_cursor: string | null;
  settlement: TripSettlement | null;
};

export type ExpenseReport = Pick<ExpenseDashboardResponse, "currency_code" | "summary" | "expenses" | "settlement"> & {
  people: (Pick<ExpenseParticipantContribution, "user_id" | "display_name" | "identify_tag" | "share_amount" | "contributed_amount"> & {
    former: boolean;
    surplus_held: string;
    net_amount: string;
  })[];
};

export type CreateExpensePayload = SplitPayload & {
  request_id?: string;
  participant_membership_ids?: string[];
  title: string;
  currency_code?: string;
  description?: string;
  total_amount: string;
  collector_id?: string;
  participant_ids?: string[];
};

export type UpdateExpensePayload = Partial<Omit<CreateExpensePayload, "currency_code" | "request_id" | "participant_membership_ids">> & {
  expected_participant_ids?: string[];
  expected_updated_at?: string;
};

export type SetContributionPayload = {
  amount: string;
  /** The expense version the editor read; Django returns 409 when it changed. */
  expected_updated_at?: string;
};

export type ExpenseResponse = {
  id: string;
  split_mode: SplitMode;
  title: string;
  description: string;
  total_amount: string;
  currency_code: string;
  locked_at: string | null;
  created_at: string;
};

export type ContributionResponse = {
  id: string;
  user: ExpensePerson;
  amount: string;
  updated_at: string;
};
