"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from "react";

import type {
  Notification,
  TerminalTripInvitationStatus,
  TripInvitationStatus,
} from "@/features/notifications/domain/types";
import {
  bffMarkAllRead,
  bffMarkRead,
  bffNotification,
  bffNotificationsList,
  bffUnreadCount,
} from "@/features/notifications/infrastructure/notifications-api";
import { getApiErrorStatus } from "@/shared/http/api-errors";
import { readFailure, type ReadFailure } from "@/shared/http/read-failure";
import { wsManager } from "@/features/realtime/infrastructure/ws-manager";
import type { WsMessage } from "@/features/realtime/domain/types";

// -------- State --------

type NotificationsState = {
  unreadCount: number;
  unreadCountHydrated: boolean;
  pendingReconcile: "none" | "count_only" | "snapshot_on_open";
  notifications: Notification[];
  hasMore: boolean;
  cursor: string | null;
  loadedMore: boolean;
  isListLoaded: boolean;
  isLoading: boolean;
  listError: { reason: ReadFailure; more: boolean } | null;
  /** IDs optimistically marked read by THIS tab — used to avoid double-decrement
   *  when the WS echo arrives back for our own mark-read action. */
  optimisticReadIds: string[];
  /** Terminal invitation states observed or confirmed during this provider
   *  lifetime. They prevent an older PENDING REST/WS snapshot from restoring
   *  invitation actions after the server has accepted a mutation. */
  confirmedInvitationStatuses: Partial<
    Record<string, TerminalTripInvitationStatus>
  >;
};

const initialState: NotificationsState = {
  unreadCount: 0,
  unreadCountHydrated: false,
  pendingReconcile: "none",
  notifications: [],
  hasMore: false,
  cursor: null,
  loadedMore: false,
  isListLoaded: false,
  isLoading: false,
  listError: null,
  optimisticReadIds: [],
  confirmedInvitationStatuses: {},
};

// -------- Actions --------

type Action =
  | { type: "SET_UNREAD_COUNT"; count: number }
  | { type: "LOAD_STARTED" }
  | { type: "LOAD_FAILED"; reason: ReadFailure; more: boolean }
  | { type: "NOTIFICATIONS_LOADED"; notifications: Notification[]; nextCursor: string | null }
  | { type: "MORE_LOADED"; notifications: Notification[]; nextCursor: string | null }
  | { type: "NOTIFICATION_RECEIVED"; notification: Notification }
  | { type: "NOTIFICATION_READ_SYNC"; notificationIds: string[] }
  | { type: "NOTIFICATION_READ_ALL_SYNC" }
  | { type: "MARK_READ"; notificationId: string }
  | { type: "MARK_ALL_READ" }
  | { type: "MARK_READ_ROLLBACK"; notificationId: string }
  | { type: "MARK_ALL_READ_RECONCILE" }
  | { type: "RECONCILE_APPLIED"; count: number; notifications: Notification[]; nextCursor: string | null }
  | {
      type: "CONFIRM_INVITATION_STATUS";
      notificationId: string;
      status: TerminalTripInvitationStatus;
    };

// -------- Helpers --------

function upsertNotification(
  list: Notification[],
  incoming: Notification,
): Notification[] {
  const idx = list.findIndex((n) => n.id === incoming.id);
  if (idx >= 0) {
    const updated = [...list];
    updated[idx] = incoming;
    return updated;
  }
  // Insert in correct position (newest first)
  const insertIdx = list.findIndex(
    (n) => new Date(n.created_at) < new Date(incoming.created_at),
  );
  if (insertIdx === -1) return [...list, incoming];
  const result = [...list];
  result.splice(insertIdx, 0, incoming);
  return result;
}

function upsertMany(
  list: Notification[],
  incoming: Notification[],
): Notification[] {
  let result = list;
  for (const n of incoming) {
    result = upsertNotification(result, n);
  }
  return result;
}

