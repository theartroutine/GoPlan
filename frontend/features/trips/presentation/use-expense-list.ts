"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type {
  ExpenseDashboardResponse,
  ExpenseListFilter,
  ExpenseListItem,
} from "@/features/trips/domain/expenses-types";
import { getExpensesDashboard } from "@/features/trips/infrastructure/expenses-api";
import { useTripListAccessCheck } from "@/features/trips/presentation/trip-previews";

/** Matches Django's page size. */
export const EXPENSE_PAGE_SIZE = 50;
/** Django caps `limit` here. Larger windows are refetched in several pages. */
const EXPENSE_MAX_PAGE = 100;
const SEARCH_DELAY_MS = 300;
const DISPUTED_MESSAGE = "Could not confirm the latest expenses.";

type Loaded = {
  key: string;
  source: ExpenseDashboardResponse;
  rows: ExpenseListItem[];
  nextCursor: string | null;
};

export type ExpenseListState = {
  /** Rows for the requested filter and search, or the last ones while those load. */
  rows: ExpenseListItem[];
  hasMore: boolean;
  /** A filter, search or refresh is replacing the rows. */
  updating: boolean;
  loadingMore: boolean;
  error: string | null;
  loadMore: () => void;
  retry: () => void;
};

function listKey(filter: ExpenseListFilter, query: string) {
  return `${filter}\n${query}`;
}

/** A page is read after its dashboard, so a difference means that the dashboard is out of date. */
function contradicts(page: ExpenseDashboardResponse, dashboard: ExpenseDashboardResponse) {
  return page.permissions.can_manage_expenses !== dashboard.permissions.can_manage_expenses ||
    page.settlement?.status !== dashboard.settlement?.status ||
    page.expenses.some((row) => dashboard.expenses.some((old) => old.id === row.id && old.updated_at !== row.updated_at));
}

function mergeRows(rows: ExpenseListItem[], next: ExpenseListItem[]) {
  const seen = new Set(rows.map(({ id }) => id));
  return [...rows, ...next.filter(({ id }) => !seen.has(id))];
}

/**
 * The dashboard read carries the newest page. Filters, searches and "show more"
 * read further pages from the same endpoint, and a dashboard refresh reloads
 * as many rows as the person had open so their place in the list holds.
 */
