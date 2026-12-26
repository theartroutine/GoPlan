"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  type ReactNode,
} from "react";
import axios from "axios";

import type { AuthAction, AuthState, AuthUser, BffAuthResponse, SessionRetry } from "@/features/auth/domain/types";
import { isTemporary, planRetry, retryAfterMs } from "@/features/auth/application/session-retry";
import { bindOfflineAccount, clearOfflineAccount } from "@/shared/offline/session";
import { disablePush, syncPush } from "@/features/notifications/application/web-push";
import { tokenManager } from "@/features/auth/infrastructure/token-manager";
import { bffLogout, bffMe } from "@/features/auth/infrastructure/auth-api";
import {
  broadcastLogout,
  broadcastProfileCompleted,
  onAuthMessage,
} from "@/features/auth/infrastructure/auth-channel";

const initialState: AuthState = {
  user: null,
  status: "idle",
  retry: null,
};

const BOOTSTRAP_REQUEST_TIMEOUT_MS = 4_000;
const BOOTSTRAP_RETRY_DELAYS_MS = [150, 400];
const SOFT_AUTH_ERROR_CODE = "refresh_auth_soft_failed";

class AuthBootstrapTimeoutError extends Error {
  constructor() {
    super("Auth bootstrap timed out.");
    this.name = "AuthBootstrapTimeoutError";
  }
}

/** A reconnect can end an offline wait, but never starts a separate check. */
function sleep(ms: number, signal?: AbortSignal, canWake?: () => boolean): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function online() {
      if (navigator.onLine && canWake?.()) done();
    }
    function done() {
      clearTimeout(timer);
      if (canWake) window.removeEventListener("online", online);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    if (canWake) window.addEventListener("online", online);
    signal?.addEventListener("abort", done);
    if (signal?.aborted) done();
  });
}

function reconnectGuard(error: unknown) {
  if (!axios.isAxiosError(error) || error.response || error.code !== "ERR_NETWORK" || navigator.onLine !== false) {
    return;
  }
  const version = tokenManager.version();
  const token = tokenManager.get();
  return () => version === tokenManager.version() && token === tokenManager.get();
}

function isQuickRetryError(error: unknown): boolean {
  if (!axios.isAxiosError(error)) {
    return true;
  }

  const status = error.response?.status;
  if (typeof status !== "number") {
    return true;
  }

  if (status === 401) {
    const payload = error.response?.data;
    if (typeof payload === "object" && payload !== null && !Array.isArray(payload)) {
      const code = (payload as { code?: unknown }).code;
      return code === SOFT_AUTH_ERROR_CODE;
    }
    return false;
  }

  // A throttle or a named deadline needs a real wait, never a quick retry.
  return status >= 500 && retryAfterMs(error) === null;
}

function resolveAuthStatus(user: AuthUser): "authenticated" | "pending_profile" {
  return user.requires_profile_setup ? "pending_profile" : "authenticated";
}

function bffMeWithTimeout(parentSignal: AbortSignal): Promise<BffAuthResponse> {
  return new Promise((resolve, reject) => {
    if (parentSignal.aborted) {
      reject(parentSignal.reason);
      return;
    }

    const controller = new AbortController();
    let settled = false;

    const cleanup = () => {
      clearTimeout(timeoutId);
      parentSignal.removeEventListener("abort", handleParentAbort);
    };

    const settle = (callback: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      callback();
    };

    const handleParentAbort = () => {
      controller.abort(parentSignal.reason);
      settle(() => reject(parentSignal.reason));
    };

    const timeoutId = setTimeout(() => {
      const timeoutError = new AuthBootstrapTimeoutError();
      controller.abort(timeoutError);
      settle(() => reject(timeoutError));
    }, BOOTSTRAP_REQUEST_TIMEOUT_MS);

    parentSignal.addEventListener("abort", handleParentAbort, { once: true });

    void bffMe(controller.signal)
      .then((data) => settle(() => resolve(data)))
      .catch((error: unknown) => settle(() => reject(error)));
  });
}

function authReducer(state: AuthState, action: AuthAction): AuthState {
  switch (action.type) {
    case "AUTH_LOADING":
      return { ...state, status: "loading", retry: null };
    case "AUTH_WAITING":
      return { user: null, status: "waiting", retry: action.retry };
    case "AUTH_SUCCESS":
      return { user: action.user, status: "authenticated", retry: null };
    case "AUTH_PENDING_PROFILE":
      return { user: action.user, status: "pending_profile", retry: null };
    case "AUTH_PROFILE_COMPLETED":
      return { user: action.user, status: "authenticated", retry: null };
    case "AUTH_LOGOUT":
      return { user: null, status: "unauthenticated", retry: null };
  }
}