function getInvitationStatus(
  notification: Notification,
): TripInvitationStatus | null {
  if (notification.notification_type !== "TRIP_INVITATION") return null;

  const payload: unknown = notification.payload;
  if (
    typeof payload !== "object" ||
    payload === null ||
    Array.isArray(payload)
  ) {
    return null;
  }

  const status = (payload as Record<string, unknown>).invitation_status;
  return status === "PENDING" ||
    status === "ACCEPTED" ||
    status === "DECLINED" ||
    status === "CANCELLED"
    ? status
    : null;
}

function getTerminalInvitationStatus(
  notification: Notification,
): TerminalTripInvitationStatus | null {
  const status = getInvitationStatus(notification);
  return status && status !== "PENDING" ? status : null;
}

function collectConfirmedInvitationStatuses(
  current: NotificationsState["confirmedInvitationStatuses"],
  notifications: Notification[],
): NotificationsState["confirmedInvitationStatuses"] {
  let result = current;

  for (const notification of notifications) {
    const status = getTerminalInvitationStatus(notification);
    if (!status || result[notification.id]) continue;

    if (result === current) result = { ...current };
    result[notification.id] = status;
  }

  return result;
}

function applyConfirmedInvitationStatus(
  notification: Notification,
  confirmedStatuses: NotificationsState["confirmedInvitationStatuses"],
): Notification {
  if (notification.notification_type !== "TRIP_INVITATION") {
    return notification;
  }

  const confirmedStatus = confirmedStatuses[notification.id];
  const incomingStatus = getInvitationStatus(notification);

  if (!confirmedStatus || !incomingStatus || incomingStatus === confirmedStatus) {
    return notification;
  }

  return {
    ...notification,
    payload: {
      ...notification.payload,
      invitation_status: confirmedStatus,
    },
  };
}

function reconcileIncomingNotifications(
  currentStatuses: NotificationsState["confirmedInvitationStatuses"],
  notifications: Notification[],
) {
  const confirmedInvitationStatuses = collectConfirmedInvitationStatuses(
    currentStatuses,
    notifications,
  );
  return {
    confirmedInvitationStatuses,
    notifications: notifications.map((notification) =>
      applyConfirmedInvitationStatus(
        notification,
        confirmedInvitationStatuses,
      ),
    ),
  };
}

function mergePendingReconcile(
  current: NotificationsState["pendingReconcile"],
  requested: NotificationsState["pendingReconcile"],
): NotificationsState["pendingReconcile"] {
  if (current === "snapshot_on_open" || requested === "none") {
    return current;
  }
  return requested;
}

// -------- Reducer --------

