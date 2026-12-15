import type {
  ContributionResponse,
  CreateExpensePayload,
  ExpenseDashboardResponse,
  ExpenseDetailResponse,
  ExpenseListFilter,
  ExpenseReport,
  ExpenseResponse,
  MyPaymentsPage,
  SetContributionPayload,
  SettlementTransfer,
  TripSettlement,
  UpdateExpensePayload,
} from "@/features/trips/domain/expenses-types";
import { bff } from "@/shared/http/bff-client";
import { offlineOwner } from "@/shared/offline/session";

type RequestOptions = {
  signal?: AbortSignal;
};

export type ExpenseDashboardQuery = {
  cursor?: string | null;
  limit?: number;
  filter?: ExpenseListFilter;
  q?: string;
};

type CachedDashboard = { etag: string; data: ExpenseDashboardResponse };

// Memory only, never web storage. Django tags each viewer's copy, so a stale
// entry can only cost one full response, never show another person's amounts.
const DASHBOARD_CACHE_LIMIT = 8;
const dashboardCache = new Map<string, CachedDashboard>();

function dashboardParams(query: ExpenseDashboardQuery): Record<string, string> {
  const params: Record<string, string> = {};
  if (query.cursor) params.cursor = query.cursor;
  if (query.limit) params.limit = String(query.limit);
  if (query.filter && query.filter !== "all") params.filter = query.filter;
  const q = query.q?.trim();
  if (q) params.q = q;
  return params;
}

function readETag(headers: unknown): string | null {
  if (!headers || typeof headers !== "object") return null;
  const getter = (headers as { get?: (name: string) => unknown }).get;
  const value = typeof getter === "function"
    ? getter.call(headers, "etag")
    : (headers as Record<string, unknown>).etag;
  return typeof value === "string" && value ? value : null;
}

function rememberDashboard(key: string, entry: CachedDashboard | null) {
  dashboardCache.delete(key);
  if (!entry) return;
  dashboardCache.set(key, entry);
  if (dashboardCache.size > DASHBOARD_CACHE_LIMIT) {
    dashboardCache.delete(dashboardCache.keys().next().value as string);
  }
}

/**
 * Read the dashboard totals and one page of rows. An unchanged refetch (for
 * example after a realtime hint) revalidates with the ETag and returns the
 * same object, so React can skip the update.
 */
export async function getExpensesDashboard(
  tripId: string,
  options: RequestOptions & ExpenseDashboardQuery = {},
): Promise<ExpenseDashboardResponse> {
  const url = `/api/trips/${tripId}/expenses`;
  const params = dashboardParams(options);
  const key = `${offlineOwner() ?? ""} ${url}?${new URLSearchParams(params).toString()}`;
  const cached = dashboardCache.get(key);
  const res = await bff.get<ExpenseDashboardResponse>(url, {
    ...(Object.keys(params).length > 0 && { params }),
    signal: options.signal,
    suppressThrottleToast: true,
    ...(cached && {
      headers: { "If-None-Match": cached.etag },
      validateStatus: (status: number) => (status >= 200 && status < 300) || status === 304,
    }),
  });
  if (res.status === 304 && cached) {
    rememberDashboard(key, cached);
    return cached.data;
  }
  const etag = readETag(res.headers);
  rememberDashboard(key, etag ? { etag, data: res.data } : null);
  return res.data;
}

export async function getExpenseReport(tripId: string, signal?: AbortSignal): Promise<ExpenseReport> {
  const { data } = await bff.get<ExpenseReport>(`/api/trips/${tripId}/expenses/report`, { signal });
  return data;
}

export async function createExpense(
  tripId: string,
  payload: CreateExpensePayload,
): Promise<ExpenseResponse> {
  const res = await bff.post<ExpenseResponse>(`/api/trips/${tripId}/expenses`, payload);
  return res.data;
}

export async function getExpenseDetail(
  tripId: string,
  expenseId: string,
  options?: RequestOptions,
): Promise<ExpenseDetailResponse> {
  const res = await bff.get<ExpenseDetailResponse>(
    `/api/trips/${tripId}/expenses/${expenseId}`,
    options?.signal ? { signal: options.signal } : undefined,
  );
  return res.data;
}

export async function setExpenseContribution(
  tripId: string,
  expenseId: string,
  userId: string,
  payload: SetContributionPayload,
): Promise<ContributionResponse> {
  const res = await bff.patch<ContributionResponse>(
    `/api/trips/${tripId}/expenses/${expenseId}/contributions/${userId}`,
    payload,
  );
  return res.data;
}

export async function updateExpense(
  tripId: string,
  expenseId: string,
  payload: UpdateExpensePayload,
): Promise<ExpenseDetailResponse> {
  const res = await bff.patch<ExpenseDetailResponse>(
    `/api/trips/${tripId}/expenses/${expenseId}`,
    payload,
  );
  return res.data;
}

export async function deleteExpense(
  tripId: string,
  expenseId: string,
  expectedUpdatedAt?: string,
): Promise<void> {
  await bff.delete(
    `/api/trips/${tripId}/expenses/${expenseId}`,
    expectedUpdatedAt ? { params: { expected_updated_at: expectedUpdatedAt } } : undefined,
  );
}

export async function finalizeSettlement(tripId: string, requestId?: string): Promise<TripSettlement> {
  const res = await bff.post<TripSettlement>(
    `/api/trips/${tripId}/settlement/finalize`,
    requestId ? { request_id: requestId } : undefined,
  );
  return res.data;
}

export async function reopenSettlement(tripId: string): Promise<TripSettlement> {
  const res = await bff.post<TripSettlement>(`/api/trips/${tripId}/settlement/reopen`);
  return res.data;
}

export async function getMyPayments(
  offset: number,
  limit: number,
  signal: AbortSignal,
): Promise<MyPaymentsPage> {
  const res = await bff.get<MyPaymentsPage>("/api/payments", {
    params: { offset, limit },
    signal,
  });
  return res.data;
}

export async function markSettlementTransferSent(
  tripId: string,
  transferId: string,
): Promise<SettlementTransfer> {
  const res = await bff.post<SettlementTransfer>(
    `/api/trips/${tripId}/settlement/transfers/${transferId}/sent`,
  );
  return res.data;
}

export async function confirmSettlementTransferReceived(
  tripId: string,
  transferId: string,
): Promise<SettlementTransfer> {
  const res = await bff.post<SettlementTransfer>(
    `/api/trips/${tripId}/settlement/transfers/${transferId}/received`,
  );
  return res.data;
}
