"use client";

import {
  ChartNoAxesColumn,
  Loader2,
  LockKeyhole,
  Pencil,
  Plus,
  RefreshCcw,
  RotateCcw,
  Trash2,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import type { ComponentProps, RefObject } from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { nextReadOrder } from "@/features/trips/application/trip-tab-read";
import type {
  ExpenseDetailResponse,
  ExpenseListItem,
  ExpenseResponse,
} from "@/features/trips/domain/expenses-types";
import { useAuth } from "@/features/auth/application/auth-context";
import { useRetryKey } from "@/features/trips/application/retry-key";
import {
  getExpenseErrorCode,
  getExpenseErrorMessage,
  getExpenseErrorStatus,
} from "@/features/trips/domain/expenses-errors";
import { getSettleStep, getSpendSummary, getViewerMoney } from "@/features/trips/domain/expense-overview";
import {
  isReadyToFinalize,
  hasTransferActivity,
  summarizeExpenseDashboard,
} from "@/features/trips/domain/expenses-money";
import {
  deleteExpense,
  finalizeSettlement,
  getExpenseDetail,
  reopenSettlement,
} from "@/features/trips/infrastructure/expenses-api";
import {
  DOCKED_DETAIL_QUERY,
  ExpenseDetailDock,
  ExpenseDetailDrawer,
} from "@/features/trips/presentation/expense-detail-drawer";
import { ExpenseFormDialog } from "@/features/trips/presentation/expense-form-dialog";
import { ExpenseListControls } from "@/features/trips/presentation/expense-list-controls";
import { ExpenseListRow, LEDGER_COLUMNS } from "@/features/trips/presentation/expense-list-row";
import { ExpenseProposals } from "@/features/trips/presentation/expense-proposals";
import { ExpenseLedgerFooter, ExpenseSpendCard } from "@/features/trips/presentation/expense-spend-card";
import { ExpenseYourMoney } from "@/features/trips/presentation/expense-your-money";
import { ExpenseTransfers } from "@/features/trips/presentation/expense-transfers";
import {
  buildExpensesHref,
  filterExpenses,
  getNearestExpenseIdAfterDelete,
  readExpenseListParams,
  resolveExpensesUrlState,
  type ExpenseFilter,
} from "@/features/trips/presentation/expenses-url-state";
import { useExpenseList } from "@/features/trips/presentation/use-expense-list";
import { TripTabRefreshError, useExpensesData, useInvalidateTripTab } from "@/features/trips/presentation/trip-tab-data";
import { useTripContext } from "@/features/trips/presentation/trip-context";
import { useTripDrafts } from "@/features/trips/presentation/trip-drafts";
import { useTripPreviews, useTripWriteAccessCheck } from "@/features/trips/presentation/trip-previews";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/shared/ui/alert-dialog";
import { useMediaQuery } from "@/shared/hooks/use-media-query";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import { Spinner } from "@/shared/ui/spinner";

type SettlementAction = "finalize" | "reopen";

const EMPTY_COUNTS: Record<ExpenseFilter, number> = { all: 0, attention: 0, missing: 0, overfunded: 0 };

/** Versions are timestamps in one time zone. Their fraction of a second can be shorter or missing. */
function isNewerVersion(version: string, than: string) {
  const comparable = (value: string) => value.replace(/(?:\.(\d+))?(Z|[+-]\d\d:\d\d)$/,
    (_, fraction = "", zone) => `.${fraction.padEnd(6, "0")}${zone}`);
  return comparable(version) > comparable(than);
}

export function ExpensesTab() {
  const { tripId, data: tripData } = useTripContext();
  const { user } = useAuth();
  const previews = useTripPreviews();
  const checkWriteAccess = useTripWriteAccessCheck();
  const drafts = useTripDrafts();
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const {
    data: dashboard, readAt, loading, rechecking, preview, error, retryAt, reload: loadDashboard, externalRevision,
  } = useExpensesData();
  const invalidateTab = useInvalidateTripTab();
  const [selectedExpenseDetail, setSelectedExpenseDetail] =
    useState<ExpenseDetailResponse | null>(null);
  const [detailReadAt, setDetailReadAt] = useState(0);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  // Unlike the error, this holds while a retry is reading.
  const [failedDetailId, setFailedDetailId] = useState<string | null>(null);
  const [proposalDraft, setProposalDraft] = useState(false);
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [expenseForEdit, setExpenseForEdit] =
    useState<ExpenseDetailResponse | null>(null);
  const [expensePendingDelete, setExpensePendingDelete] =
    useState<ExpenseListItem | ExpenseDetailResponse | null>(null);
  const [expenseActionPending, setExpenseActionPending] = useState(false);
  const [settlementAction, setSettlementAction] = useState<SettlementAction | null>(null);
  const [settlementActionPending, setSettlementActionPending] = useState(false);
  const [settlementActionError, setSettlementActionError] = useState<string | null>(null);
  // A finalize retry after a lost response returns the settlement it created.
  const finalizeKey = useRetryKey();
  const [detailDrawerOpen, setDetailDrawerOpen] = useState(false);
  const [optimisticSearch, setOptimisticSearch] = useState<string | null>(null);
  // An expense from the URL known to be outside the list: deleted (any list) or, from its
  // detail, no longer matching that filter and search. The list may then pick another.
  const [excludedExpense, setExcludedExpense] = useState<{ id: string; list: string | null } | null>(null);
  const activeDetailRequestRef = useRef<AbortController | null>(null);
  const detailRequestIdRef = useRef(0);
  const mounted = useRef(false);
  const latestRequestedSearchRef = useRef<string | null>(null);
  const selectedExpenseIdRef = useRef<string | null>(null);
  // The newest version any answer has shown, also of an expense that is not in the list.
  const newestVersionsRef = useRef(new Map<string, string>());
  const rereadDetailRef = useRef("");
  const rereadListRef = useRef("");
  function noteVersions(rows: Pick<ExpenseListItem, "id" | "updated_at">[]) {
    for (const { id, updated_at } of rows) {
      const known = newestVersionsRef.current.get(id);
      if (!known || isNewerVersion(updated_at, known)) newestVersionsRef.current.set(id, updated_at);
    }
  }
  const routeSearch = searchParams.toString();
  const effectiveSearch = optimisticSearch ?? routeSearch;
  const listParams = useMemo(() => readExpenseListParams(effectiveSearch), [effectiveSearch]);
  // The dashboard carries the newest page. Filters, search and "show more" read the rest.
  const expenseList = useExpenseList({
    tripId,
    dashboard,
    readAt,
    reading: loading || !!rechecking,
    filter: listParams.filter,
    query: listParams.query,
    paused: preview,
    onPage: noteVersions,
    onOutdated: () => void invalidateTab("expenses"),
  });
  const listRows = expenseList.rows;
  if (dashboard) noteVersions(dashboard.expenses);
  if (selectedExpenseDetail) noteVersions([selectedExpenseDetail]);
  const detailOutdated = !!selectedExpenseDetail && (detailReadAt < expenseList.doubtedAt ||
    newestVersionsRef.current.get(selectedExpenseDetail.id) !== selectedExpenseDetail.updated_at);
  const requestedExpenseId = new URLSearchParams(effectiveSearch).get("expense");
  // Keep a selection beyond the loaded rows (after a reload, or when newer rows push it out)
  // until its detail read says it is gone.
  const listScope = `${listParams.filter}\n${listParams.query}`;
  const requestedExcluded = excludedExpense?.id === requestedExpenseId &&
    (excludedExpense.list === null || excludedExpense.list === listScope);
  const keepUnlisted = (expenseList.hasMore || expenseList.updating) && !requestedExcluded;
  const expenseUrlState = useMemo(
    () =>
      resolveExpensesUrlState({
        pathname,
        search: effectiveSearch,
        expenses: listRows,
        keepUnlisted,
      }),
    [listRows, effectiveSearch, keepUnlisted, pathname],
  );
  const selectedExpenseId = preview ? null : expenseUrlState.selectedExpenseId;
  selectedExpenseIdRef.current = selectedExpenseId;
  const newestVersion = selectedExpenseId ? newestVersionsRef.current.get(selectedExpenseId) : undefined;
  const listOutdated = [...(dashboard?.expenses ?? []), ...listRows]
    .some((row) => row.id === selectedExpenseId && row.updated_at !== newestVersion);
  const selectedExpense = useMemo(
    () => findSelectedExpense(listRows, selectedExpenseId) ??
      (selectedExpenseDetail?.id === selectedExpenseId ? selectedExpenseDetail : null),
    [listRows, selectedExpenseDetail, selectedExpenseId],
  );
  // Counts cover the whole trip, not just the rows loaded so far.
  const filterCounts = dashboard?.expense_counts ?? EMPTY_COUNTS;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      selectedExpenseIdRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (optimisticSearch === null) return;
    if (routeSearch !== latestRequestedSearchRef.current) return;

    setOptimisticSearch(null);
    latestRequestedSearchRef.current = null;
  }, [optimisticSearch, routeSearch]);

  const replaceExpensesUrl = useCallback(
    (href: string) => {
      if (!mounted.current) return;
      const nextSearch = href.split("?")[1] ?? "";
      latestRequestedSearchRef.current = nextSearch;
      router.replace(href, { scroll: false });
      setOptimisticSearch(nextSearch);
    },
    [router],
  );

  const updateExpenseUrlState = useCallback(
    ({
      expenseId,
      filter,
      query,
    }: {
      expenseId: string | null;
      filter: ExpenseFilter;
      query: string;
    }) => {
      replaceExpensesUrl(buildExpensesHref(pathname, effectiveSearch, { expenseId, filter, query }));
    },
    [effectiveSearch, pathname, replaceExpensesUrl],
  );

  useEffect(() => {
    // Wait for the rows of the current filter and search before choosing a fallback selection.
    if (!dashboard || loading || error || expenseList.updating || !expenseUrlState.replacementHref) return;

    replaceExpensesUrl(expenseUrlState.replacementHref);
  }, [dashboard, error, expenseList.updating, expenseUrlState.replacementHref, loading, replaceExpensesUrl]);

  const loadSelectedExpenseDetail = useCallback(
    async (expenseId: string) => {
      activeDetailRequestRef.current?.abort();

      const controller = new AbortController();
      const requestId = detailRequestIdRef.current + 1;
      const startedAt = nextReadOrder();

      activeDetailRequestRef.current = controller;
      detailRequestIdRef.current = requestId;
      setDetailLoading(true);
      setDetailError(null);

      try {
        const result = await getExpenseDetail(tripId, expenseId, { signal: controller.signal });

        if (!isActiveRequest(controller, requestId, activeDetailRequestRef, detailRequestIdRef)) {
          return;
        }

        setSelectedExpenseDetail(result);
        setDetailReadAt(startedAt);
        setFailedDetailId(null);
      } catch (err) {
        if (!isActiveRequest(controller, requestId, activeDetailRequestRef, detailRequestIdRef)) {
          return;
        }

        previews?.checkAccess(err);
        // Keep an open contribution editor mounted on transient failures only.
        const status = getExpenseErrorStatus(err);
        if (status === 401 || status === 403 || status === 404) setSelectedExpenseDetail(null);
        if (status === 404) setExcludedExpense({ id: expenseId, list: null });
        setDetailError(getExpenseErrorMessage(err, "Could not load contribution details."));
        setFailedDetailId(expenseId);
      } finally {
        if (isActiveRequest(controller, requestId, activeDetailRequestRef, detailRequestIdRef)) {
          setDetailLoading(false);
          activeDetailRequestRef.current = null;
        }
      }
    },
    [previews, tripId],
  );

  // Before paint, so no press lands between a new list and the details read it starts.
  useLayoutEffect(() => {
    if (!selectedExpenseId) {
      activeDetailRequestRef.current?.abort();
      activeDetailRequestRef.current = null;
      detailRequestIdRef.current += 1;
      setSelectedExpenseDetail(null);
      setDetailLoading(false);
      setDetailError(null);
      return;
    }

    void loadSelectedExpenseDetail(selectedExpenseId);

    return () => {
      activeDetailRequestRef.current?.abort();
      activeDetailRequestRef.current = null;
      detailRequestIdRef.current += 1;
    };
  }, [externalRevision, loadSelectedExpenseDetail, selectedExpenseId]);

  // The list and the details can show different versions, or the details can be older than a doubt
  // about the list. Read again by itself once; after that the list offers the retry.
  const { doubtedAt, dispute, updating: listStale } = expenseList;
  useLayoutEffect(() => {
    if (!selectedExpenseId || loading || rechecking || detailLoading || error || detailError || listStale) return;
    const version = `${selectedExpenseId}:${newestVersion}`;
    if (listOutdated) {
      dispute(rereadListRef.current !== version);
      rereadListRef.current = version;
    } else if (detailOutdated && selectedExpenseDetail?.id === selectedExpenseId) {
      const reason = detailReadAt < doubtedAt ? `doubt ${doubtedAt}` : version;
      if (rereadDetailRef.current === reason) return dispute(false);
      rereadDetailRef.current = reason;
      void loadSelectedExpenseDetail(selectedExpenseId);
    }
  }, [detailError, detailLoading, detailOutdated, detailReadAt, dispute, doubtedAt, error, listOutdated, listStale,
    loadSelectedExpenseDetail, loading, newestVersion, rechecking, selectedExpenseDetail, selectedExpenseId]);

  useEffect(() => {
    if (!selectedExpenseId) setDetailDrawerOpen(false);
  }, [selectedExpenseId]);

  useEffect(() => {
    if (!selectedExpenseDetail) return;
    const { id } = selectedExpenseDetail;
    // For example, an expense in "Missing" that is now fully paid, or one that is missing money again.
    const outside = filterExpenses([selectedExpenseDetail], listParams.filter, listParams.query).length === 0;
    setExcludedExpense((current) => outside
      ? { id, list: `${listParams.filter}\n${listParams.query}` }
      : current?.id === id && current.list !== null ? null : current);
  }, [listParams, selectedExpenseDetail]);

  const tripMembers = tripData?.members ?? [];
  const docked = useMediaQuery(DOCKED_DETAIL_QUERY);

  function handleExpenseSelected(expenseId: string) {
    updateExpenseUrlState({
      expenseId,
      filter: expenseUrlState.filter,
      query: expenseUrlState.query,
    });
    if (expenseId === selectedExpenseId && !detailLoading && (detailError || !selectedExpenseDetail || detailOutdated)) {
      void loadSelectedExpenseDetail(expenseId);
    }
    setDetailDrawerOpen(true);
  }

  // Keep one callback for all rows, using the latest committed URL and detail state before a press.
  const selectExpenseRef = useRef(handleExpenseSelected);
  useLayoutEffect(() => {
    selectExpenseRef.current = handleExpenseSelected;
  });
  const selectExpense = useCallback((expenseId: string) => selectExpenseRef.current(expenseId), []);

  if (loading && !dashboard) return <ExpensesLoadingState />;

  const hasDraft = proposalDraft || createDialogOpen || editDialogOpen || detailDrawerOpen;
  if (retryAt && (!dashboard || !hasDraft)) {
    return <p role="status" className="text-sm text-muted-foreground">{error}</p>;
  }
  if (error && (!dashboard || !hasDraft)) {
    return (
      <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-5">
        <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>
        <p className="mt-1 text-sm text-muted-foreground">
          Check your connection, then try loading the dashboard again.
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mt-4"
          disabled={loading}
          onClick={() => void loadDashboard()}
        >
          <RefreshCcw className="size-4" />
          Try again
        </Button>
      </div>
    );
  }

  if (!dashboard) return null;

  if (preview) {
    return (
      <section aria-label="Recent expenses" className="space-y-3">
        <p role="status" className="text-sm text-muted-foreground">
          Checking amounts and payments...
        </p>
        {expenseUrlState.visibleExpenses.length === 0 && (
          <p className="text-sm">No matching expenses in the last update.</p>
        )}
        <ul className="divide-y rounded-lg border bg-card empty:hidden">
          {expenseUrlState.visibleExpenses.map((expense) => (
            <li key={expense.id} className="flex min-h-14 items-center justify-between gap-3 px-3 text-sm">
              <span className="truncate font-semibold">{expense.title}</span>
              <span className="truncate text-muted-foreground">{expense.collector.display_name}</span>
            </li>
          ))}
        </ul>
      </section>
    );
  }

  const canManageExpenses = dashboard.permissions.can_manage_expenses;
  const dashboardCurrencyCode = dashboard.currency_code;
  const settlementFinalized = dashboard.settlement?.status === "FINALIZED";
  const transfersStarted = dashboard.settlement && hasTransferActivity(dashboard.settlement.transfers);
  const tripStatus = tripData?.trip.status;
  const terminalStatus = tripStatus === "COMPLETED" || tripStatus === "CANCELLED" ? tripStatus : null;
  const tripTerminal = terminalStatus !== null;
  const expenseMutationLockReason = tripTerminal
    ? "terminal"
    : settlementFinalized
      ? "settlement"
      : null;
  const canCreateExpense = canManageExpenses && expenseMutationLockReason === null;
  const canFinalizeSettlement = canCreateExpense && isReadyToFinalize(dashboard);
  const detailNeedsRetry = detailError && detailDrawerOpen && selectedExpenseDetail?.id === selectedExpenseId;
  if (expensePendingDelete && !expenseActionPending && !loading && !detailLoading &&
    (detailError || !canCreateExpense || selectedExpenseId !== expensePendingDelete.id ||
      JSON.stringify(selectedExpenseDetail) !== JSON.stringify(expensePendingDelete))) {
    setExpensePendingDelete(null);
  }
  // A resumed edit can be older than either the list row or a fresher detail read.
  const currentEdits = expenseForEdit ? [
    listRows.find((row) => row.id === expenseForEdit.id),
    selectedExpenseDetail?.id === expenseForEdit.id ? selectedExpenseDetail : undefined,
  ].filter((row) => row !== undefined) : [];
  const editChanged = expenseForEdit && (!currentEdits.length || currentEdits.some((currentEdit) =>
    currentEdit.updated_at !== expenseForEdit.updated_at || currentEdit.title !== expenseForEdit.title ||
    currentEdit.description !== expenseForEdit.description || currentEdit.total_amount !== expenseForEdit.total_amount ||
    currentEdit.collector.id !== expenseForEdit.collector.id));
  // Edit and Delete may open during a refresh. Writing waits for a successful read of both the
  // list and the details, and only for the version that was opened.
  const checkingExpense = loading || !!rechecking || detailLoading || (listStale && !expenseList.error);
  const canWriteExpense = (opened: ExpenseListItem | ExpenseDetailResponse | null) =>
    opened !== null && !checkingExpense && !listStale && !error && !detailError && canCreateExpense &&
    selectedExpenseId === opened.id && selectedExpenseDetail?.id === opened.id &&
    selectedExpenseDetail.permissions.can_manage_expenses && !selectedExpenseDetail.locked &&
    selectedExpenseDetail.updated_at === opened.updated_at && !detailOutdated && !listOutdated;
  const canReopenSettlement = canManageExpenses && settlementFinalized && !tripTerminal && !transfersStarted;
  const spend = getSpendSummary(dashboard, tripMembers.length);
  const settleStep = getSettleStep(dashboard, canCreateExpense);
  const viewerMoney = getViewerMoney(dashboard, user?.id ?? null);
  const balance = dashboard.expense_count ? summarizeExpenseDashboard(dashboard, user?.id ?? null).balance : null;
  const lockedSince = settlementFinalized && dashboard.settlement?.finalized_at
    ? formatShortDate(dashboard.settlement.finalized_at, tripData?.trip.timezone)
    : null;
  // Short lists are read at a glance; controls return once a filter or search is active.
  const showListControls = dashboard.expense_count > 5 || expenseUrlState.filter !== "all" ||
    expenseUrlState.query !== "";
  const canConfirmSettlement = settlementAction === "finalize" ? canFinalizeSettlement : canReopenSettlement;
  const settlementActionCopy = canConfirmSettlement ? getSettlementActionCopy(settlementAction) : null;

  const detailFrame: ComponentProps<typeof ExpenseDetailDrawer> = {
    open: detailDrawerOpen && selectedExpense !== null,
    onOpenChange: (open: boolean) => {
      // Focusing the retry dialog counts as an outside interaction for the drawer.
      if (!error && !detailNeedsRetry) setDetailDrawerOpen(open);
    },
    expense: selectedExpense,
    detail: selectedExpenseDetail && !canManageExpenses
      ? { ...selectedExpenseDetail, permissions: { can_manage_expenses: false } }
      : selectedExpenseDetail,
    detailLoading: loading || detailLoading || !!detailError,
    detailError,
    noActions: !!error || expenseList.noActions || failedDetailId === selectedExpenseId,
    tripId,
    mutationLockReason: expenseMutationLockReason,
    onContributionChanged: handleContributionChanged,
    onEditExpense: (expense: ExpenseDetailResponse) => {
      // A resumed edit keeps the version it started from, so a newer save shows as changed.
      setExpenseForEdit(drafts.get(`expense-edit:${expense.id}`)?.base ?? expense);
      setEditDialogOpen(true);
    },
    editDraft: !!selectedExpense && drafts.has(`expense-edit:${selectedExpense.id}`),
    onDeleteExpense: setExpensePendingDelete,
  };

  async function handleExpenseCreated(expense: ExpenseResponse) {
    updateExpenseUrlState({ expenseId: expense.id, filter: "all", query: "" });
    await loadDashboard();
  }

  async function handleExpenseUpdated(expense: ExpenseDetailResponse) {
    updateExpenseUrlState({
      expenseId: expense.id,
      filter: expenseUrlState.filter,
      query: expenseUrlState.query,
    });
    setSelectedExpenseDetail(expense);
    await loadDashboard();
  }

  async function handleExpenseDeleted() {
    if (!expensePendingDelete || expenseActionPending || !canWriteExpense(expensePendingDelete)) return;

    setExpenseActionPending(true);
    setDetailError(null);
    const targetExpenseId = expensePendingDelete.id;
    try {
      try {
        await deleteExpense(tripId, targetExpenseId, expensePendingDelete.updated_at);
      } catch (err) {
        // The expense may already have been removed by another captain. Treat
        // 404 as an authoritative "already deleted" so the UI converges.
        if (getExpenseErrorStatus(err) !== 404 || getExpenseErrorCode(err) === "TRIP_NOT_FOUND") throw err;
      }
      const nextExpenseId = getNearestExpenseIdAfterDelete(
        expenseUrlState.visibleExpenses,
        targetExpenseId,
      );

      updateExpenseUrlState({
        expenseId: nextExpenseId,
        filter: expenseUrlState.filter,
        query: expenseUrlState.query,
      });
      setExpensePendingDelete(null);
      setSelectedExpenseDetail(null);
      setDetailDrawerOpen(false);
      await loadDashboard();
    } catch (err) {
      checkWriteAccess(err);
      setDetailError(getExpenseErrorMessage(err, "Could not delete the expense. Try again later."));
    } finally {
      setExpenseActionPending(false);
    }
  }

  function handleFilterChange(filter: ExpenseFilter) {
    const visibleExpenses = filterExpenses(listRows, filter, expenseUrlState.query);
    const nextExpenseId =
      visibleExpenses.some((expense) => expense.id === selectedExpenseId)
        ? selectedExpenseId
        : visibleExpenses[0]?.id ?? null;

    updateExpenseUrlState({ expenseId: nextExpenseId, filter, query: expenseUrlState.query });
  }

  function handleQueryChange(query: string) {
    const visibleExpenses = filterExpenses(listRows, expenseUrlState.filter, query);
    const nextExpenseId =
      visibleExpenses.some((expense) => expense.id === selectedExpenseId)
        ? selectedExpenseId
        : visibleExpenses[0]?.id ?? null;

    updateExpenseUrlState({ expenseId: nextExpenseId, filter: expenseUrlState.filter, query });
  }

  async function handleContributionChanged(changedExpenseId: string) {
    await Promise.all([
      loadDashboard(),
      selectedExpenseIdRef.current === changedExpenseId && loadSelectedExpenseDetail(changedExpenseId),
    ]);
  }

  async function handleSettlementAction() {
    if (!settlementAction || settlementActionPending) return;

    setSettlementActionPending(true);
    setSettlementActionError(null);
    try {
      if (settlementAction === "finalize") {
        await finalizeSettlement(tripId, finalizeKey.take("finalize")).catch((err: unknown) => {
          finalizeKey.settle(err);
          throw err;
        });
      } else {
        await reopenSettlement(tripId);
      }
      // A reopened settlement needs a new key for the next finalize.
      finalizeKey.settle();

      setSettlementAction(null);
      const selectedExpenseId = selectedExpenseIdRef.current;
      await Promise.all([
        loadDashboard(),
        selectedExpenseId ? loadSelectedExpenseDetail(selectedExpenseId) : Promise.resolve(),
      ]);
    } catch (err) {
      checkWriteAccess(err);
      if (settlementAction === "reopen" && getExpenseErrorCode(err) === "SETTLEMENT_TRANSFER_ACTIVITY") {
        setSettlementAction(null);
        await loadDashboard();
        return;
      }
      setSettlementActionError(
        getExpenseErrorMessage(
          err,
          settlementAction === "finalize"
            ? "Could not finalize the settlement. Check missing contributions and try again."
            : "Could not reopen the settlement. Try again later.",
        ),
      );
    } finally {
      setSettlementActionPending(false);
    }
  }

  function focusSection(id: string) {
    const target = document.getElementById(id);
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  return (
    <div className="flex w-full min-w-0 items-start">
    <div className="@container w-full min-w-0 max-w-[70rem] flex-1 space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        {expenseMutationLockReason && (
          <span className="inline-flex h-8 items-center gap-1.5 rounded-full bg-secondary px-3 text-sm font-medium">
            <LockKeyhole aria-hidden="true" className="size-3.5" />
            {lockedSince ? `Locked since ${lockedSince}` : "Locked"}
          </span>
        )}
        <span className="flex-1" />
        {canReopenSettlement && (
          <Button
            type="button"
            variant="ghost"
            className="min-h-11 sm:min-h-9 any-pointer-coarse:min-h-11 max-w-full max-[20rem]:h-auto max-[20rem]:whitespace-normal"
            disabled={settlementActionPending || loading}
            onClick={() => setSettlementAction("reopen")}
          >
            <RotateCcw className="size-4" />
            Reopen settlement
          </Button>
        )}
        <Button asChild variant="outline" className="min-h-11 sm:min-h-9 any-pointer-coarse:min-h-11 max-w-full max-[20rem]:h-auto max-[20rem]:whitespace-normal">
          <Link href={`/trips/${tripId}/expenses/report`} prefetch={false} aria-label="Expense report">
            <ChartNoAxesColumn aria-hidden="true" />
            <span className="sm:hidden">Report</span>
            <span className="hidden sm:inline">Expense report</span>
          </Link>
        </Button>
        {canCreateExpense && (
          <Button type="button" className="min-h-11 sm:min-h-9 any-pointer-coarse:min-h-11 max-w-full max-[20rem]:h-auto max-[20rem]:whitespace-normal" onClick={() => setCreateDialogOpen(true)}>
            {drafts.has("expense") ? <><Pencil className="size-4" />Resume expense</> : <><Plus className="size-4" />Add expense</>}
          </Button>
        )}
      </div>

      {error && (
        <TripTabRefreshError
          error={error}
          loading={loading}
          retry={retryAt ? undefined : loadDashboard}
          discard={() => {
            setProposalDraft(false);
            setCreateDialogOpen(false);
            setEditDialogOpen(false);
            setExpensePendingDelete(null);
            setDetailDrawerOpen(false);
            // Only the open forms are discarded. Closed drafts stay resumable.
            if (createDialogOpen) drafts.set("expense", null);
            if (editDialogOpen && expenseForEdit) drafts.set(`expense-edit:${expenseForEdit.id}`, null);
            if (proposalDraft) drafts.set("proposal", null);
          }}
        />
      )}
      {settlementActionError && (
        <p role="alert" className="text-sm font-medium text-destructive">
          {settlementActionError}
        </p>
      )}

      {/* Two headline cards of equal build on top, full-width lists below: balanced for any number of rows. */}
      <div className="grid min-w-0 gap-5 @2xl:grid-cols-2">
        <div className="grid min-w-0 @2xl:col-start-2 @2xl:row-start-1">
          <ExpenseYourMoney money={viewerMoney} balance={balance} finalized={settlementFinalized} />
        </div>
        {settlementFinalized && (
          <div className="min-w-0 @2xl:col-span-2 @2xl:row-start-2">
            <ExpenseTransfers
              mine={viewerMoney.mine}
              others={viewerMoney.others}
              tripId={tripId}
              refreshing={loading}
              onChanged={loadDashboard}
            />
          </div>
        )}
        <div className="grid min-w-0 @2xl:col-start-1 @2xl:row-start-1">
          <ExpenseSpendCard
            summary={spend}
            budgetHref={canCreateExpense ? `/trips/${tripId}/edit` : null}
            freshness={error ? "stale" : loading ? "updating" : "current"}
          />
        </div>
        <section
          id="expense-list"
          tabIndex={-1}
          aria-labelledby="expense-list-heading"
          className="min-w-0 scroll-mt-28 overflow-hidden rounded-xl border border-border bg-card outline-none @2xl:col-span-2"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 px-5 pt-5 pb-3 sm:px-6">
            <h2 id="expense-list-heading" className="text-[1.0625rem] font-semibold">Group expenses</h2>
            {dashboard.expense_count > 0 && (
              <p className="text-[0.9375rem] tabular-nums">
                {dashboard.expense_count} {dashboard.expense_count === 1 ? "expense" : "expenses"}
              </p>
            )}
          </div>
          {dashboard.expense_count === 0 ? (
            <ExpensesEmptyState />
          ) : (
            <>
              {showListControls && (
                <div className="px-5 pb-4 sm:px-6">
                  <ExpenseListControls
                    filter={expenseUrlState.filter}
                    query={expenseUrlState.query}
                    counts={filterCounts}
                    showSearch={dashboard.expense_count > 5 || expenseUrlState.query !== ""}
                    onFilterChange={handleFilterChange}
                    onQueryChange={handleQueryChange}
                  />
                </div>
              )}

              <div
                className="min-w-0 px-5 sm:px-6"
                role="region"
                aria-label="Expense list"
                aria-busy={expenseList.updating}
              >
                {expenseUrlState.visibleExpenses.length === 0 && expenseList.updating && !expenseList.error ? (
                  <p role="status" className="border-t-[1.5px] border-foreground py-8 text-center text-[0.9375rem]">
                    Finding expenses...
                  </p>
                ) : expenseUrlState.visibleExpenses.length === 0 ? (
                  <div className="border-t-[1.5px] border-foreground py-8 text-center text-[0.9375rem]">
                    <p className="font-medium">No matching expenses found.</p>
                    <Button
                      type="button"
                      variant="link"
                      className="mt-1 min-h-11 sm:min-h-8"
                      onClick={() => updateExpenseUrlState({ expenseId: selectedExpenseId, filter: "all", query: "" })}
                    >
                      Show all expenses
                    </Button>
                  </div>
                ) : (
                  <>
                    {/* Column labels stay light; a firm rule separates them from the lines below. */}
                    <div
                      aria-hidden="true"
                      className={cn(
                        "hidden gap-x-4 border-b-[1.5px] border-foreground pb-2 text-[0.8125rem] font-medium text-foreground/75 @xl:grid",
                        LEDGER_COLUMNS,
                      )}
                    >
                      <span>Expense</span>
                      <span>Collected by</span>
                      <span className="text-right">Amount</span>
                    </div>
                    <div className="divide-y divide-border border-t-[1.5px] border-foreground @xl:border-t-0">
                      {expenseUrlState.visibleExpenses.map((expense) => (
                        <div key={expense.id}>
                          <ExpenseListRow
                            expense={expense}
                            currentUserId={user?.id ?? null}
                            selected={expense.id === selectedExpense?.id}
                            active={detailDrawerOpen && expense.id === selectedExpense?.id}
                            onSelect={selectExpense}
                          />
                        </div>
                      ))}
                    </div>
                  </>
                )}
                <ExpenseListMore
                  shown={expenseUrlState.visibleExpenses.length}
                  total={filterCounts[expenseUrlState.filter]}
                  searching={expenseUrlState.query !== ""}
                  hasMore={expenseList.hasMore}
                  loading={expenseList.loadingMore}
                  error={expenseList.error}
                  onLoadMore={expenseList.loadMore}
                  onRetry={expenseList.retry}
                />
              </div>

              <ExpenseLedgerFooter
                summary={spend}
                step={settleStep}
                busy={settlementActionPending || loading}
                onFinalize={() => setSettlementAction("finalize")}
                onShowMissing={() => {
                  // Start from every missing expense, not whatever was last searched.
                  updateExpenseUrlState({
                    expenseId: filterExpenses(listRows, "missing", "")[0]?.id ?? null,
                    filter: "missing",
                    query: "",
                  });
                  focusSection("expense-list");
                }}
              />
            </>
          )}
        </section>
      </div>

      {user && (
        <ExpenseProposals
          key={`${tripId}:${user.id}:${canManageExpenses}`}
          tripId={tripId}
          userId={user.id}
          members={tripMembers}
          currencyCode={dashboardCurrencyCode}
          captain={canManageExpenses}
          locked={expenseMutationLockReason !== null}
          refreshing={loading}
          expenseIds={`${dashboard.expense_count}:${dashboard.expenses.map(({ id }) => id).join(",")}`}
          draftOpen={proposalDraft}
          onDraftChange={setProposalDraft}
          reloadDashboard={loadDashboard}
          timeZone={tripData?.trip.timezone}
        />
      )}

      <ExpenseFormDialog
        tripId={tripId}
        currencyCode={dashboardCurrencyCode}
        open={createDialogOpen}
        readOnly={loading || !canCreateExpense}
        onOpenChange={setCreateDialogOpen}
        members={tripMembers}
        onCreated={handleExpenseCreated}
      />

      <ExpenseFormDialog
        tripId={tripId}
        currencyCode={dashboardCurrencyCode}
        mode="edit"
        expense={expenseForEdit}
        open={editDialogOpen}
        readOnly={!!editChanged || !canWriteExpense(expenseForEdit)}
        checking={checkingExpense}
        changed={!!editChanged}
        onOpenChange={(open) => {
          setEditDialogOpen(open);
          if (!open) setExpenseForEdit(null);
        }}
        members={tripMembers}
        onUpdated={handleExpenseUpdated}
      />

      <SettlementActionDialog
        action={settlementAction}
        actionCopy={settlementActionCopy}
        pending={settlementActionPending || loading}
        onOpenChange={(open) => {
          if (!open && !settlementActionPending) setSettlementAction(null);
        }}
        onConfirm={handleSettlementAction}
      />

      <DeleteExpenseDialog
        expense={expensePendingDelete}
        pending={expenseActionPending}
        checking={checkingExpense}
        blocked={!canWriteExpense(expensePendingDelete)}
        onOpenChange={(open) => {
          if (!open && !expenseActionPending) setExpensePendingDelete(null);
        }}
        onConfirm={handleExpenseDeleted}
      />

      {!error && detailNeedsRetry && selectedExpenseId && (
        <TripTabRefreshError
          error={detailError}
          loading={detailLoading}
          retry={() => loadSelectedExpenseDetail(selectedExpenseId)}
          discard={() => {
            setSelectedExpenseDetail(null);
            setDetailDrawerOpen(false);
          }}
        />
      )}
      {!docked && <ExpenseDetailDrawer {...detailFrame} />}
    </div>
    {docked && <ExpenseDetailDock {...detailFrame} />}
    </div>
  );
}

