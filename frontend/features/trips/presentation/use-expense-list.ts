"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type {
  ExpenseDashboardResponse,
  ExpenseListFilter,
  ExpenseListItem,
} from "@/features/trips/domain/expenses-types";
import { nextReadOrder } from "@/features/trips/application/trip-tab-read";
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
  /** The rows failed to load or showed that writing is not allowed. Holds until later reads settle it. */
  noActions: boolean;
  /** When the rows were last in doubt. Details read before this are not confirmed. */
  doubtedAt: number;
  /** The rows are older than something already seen. Asks for a reread, or leaves it to the retry. */
  dispute: (reread: boolean) => void;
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

/** Why the rows may be outdated. It holds under every filter until later reads confirm them. */
type Doubt = {
  open: boolean;
  /** Only a dashboard read that started after this can settle it. */
  after: number;
  /** Details read before this need another read. */
  raisedAt: number;
  /** A read failed, or a page showed lost permission or a finalized settlement. */
  noActions: boolean;
  key: string;
  message: string;
};

/**
 * The dashboard read carries the newest page. Filters, searches and "show more"
 * read further pages from the same endpoint, and a dashboard refresh reloads
 * as many rows as the person had open so their place in the list holds.
 */
export function useExpenseList({
  tripId,
  dashboard,
  readAt = 0,
  reading,
  filter,
  query,
  paused = false,
  onPage,
  onOutdated,
}: {
  tripId: string;
  dashboard: ExpenseDashboardResponse | null;
  /** When the dashboard read started. It moves on even if the answer is the same object. */
  readAt?: number;
  /** The dashboard is being read. */
  reading: boolean;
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
  const answeredRef = useRef(onPage);
  answeredRef.current = onPage;
  const outdatedRef = useRef(onOutdated);
  outdatedRef.current = onOutdated;
  const trimmed = query.trim();
  const [search, setSearch] = useState(trimmed);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [updating, setUpdating] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [doubt, setDoubt] = useState<Doubt | null>(null);
  const doubtRef = useRef(doubt);
  // One automatic reread per disagreement. Only a page that agrees with a newer dashboard restores it.
  const rereadUsedRef = useRef(false);
  const loadedRef = useRef<Loaded | null>(null);
  const dashboardRef = useRef(dashboard);
  const pageRef = useRef<{
    controller: AbortController; tripId: string; key: string; dashboard: ExpenseDashboardResponse; readAt: number;
  } | null>(null);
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
  const keyRef = useRef(key);
  keyRef.current = key;

  const raise = useCallback((message: string, after: number, noActions: boolean) => {
    const earlier = doubtRef.current?.open ? doubtRef.current : null;
    doubtRef.current = {
      open: true, after: Math.max(earlier?.after ?? 0, after), raisedAt: nextReadOrder(),
      noActions: noActions || !!earlier?.noActions, key: keyRef.current, message,
    };
    setDoubt(doubtRef.current);
    setMoreError(null);
  }, []);
  const dispute = useCallback((reread: boolean, noActions = false) => {
    raise(DISPUTED_MESSAGE, nextReadOrder(), noActions);
    if (reread) outdatedRef.current();
  }, [raise]);
  const disagree = useCallback((page: ExpenseDashboardResponse) => {
    const first = !rereadUsedRef.current;
    rereadUsedRef.current = true;
    dispute(first, !page.permissions.can_manage_expenses || page.settlement?.status === "FINALIZED");
  }, [dispute]);
  /** Rows from a dashboard read that started late enough settle the doubt. */
  const settle = useCallback((from: number) => {
    const current = doubtRef.current;
    if (!current?.open) return true;
    if (from <= current.after) return false;
    doubtRef.current = { ...current, open: false };
    setDoubt(doubtRef.current);
    return true;
  }, []);

  useEffect(() => {
    if (!dashboard || paused) return;
    const page = pageRef.current;
    const doubted = doubtRef.current;
    // An unchanged dashboard needs no other page, unless the rows are in doubt and this read is newer.
    if (page?.tripId === tripId && page.key === key && page.dashboard === dashboard &&
      (!doubted?.open || readAt <= doubted.after || page.readAt === readAt)) return;
    page?.controller.abort();
    moreRef.current?.abort();
    moreRef.current = null;
    setLoadingMore(false);
    setMoreError(null);
    const controller = new AbortController();
    pageRef.current = { controller, tripId, key, dashboard, readAt };
    const previous = loadedRef.current;
    // Rows the person already had open for this filter and search.
    const opened = previous?.key === key ? previous.rows.length : 0;
    if (filter === "all" && !search && (opened <= dashboard.expenses.length || !dashboard.next_cursor)) {
      setLoaded({ key, source: dashboard, rows: dashboard.expenses, nextCursor: dashboard.next_cursor });
      setUpdating(false);
      settle(readAt);
      return;
    }

    const wanted = Math.max(opened, EXPENSE_PAGE_SIZE);
    setUpdating(true);
    void (async () => {
      try {
        let rows: ExpenseListItem[] = [];
        let cursor: string | null = null;
        let added = 0;
        do {
          const answer = await getExpensesDashboard(tripId, {
            signal: controller.signal,
            filter,
            q: search,
            cursor,
            limit: Math.min(EXPENSE_MAX_PAGE, Math.max(EXPENSE_PAGE_SIZE, wanted - rows.length)),
          });
          if (controller.signal.aborted) return;
          answeredRef.current(answer.expenses);
          if (contradicts(answer, dashboard)) return disagree(answer);
          const before = rows.length;
          rows = mergeRows(rows, answer.expenses);
          added = rows.length - before;
          cursor = answer.next_cursor;
          // A page with no new rows cannot fill the window; stop rather than read the same page again.
        } while (cursor && added > 0 && rows.length < wanted);
        setLoaded({ key, source: dashboard, rows, nextCursor: cursor });
        if (settle(readAt)) rereadUsedRef.current = false;
      } catch (err) {
        if (controller.signal.aborted) return;
        checkRef.current(err);
        raise("Could not load these expenses.", readAt, true);
      } finally {
        if (!controller.signal.aborted) setUpdating(false);
      }
    })();
  }, [dashboard, disagree, filter, key, paused, raise, readAt, search, settle, tripId]);

  useEffect(() => () => {
    pageRef.current?.controller.abort();
    pageRef.current = null;
    moreRef.current?.abort();
    moreRef.current = null;
  }, []);

  const loadMore = useCallback(() => {
    const current = loadedRef.current;
    // A page read against an older dashboard would be dropped by the pending reload anyway.
    if (!current?.nextCursor || current.key !== key || current.source !== dashboardRef.current || moreRef.current ||
      doubtRef.current?.open) {
      return;
    }
    const controller = new AbortController();
    moreRef.current = controller;
    setLoadingMore(true);
    setMoreError(null);
    void getExpensesDashboard(tripId, {
      signal: controller.signal, filter, q: search, cursor: current.nextCursor,
    }).then((page) => {
      if (controller.signal.aborted) return;
      answeredRef.current(page.expenses);
      if (contradicts(page, current.source)) return disagree(page);
      rereadUsedRef.current = false;
      setLoaded((latest) => latest && latest.key === current.key && latest.source === current.source
        ? { ...latest, rows: mergeRows(latest.rows, page.expenses), nextCursor: page.next_cursor }
        : latest);
    }, (err: unknown) => {
      if (controller.signal.aborted) return;
      checkRef.current(err);
      // The rows on screen are still current, so this does not cast doubt on them.
      setMoreError("Could not load more expenses.");
    }).finally(() => {
      if (moreRef.current === controller) moreRef.current = null;
      if (!controller.signal.aborted) setLoadingMore(false);
    });
  }, [disagree, filter, key, search, tripId]);

  const retry = useCallback(() => {
    if (doubtRef.current?.open) outdatedRef.current();
    else loadMore();
  }, [loadMore]);

  const current = !paused && loaded?.key === key ? loaded : null;
  // Rows read for an older dashboard stay visible, but count as updating until they are reloaded,
  // so callers never pick a fallback selection from them.
  const fresh = current !== null && current.source === dashboard && !doubt?.open;
  // Doubt either has a read running that can settle it, or offers the retry.
  const doubtMessage = !doubt?.open || updating || reading ? null
    : doubt.key === key ? doubt.message : DISPUTED_MESSAGE;
  return {
    rows: (paused ? null : current ?? loaded)?.rows ?? dashboard?.expenses ?? [],
    hasMore: fresh && !updating && !!current.nextCursor,
    // A search still waiting for the typing pause counts as updating, so "no matches" never flashes.
    updating: updating || !fresh || trimmed !== search,
    loadingMore,
    error: doubtMessage ?? moreError,
    noActions: !!doubt?.open && doubt.noActions,
    doubtedAt: doubt?.raisedAt ?? 0,
    dispute,
    loadMore,
    retry,
  };
}