type AuthContextValue = AuthState & {
  loginSuccess: (user: AuthUser, accessToken: string) => void;
  profileUpdateSuccess: (user: AuthUser) => void;
  logout: () => Promise<void>;
  /** Check the session again. Does nothing before the current deadline. */
  retrySession: () => void;
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(authReducer, initialState);

  const workRef = useRef<AbortController | null>(null);
  /** Set while the session is unresolved. `reread`: another tab changed it during a request. */
  const checkRef = useRef<{ retry: SessionRetry | null; reread: boolean } | null>(null);

  /** Drop every pending session check so a late response cannot apply. */
  const cancelChecks = useCallback(() => {
    workRef.current?.abort();
    workRef.current = new AbortController();
    checkRef.current = null;
    return workRef.current.signal;
  }, []);

  const applySession = useCallback(({ user, access_token }: BffAuthResponse) => {
    tokenManager.set(access_token);
    dispatch({
      type: resolveAuthStatus(user) === "pending_profile" ? "AUTH_PENDING_PROFILE" : "AUTH_SUCCESS",
      user,
    });
  }, []);

  /** Read the session again after another tab changed it. Best effort. */
  const syncSession = useCallback(() => {
    // An unresolved check already owns the next request and its deadline.
    if (checkRef.current) {
      checkRef.current.reread = true;
      return;
    }
    const signal = workRef.current?.signal;
    void bffMe(signal)
      .then((data) => { if (!signal?.aborted) applySession(data); })
      .catch(() => {});
  }, [applySession]);

  const checkSession = useCallback(async (resumed?: SessionRetry) => {
    const signal = cancelChecks();
    const check = { retry: resumed ?? null, reread: false };
    checkRef.current = check;
    // Requests that only ever time out end signed out. Once the server has
    // failed in any other way, a timeout is more of the same outage.
    let busy = !!resumed;
    let quick = 0;
    let waits = 0;

    while (!signal.aborted) {
      check.reread = false;
      try {
        const data = await bffMeWithTimeout(signal);
        if (signal.aborted) return;
        checkRef.current = null;
        applySession(data);
        if (check.reread) syncSession();
        return;
      } catch (error) {
        if (signal.aborted) return;
        busy ||= isTemporary(error);
        if (quick < BOOTSTRAP_RETRY_DELAYS_MS.length && isQuickRetryError(error)) {
          await sleep(BOOTSTRAP_RETRY_DELAYS_MS[quick], signal);
          quick += 1;
          continue;
        }
        if (isTemporary(error) || (busy && error instanceof AuthBootstrapTimeoutError)) {
          const retry = planRetry(error, waits);
          check.retry = retry;
          dispatch({ type: "AUTH_WAITING", retry });
          if (!retry.automatic) return;
          const canWake = reconnectGuard(error);
          await sleep(retry.at - Date.now(), signal, canWake);
          if (signal.aborted) return;
          if (canWake && Date.now() < retry.at) {
            // Replace the countdown while the early check is in flight.
            check.retry = { at: Date.now(), automatic: true };
            dispatch({ type: "AUTH_WAITING", retry: check.retry });
          }
          waits += 1;
          quick = 0;
          continue;
        }
        // The refusal may predate a sign-in that another tab just finished.
        if (check.reread) continue;
        checkRef.current = null;
        tokenManager.clear();
        dispatch({ type: "AUTH_LOGOUT" });
        return;
      }
    }
  }, [applySession, cancelChecks, syncSession]);

  const retrySession = useCallback(() => {
    const current = checkRef.current?.retry;
    if (!current || current.automatic || Date.now() < current.at) return;
    // Keep the waiting view, and any form beside it, mounted during the check.
    const retry = { at: Date.now(), automatic: true };
    dispatch({ type: "AUTH_WAITING", retry });
    void checkSession(retry);
  }, [checkSession]);

  // Bootstrap session on mount
  useEffect(() => {
    dispatch({ type: "AUTH_LOADING" });
    // A rejected request can itself hold the push lock. Queue local cleanup
    // without awaiting it or retrying a revoke with expired credentials.
    const expired = () => { void disablePush(false).catch(() => {}); };
    window.addEventListener("goplan:session-expired", expired);
    void checkSession();
    return () => {
      workRef.current?.abort();
      window.removeEventListener("goplan:session-expired", expired);
    };
  }, [checkSession]);

  useEffect(() => {
    // A password change replaces the session even when the user ID stays the same.
    const account = state.user?.id;
    if (!account) return;
    function sync() {
      if (account) void syncPush(account).catch(() => {});
    }
    sync();
    window.addEventListener("online", sync);
    return () => window.removeEventListener("online", sync);
  }, [state.user]);

  // Multi-tab sync
  useEffect(() => {
    return onAuthMessage((msg) => {
      if (msg.type === "logout") {
        cancelChecks();
        tokenManager.clear();
        dispatch({ type: "AUTH_LOGOUT" });
      }
      if (msg.type === "profile_completed" || msg.type === "email_verified") {
        // Fresh user data, or a refresh cookie that verification just created.
        syncSession();
      }
    });
  }, [cancelChecks, syncSession]);

  const loginSuccess = useCallback((user: AuthUser, accessToken: string) => {
    cancelChecks();
    void bindOfflineAccount(user.id, true);
    applySession({ user, access_token: accessToken });
  }, [applySession, cancelChecks]);

  const profileUpdateSuccess = useCallback((user: AuthUser) => {
    dispatch({ type: "AUTH_PROFILE_COMPLETED", user });
    broadcastProfileCompleted();
  }, []);

  const logout = useCallback(async () => {
    cancelChecks();
    // Start offline deletion immediately. Revoke push before dropping credentials,
    // but never let a stalled browser or provider hold the session open indefinitely.
    async function endSession() {
      await Promise.race([disablePush().catch(() => {}), sleep(4000)]);
      await bffLogout();
    }
    await Promise.allSettled([clearOfflineAccount(), endSession()]);
    // Another tab may have asked for a read while sign-out was running.
    cancelChecks();
    tokenManager.clear();
    dispatch({ type: "AUTH_LOGOUT" });
    broadcastLogout();
  }, [cancelChecks]);

  const value = useMemo(
    () => ({ ...state, loginSuccess, profileUpdateSuccess, logout, retrySession }),
    [state, loginSuccess, profileUpdateSuccess, logout, retrySession],
  );

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used within AuthProvider");
  }
  return ctx;
}