function SettlementActionDialog({
  action,
  actionCopy,
  pending,
  onOpenChange,
  onConfirm,
}: {
  action: SettlementAction | null;
  actionCopy: ReturnType<typeof getSettlementActionCopy>;
  pending: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void | Promise<void>;
}) {
  if (!actionCopy) return null;

  return (
    <AlertDialog open={action !== null} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{actionCopy.title}</AlertDialogTitle>
          <AlertDialogDescription>{actionCopy.description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <AlertDialogAction disabled={pending} onClick={() => void onConfirm()}>
            {pending && <Loader2 className="size-4 animate-spin" />}
            {actionCopy.confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function DeleteExpenseDialog({
  expense,
  pending,
  checking,
  blocked,
  onOpenChange,
  onConfirm,
}: {
  expense: ExpenseListItem | ExpenseDetailResponse | null;
  pending: boolean;
  checking: boolean;
  blocked: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void | Promise<void>;
}) {
  return (
    <AlertDialog open={expense !== null} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete expense?</AlertDialogTitle>
          <AlertDialogDescription>
            {expense ? `Expense "${expense.title}"` : "This expense"} and its related contributions
            will be removed from the open settlement.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <p role="status" className={checking ? "sr-only" : "text-sm empty:hidden"}>
          {!expense || pending ? "" : checking ? "Checking for changes. You can delete when this finishes."
            : blocked ? "This expense can’t be deleted now. Cancel and check it again." : ""}
        </p>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={pending || blocked}
            onClick={() => void onConfirm()}
          >
            {pending || checking ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />}
            Confirm delete
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function getSettlementActionCopy(action: SettlementAction | null) {
  if (action === "finalize") {
    return {
      title: "Finalize settlement?",
      description:
        "After finalizing, expenses are locked and the system creates transfers between members. Pending proposals are excluded and locked.",
      confirmLabel: "Finalize",
    };
  }

  if (action === "reopen") {
    return {
      title: "Reopen settlement?",
      description:
        "The current settlement will reopen so the captain can edit expenses or contributions before finalizing again.",
      confirmLabel: "Reopen",
    };
  }

  return null;
}

function ExpensesLoadingState() {
  return (
    <div data-testid="expenses-loading" className="flex flex-col items-center justify-center py-16">
      <Spinner className="size-8 text-foreground" />
      <p className="mt-3 text-sm text-muted-foreground">Loading expenses dashboard...</p>
    </div>
  );
}

function ExpensesEmptyState() {
  return (
    <p className="border-t border-border px-5 py-10 text-center text-[0.9375rem] font-medium">
      No expenses yet
    </p>
  );
}

function formatShortDate(value: string, timeZone?: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const options = { day: "numeric", month: "short" } as const;
  try {
    return date.toLocaleDateString("en-GB", { ...options, timeZone });
  } catch {
    return date.toLocaleDateString("en-GB", options);
  }
}

function findSelectedExpense(
  expenses: ExpenseListItem[],
  selectedExpenseId: string | null,
): ExpenseListItem | null {
  if (!selectedExpenseId) return null;
  return expenses.find((expense) => expense.id === selectedExpenseId) ?? null;
}

function ExpenseListMore({
  shown,
  total,
  searching,
  hasMore,
  loading,
  error,
  onLoadMore,
  onRetry,
}: {
  shown: number;
  total: number;
  searching: boolean;
  hasMore: boolean;
  loading: boolean;
  error: string | null;
  onLoadMore: () => void;
  onRetry: () => void;
}) {
  if (error) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border py-3">
        <p role="alert" className="text-sm font-medium text-destructive">{error}</p>
        <Button type="button" variant="outline" size="sm" className="min-h-11 sm:min-h-8" onClick={onRetry}>
          <RefreshCcw className="size-4" />
          Try again
        </Button>
      </div>
    );
  }
  if (!hasMore) return null;
  return (
    <div className="flex flex-col items-stretch gap-2 border-t border-border py-3 sm:flex-row sm:items-center sm:justify-between">
      {/* A search can match fewer rows than the filter count, so only filters show a total. */}
      <p className="text-sm tabular-nums" aria-live="polite">
        {searching ? `Showing ${shown} matches` : `Showing ${shown} of ${total}`}
      </p>
      <Button
        type="button"
        variant="outline"
        className="min-h-11 sm:min-h-9 any-pointer-coarse:min-h-11 max-w-full max-[20rem]:h-auto max-[20rem]:whitespace-normal"
        disabled={loading}
        onClick={onLoadMore}
      >
        {loading && <Loader2 className="size-4 animate-spin" />}
        Show more expenses
      </Button>
    </div>
  );
}

function isActiveRequest(
  controller: AbortController,
  requestId: number,
  activeRequestRef: RefObject<AbortController | null>,
  requestIdRef: RefObject<number>,
) {
  return (
    !controller.signal.aborted &&
    activeRequestRef.current === controller &&
    requestIdRef.current === requestId
  );
}