function reducer(state: NotificationsState, action: Action): NotificationsState {
  // A hard denial requires a fresh authenticated mount. Neither a delayed
  // mark-all snapshot nor a socket event can reauthorize these rows.
  if (state.listError?.reason === "unavailable") return state;

  switch (action.type) {
    case "SET_UNREAD_COUNT":
      return {
        ...state,
        unreadCount: action.count,
        unreadCountHydrated: true,
        pendingReconcile:
          state.pendingReconcile === "count_only" ? "none" : state.pendingReconcile,
      };

    case "LOAD_STARTED":
      return { ...state, isLoading: true, listError: null };

    case "LOAD_FAILED":
      return {
        ...(action.reason === "unavailable" ? initialState : state),
        isLoading: false,
        listError: { reason: action.reason, more: action.more },
      };

    case "NOTIFICATIONS_LOADED":
    case "MORE_LOADED": {
      const reconciled = reconcileIncomingNotifications(
        state.confirmedInvitationStatuses,
        action.notifications,
      );
      // A refresh that reaches our cached pages must not rewind pagination.
      const keepTail = action.type === "NOTIFICATIONS_LOADED" && state.loadedMore &&
        action.nextCursor !== null && state.notifications.some(
          (row) => row.id === action.notifications.at(-1)?.id,
        );
      const cursor = keepTail ? state.cursor : action.nextCursor;
      return {
        ...state,
        notifications: upsertMany(state.notifications, reconciled.notifications),
        confirmedInvitationStatuses: reconciled.confirmedInvitationStatuses,
        loadedMore: keepTail || action.type === "MORE_LOADED",
        hasMore: cursor !== null,
        cursor,
        isListLoaded: true,
        isLoading: false,
      };
    }

    case "NOTIFICATION_RECEIVED": {
      const reconciled = reconcileIncomingNotifications(
        state.confirmedInvitationStatuses,
        [action.notification],
      );
      const incomingNotification = reconciled.notifications[0];
      const exists = state.notifications.some(
        (notification) => notification.id === incomingNotification.id,
      );
      const notifications = upsertNotification(
        state.notifications,
        incomingNotification,
      );

      if (!state.unreadCountHydrated) {
        return {
          ...state,
          notifications,
          confirmedInvitationStatuses:
            reconciled.confirmedInvitationStatuses,
          pendingReconcile: mergePendingReconcile(
            state.pendingReconcile,
            "count_only",
          ),
        };
      }

      return {
        ...state,
        notifications,
        confirmedInvitationStatuses:
          reconciled.confirmedInvitationStatuses,
        unreadCount: exists ? state.unreadCount : state.unreadCount + 1,
      };
    }

    case "NOTIFICATION_READ_SYNC": {
      const ids = new Set(action.notificationIds);

      // Update local list items if present
      const notifications = state.notifications.map((n) => {
        if (ids.has(n.id) && !n.is_read) {
          return { ...n, is_read: true };
        }
        return n;
      });

      // Separate IDs into "ours" (optimistic, already decremented) vs "theirs" (from other tabs/devices)
      const remainingOptimistic: string[] = [];
      let externalReadCount = 0;
      for (const id of action.notificationIds) {
        if (state.optimisticReadIds.includes(id)) {
          // This is the WS echo for our own optimistic mark-read — don't decrement again
          // Remove from optimistic set (consumed)
          remainingOptimistic.push(id);
        } else {
          // From another tab/device — always decrement, even if item isn't in local list
          externalReadCount += 1;
        }
      }

      const optimisticReadIds = state.optimisticReadIds.filter(
        (id) => !remainingOptimistic.includes(id),
      );

      if (!state.unreadCountHydrated) {
        return {
          ...state,
          notifications,
          optimisticReadIds,
          pendingReconcile: mergePendingReconcile(
            state.pendingReconcile,
            "count_only",
          ),
        };
      }

      return {
        ...state,
        notifications,
        optimisticReadIds,
        unreadCount: Math.max(0, state.unreadCount - externalReadCount),
      };
    }

    case "NOTIFICATION_READ_ALL_SYNC": {
      const notifications = state.notifications.map((n) =>
        n.is_read ? n : { ...n, is_read: true },
      );

      if (!state.unreadCountHydrated) {
        return {
          ...state,
          notifications,
          pendingReconcile: mergePendingReconcile(
            state.pendingReconcile,
            "count_only",
          ),
        };
      }

      return { ...state, notifications, unreadCount: 0 };
    }

    case "MARK_READ": {
      const notification = state.notifications.find((n) => n.id === action.notificationId);
      if (!notification || notification.is_read) return state;

      return {
        ...state,
        notifications: state.notifications.map((n) =>
          n.id === action.notificationId ? { ...n, is_read: true } : n,
        ),
        unreadCount: Math.max(0, state.unreadCount - 1),
        optimisticReadIds: [...state.optimisticReadIds, action.notificationId],
      };
    }

    case "MARK_ALL_READ":
      return {
        ...state,
        notifications: state.notifications.map((n) =>
          n.is_read ? n : { ...n, is_read: true },
        ),
        unreadCount: 0,
        optimisticReadIds: [],
      };

    case "MARK_READ_ROLLBACK": {
      return {
        ...state,
        notifications: state.notifications.map((n) =>
          n.id === action.notificationId ? { ...n, is_read: false } : n,
        ),
        unreadCount: state.unreadCount + 1,
        optimisticReadIds: state.optimisticReadIds.filter((id) => id !== action.notificationId),
      };
    }

    case "MARK_ALL_READ_RECONCILE":
      return {
        ...state,
        pendingReconcile: "snapshot_on_open",
      };

    case "RECONCILE_APPLIED": {
      const reconciled = reconcileIncomingNotifications(
        state.confirmedInvitationStatuses,
        action.notifications,
      );
      return {
        ...state,
        unreadCount: action.count,
        unreadCountHydrated: true,
        pendingReconcile: "none",
        listError: null,
        notifications: reconciled.notifications,
        confirmedInvitationStatuses:
          reconciled.confirmedInvitationStatuses,
        hasMore: action.nextCursor !== null,
        cursor: action.nextCursor,
        loadedMore: false,
        isListLoaded: true,
        isLoading: false,
        optimisticReadIds: [],
      };
    }

    case "CONFIRM_INVITATION_STATUS": {
      const status =
        state.confirmedInvitationStatuses[action.notificationId] ??
        action.status;
      const confirmedInvitationStatuses = {
        ...state.confirmedInvitationStatuses,
        [action.notificationId]: status,
      };

      return {
        ...state,
        confirmedInvitationStatuses,
        notifications: state.notifications.map((notification) =>
          applyConfirmedInvitationStatus(
            notification,
            confirmedInvitationStatuses,
          ),
        ),
      };
    }
  }
}