export function useExpenseList({
  tripId,
  dashboard,
  filter,
  query,
  paused = false,
  onPage,
  onOutdated,
}: {
  tripId: string;
  dashboard: ExpenseDashboardResponse | null;
  filter: ExpenseListFilter;
  query: string;
  /** Hold reads while the dashboard is a preview from an earlier visit. */
  paused?: boolean;
  /** Every page that answers, also when the read then fails or its rows are not shown. */
  onPage: (rows: ExpenseListItem[]) => void;
  /** Read the dashboard and the details again. */
  onOutdated: () => void;
}): ExpenseListState {
  const checkAccess = useTripListAccessCheck();
  const checkRef = useRef(checkAccess);
  checkRef.current = checkAccess;
  const pageRef = useRef(onPage);
  pageRef.current = onPage;
  const outdatedRef = useRef(onOutdated);
  outdatedRef.current = onOutdated;
  const trimmed = query.trim();
  const [search, setSearch] = useState(trimmed);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [updating, setUpdating] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The dashboard that a later page contradicted. Its rows stay outdated until another one is read.
  const [disputed, setDisputed] = useState<ExpenseDashboardResponse | null>(null);
  const disputedRef = useRef(disputed);
  disputedRef.current = disputed;
  // One automatic reread per disagreement. Only a page that agrees with a newer dashboard restores it.
  const rereadUsedRef = useRef(false);
  const loadedRef = useRef<Loaded | null>(null);
  const dashboardRef = useRef(dashboard);
  const moreRef = useRef<AbortController | null>(null);
  loadedRef.current = loaded;
  dashboardRef.current = dashboard;

  useEffect(() => {
    if (trimmed === search) return;
    // Clearing a search should feel instant; typing waits for a pause.
    const timer = setTimeout(() => setSearch(trimmed), trimmed ? SEARCH_DELAY_MS : 0);
    return () => clearTimeout(timer);
  }, [search, trimmed]);

  const key = listKey(filter, search);

  const dispute = useCallback((source: ExpenseDashboardResponse) => {
    setDisputed(source);
    if (rereadUsedRef.current) return setError(DISPUTED_MESSAGE);
    rereadUsedRef.current = true;
    outdatedRef.current();
  }, []);

  useEffect(() => {
    if (!dashboard || paused) return;
    moreRef.current?.abort();
    moreRef.current = null;
    setLoadingMore(false);
    const previous = loadedRef.current;
    // Rows the person already had open for this filter and search.
    const opened = previous?.key === key ? previous.rows.length : 0;
    if (filter === "all" && !search && (opened <= dashboard.expenses.length || !dashboard.next_cursor)) {
      setLoaded({ key, source: dashboard, rows: dashboard.expenses, nextCursor: dashboard.next_cursor });
      setUpdating(false);
      setError(disputedRef.current === dashboard ? DISPUTED_MESSAGE : null);
      return;
    }

    const wanted = Math.max(opened, EXPENSE_PAGE_SIZE);
    const controller = new AbortController();
    setUpdating(true);
    setError(null);
    void (async () => {
      try {
        let rows: ExpenseListItem[] = [];
        let cursor: string | null = null;
        let added = 0;
        do {
          const page = await getExpensesDashboard(tripId, {
            signal: controller.signal,
            filter,
            q: search,
            cursor,
            limit: Math.min(EXPENSE_MAX_PAGE, Math.max(EXPENSE_PAGE_SIZE, wanted - rows.length)),
          });
          if (controller.signal.aborted) return;
          pageRef.current(page.expenses);
          if (contradicts(page, dashboard)) return dispute(dashboard);
          const before = rows.length;
          rows = mergeRows(rows, page.expenses);
          added = rows.length - before;
          cursor = page.next_cursor;
          // A page with no new rows cannot fill the window; stop rather than read the same page again.
        } while (cursor && added > 0 && rows.length < wanted);
        setLoaded({ key, source: dashboard, rows, nextCursor: cursor });
        // Another filter can agree with a dashboard that is known to be outdated.
        if (disputedRef.current === dashboard) setError(DISPUTED_MESSAGE);
        else rereadUsedRef.current = false;
      } catch (err) {
        if (controller.signal.aborted) return;
        checkRef.current(err);
        setError("Could not load these expenses.");
      } finally {
        if (!controller.signal.aborted) setUpdating(false);
      }
    })();
    return () => controller.abort();
  }, [dashboard, dispute, filter, key, paused, search, tripId]);

  useEffect(() => () => moreRef.current?.abort(), []);

  const loadMore = useCallback(() => {
    const current = loadedRef.current;
    // A page read against an older dashboard would be dropped by the pending reload anyway.
    if (!current?.nextCursor || current.key !== key || current.source !== dashboardRef.current || moreRef.current) {
      return;
    }
    const controller = new AbortController();
    moreRef.current = controller;
    setLoadingMore(true);
    setError(null);
    void getExpensesDashboard(tripId, {
      signal: controller.signal, filter, q: search, cursor: current.nextCursor,
    }).then((page) => {
      if (controller.signal.aborted) return;
      pageRef.current(page.expenses);
      if (contradicts(page, current.source)) return dispute(current.source);
      rereadUsedRef.current = false;
      setLoaded((latest) => latest && latest.key === current.key && latest.source === current.source
        ? { ...latest, rows: mergeRows(latest.rows, page.expenses), nextCursor: page.next_cursor }
        : latest);
    }, (err: unknown) => {
      if (controller.signal.aborted) return;
      checkRef.current(err);
      setError("Could not load more expenses.");
    }).finally(() => {
      if (moreRef.current === controller) moreRef.current = null;
      if (!controller.signal.aborted) setLoadingMore(false);
    });
  }, [dispute, filter, key, search, tripId]);

  const retry = useCallback(() => {
    setError(null);
    // Only "show more" can continue from here. Otherwise the details are as old as the failed page.
    const current = loadedRef.current;
    if (current?.key === key && current.source === dashboard && disputedRef.current !== dashboard) loadMore();
    else outdatedRef.current();
  }, [dashboard, key, loadMore]);

  const current = !paused && loaded?.key === key ? loaded : null;
  // Rows read for an older dashboard stay visible, but count as updating until they are reloaded,
  // so callers never pick a fallback selection from them.
  const fresh = current !== null && current.source === dashboard && disputed !== dashboard;
  return {
    rows: (paused ? null : current ?? loaded)?.rows ?? dashboard?.expenses ?? [],
    hasMore: fresh && !updating && !!current.nextCursor,
    // A search still waiting for the typing pause counts as updating, so "no matches" never flashes.
    updating: updating || !fresh || trimmed !== search,
    loadingMore,
    error,
    loadMore,
    retry,
  };
}