// -------- Context --------

type NotificationsContextValue = {
  unreadCount: number;
  notifications: Notification[];
  isLoading: boolean;
  listError: { reason: ReadFailure; more: boolean } | null;
  hasMore: boolean;
  isListLoaded: boolean;
  fetchNotifications: () => Promise<void>;
  loadMore: () => Promise<void>;
  markRead: (id: string) => Promise<void>;
  markAllRead: () => Promise<void>;
  confirmTripInvitationStatus: (
    notificationId: string,
    status: TerminalTripInvitationStatus,
  ) => void;
  /** Re-reads one invitation notification after a response conflict. Resolves
   *  to the server's answered status, or null when it cannot be confirmed. */
  syncTripInvitationStatus: (
    notificationId: string,
  ) => Promise<TerminalTripInvitationStatus | null>;
};

const NotificationsContext = createContext<NotificationsContextValue | null>(null);

export function NotificationsProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(reducer, initialState);

  const unavailable = state.listError?.reason === "unavailable";
  const [countAttempt, setCountAttempt] = useState(0);
  const retryCountOnOpen = useRef(false);

  useEffect(() => {
    if (unavailable) return;
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout>;
    const MAX_RETRIES = 3;

    async function hydrate(attempt = 0) {
      try {
        const data = await bffUnreadCount();
        if (cancelled) return;
        dispatch({ type: "SET_UNREAD_COUNT", count: data.unread_count });
      } catch (error) {
        if (cancelled) return;
        if (countAttempt || attempt >= MAX_RETRIES || getApiErrorStatus(error) === 401 ||
          readFailure(error) !== "temporary") {
          retryCountOnOpen.current = true;
          return;
        }
        const delay = Math.min(2000 * 2 ** attempt, 10_000);
        retryTimer = setTimeout(() => {
          if (!cancelled) void hydrate(attempt + 1);
        }, delay);
      }
    }

    void hydrate();
    return () => {
      cancelled = true;
      clearTimeout(retryTimer);
    };
  }, [countAttempt, unavailable]);

  // Reconcile if WS events arrived before hydration
  useEffect(() => {
    if (!state.unreadCountHydrated || state.pendingReconcile !== "count_only") return;

    let cancelled = false;

    async function reconcile() {
      try {
        const data = await bffUnreadCount();
        if (cancelled) return;
        dispatch({ type: "SET_UNREAD_COUNT", count: data.unread_count });
      } catch {
        // Best-effort
      }
    }

    void reconcile();
    return () => { cancelled = true; };
  }, [state.unreadCountHydrated, state.pendingReconcile]);

  // Counts socket events and finished local mark-read requests that change the
  // unread count, so a count read that overlaps one can be recognised as stale.
  const countEvents = useRef(0);
  const pendingMarks = useRef(0);
  const afterMarks = useRef<(() => void) | null>(null);
  const trackMark = useCallback(async (request: () => Promise<void>) => {
    pendingMarks.current += 1;
    try {
      await request();
    } finally {
      pendingMarks.current -= 1;
      countEvents.current += 1;
      if (pendingMarks.current === 0) {
        const next = afterMarks.current;
        afterMarks.current = null;
        next?.();
      }
    }
  }, []);

  // Notification events sent while the socket was down never arrive. Re-read
  // the count after a recovery so the badge does not drift until a reload.
  useEffect(() => {
    if (unavailable) return;
    let cancelled = false;
    let latest = 0;
    let previous = wsManager.getStatus();
    const MAX_READS = 3;
    const readCount = (attempt: number) => {
      const request = ++latest;
      const seen = countEvents.current;
      bffUnreadCount().then(
        (data) => {
          if (cancelled || request !== latest) return;
          if (pendingMarks.current > 0) {
            // The server may not have applied a local mark yet. Read once it has.
            afterMarks.current = () => {
              if (!cancelled) readCount(attempt);
            };
          } else if (seen === countEvents.current) {
            dispatch({ type: "SET_UNREAD_COUNT", count: data.unread_count });
          } else if (attempt + 1 < MAX_READS) {
            // A live event or local mark raced this read; it may predate it.
            readCount(attempt + 1);
          } else {
            retryCountOnOpen.current = true;
          }
        },
        () => {
          // Opening the list re-reads the count instead.
          if (!cancelled) retryCountOnOpen.current = true;
        },
      );
    };
    const unsubscribe = wsManager.onStatusChange((status) => {
      const recovered = status === "connected" && previous === "reconnecting";
      previous = status;
      if (recovered) readCount(0);
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [unavailable]);

  // Subscribe to WS notifications
  useEffect(() => {
    return wsManager.on("notification", (data: WsMessage) => {
      const event = data.event as string | undefined;
      if (!event) return;
      countEvents.current += 1;

      switch (event) {
        case "created": {
          const notification = data.notification;
          if (!notification || typeof notification !== "object") return;
          dispatch({
            type: "NOTIFICATION_RECEIVED",
            notification: notification as Notification,
          });
          break;
        }
        case "read": {
          const ids = data.notification_ids;
          if (!Array.isArray(ids)) return;
          dispatch({
            type: "NOTIFICATION_READ_SYNC",
            notificationIds: ids as string[],
          });
          break;
        }
        case "read_all":
          dispatch({ type: "NOTIFICATION_READ_ALL_SYNC" });
          break;
      }
    });
  }, []);

  const activeList = useRef<AbortController | null>(null);
  useEffect(() => () => activeList.current?.abort(), []);

  const { isLoading, cursor, hasMore, pendingReconcile } = state;
  const readList = useCallback(async (more: boolean) => {
    if (activeList.current || isLoading || unavailable) return;
    if (!more && retryCountOnOpen.current && pendingReconcile !== "snapshot_on_open") {
      retryCountOnOpen.current = false;
      setCountAttempt((value) => value + 1);
    }
    if (more && (!hasMore || !cursor)) return;
    const controller = new AbortController();
    activeList.current = controller;
    const { signal } = controller;
    dispatch({ type: "LOAD_STARTED" });
    try {
      if (!more && pendingReconcile === "snapshot_on_open") {
        const [countData, listData] = await Promise.all([
          bffUnreadCount(),
          bffNotificationsList(undefined, signal),
        ]);
        if (signal.aborted) return;
        dispatch({
          type: "RECONCILE_APPLIED",
          count: countData.unread_count,
          notifications: listData.results,
          nextCursor: listData.next_cursor,
        });
      } else {
        const data = await bffNotificationsList(more ? cursor ?? undefined : undefined, signal);
        if (signal.aborted) return;
        dispatch({
          type: more ? "MORE_LOADED" : "NOTIFICATIONS_LOADED",
          notifications: data.results,
          nextCursor: data.next_cursor,
        });
      }
    } catch (error) {
      if (!signal.aborted) dispatch({ type: "LOAD_FAILED", reason: readFailure(error), more });
    } finally {
      if (activeList.current === controller) activeList.current = null;
    }
  }, [cursor, hasMore, isLoading, pendingReconcile, unavailable]);

  const fetchNotifications = useCallback(() => readList(false), [readList]);
  const loadMore = useCallback(() => readList(true), [readList]);

  const markRead = useCallback((id: string) => trackMark(async () => {
    dispatch({ type: "MARK_READ", notificationId: id });
    try {
      await bffMarkRead(id);
    } catch {
      dispatch({ type: "MARK_READ_ROLLBACK", notificationId: id });
    }
  }), [trackMark]);

  const markAllRead = useCallback(() => trackMark(async () => {
    dispatch({ type: "MARK_ALL_READ" });
    try {
      await bffMarkAllRead();
    } catch {
      // Refetch to get accurate state
      try {
        const [countData, listData] = await Promise.all([
          bffUnreadCount(),
          bffNotificationsList(),
        ]);
        dispatch({
          type: "RECONCILE_APPLIED",
          count: countData.unread_count,
          notifications: listData.results,
          nextCursor: listData.next_cursor,
        });
      } catch {
        // Double failure — flag for reconcile on next opportunity
        dispatch({ type: "MARK_ALL_READ_RECONCILE" });
      }
    }
  }), [trackMark]);

  const confirmTripInvitationStatus = useCallback(
    (
      notificationId: string,
      status: TerminalTripInvitationStatus,
    ) => {
      dispatch({
        type: "CONFIRM_INVITATION_STATUS",
        notificationId,
        status,
      });
    },
    [],
  );

  const syncTripInvitationStatus = useCallback(
    async (notificationId: string) => {
      let notification: Notification;
      try {
        notification = await bffNotification(notificationId);
      } catch {
        return null;
      }
      // Only an answered status is recorded. PENDING or a neutral payload
      // leaves the row actionable, and read state is left to the read events.
      const status =
        notification.id === notificationId
          ? getTerminalInvitationStatus(notification)
          : null;
      if (status) {
        dispatch({ type: "CONFIRM_INVITATION_STATUS", notificationId, status });
      }
      return status;
    },
    [],
  );

  const value = useMemo(
    () => ({
      unreadCount: state.unreadCount,
      notifications: state.notifications,
      isLoading: state.isLoading,
      listError: state.listError,
      hasMore: state.hasMore,
      isListLoaded: state.isListLoaded,
      fetchNotifications,
      loadMore,
      markRead,
      markAllRead,
      confirmTripInvitationStatus,
      syncTripInvitationStatus,
    }),
    [state.unreadCount, state.notifications, state.isLoading, state.listError, state.hasMore, state.isListLoaded, fetchNotifications, loadMore, markRead, markAllRead, confirmTripInvitationStatus, syncTripInvitationStatus],
  );

  return (
    <NotificationsContext.Provider value={value}>
      {children}
    </NotificationsContext.Provider>
  );
}

export function useNotifications(): NotificationsContextValue {
  const ctx = useContext(NotificationsContext);
  if (!ctx) {
    throw new Error("useNotifications must be used within NotificationsProvider");
  }
  return ctx;
}
