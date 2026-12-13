"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  type ReactNode,
} from "react";
import axios from "axios";

import type { AuthAction, AuthState, AuthUser } from "@/features/auth/domain/types";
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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function isRetryableBootstrapError(error: unknown): boolean {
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

  return status === 429 || status >= 500;
}

function resolveAuthStatus(user: AuthUser): "authenticated" | "pending_profile" {
  return user.requires_profile_setup ? "pending_profile" : "authenticated";
}

function bffMeWithTimeout(parentSignal: AbortSignal): Promise<Awaited<ReturnType<typeof bffMe>>> {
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
      return { ...state, status: "loading" };
    case "AUTH_SUCCESS":
      return { user: action.user, status: "authenticated" };
    case "AUTH_PENDING_PROFILE":
      return { user: action.user, status: "pending_profile" };
    case "AUTH_PROFILE_COMPLETED":
      return { user: action.user, status: "authenticated" };
    case "AUTH_LOGOUT":
      return { user: null, status: "unauthenticated" };
  }
}

type AuthContextValue = AuthState & {
  loginSuccess: (user: AuthUser, accessToken: string) => void;
  profileUpdateSuccess: (user: AuthUser) => void;
  logout: () => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(authReducer, initialState);

  // Bootstrap session on mount
  useEffect(() => {
    const controller = new AbortController();

    async function bootstrap() {
      dispatch({ type: "AUTH_LOADING" });

      for (let attempt = 0; attempt <= BOOTSTRAP_RETRY_DELAYS_MS.length; attempt += 1) {
        try {
          const data = await bffMeWithTimeout(controller.signal);
          if (controller.signal.aborted) return;
          tokenManager.set(data.access_token);

          const status = resolveAuthStatus(data.user);
          if (status === "pending_profile") {
            dispatch({ type: "AUTH_PENDING_PROFILE", user: data.user });
          } else {
            dispatch({ type: "AUTH_SUCCESS", user: data.user });
          }
          return;
        } catch (error) {
          if (controller.signal.aborted) return;

          const shouldRetry =
            attempt < BOOTSTRAP_RETRY_DELAYS_MS.length &&
            isRetryableBootstrapError(error);

          if (!shouldRetry) {
            break;
          }

          await sleep(BOOTSTRAP_RETRY_DELAYS_MS[attempt]);
          if (controller.signal.aborted) return;
        }
      }

      tokenManager.clear();
      dispatch({ type: "AUTH_LOGOUT" });
    }

    // A rejected request can itself hold the push lock. Queue local cleanup
    // without awaiting it or retrying a revoke with expired credentials.
    const expired = () => { void disablePush(false).catch(() => {}); };
    window.addEventListener("goplan:session-expired", expired);
    void bootstrap();
    return () => {
      controller.abort();
      window.removeEventListener("goplan:session-expired", expired);
    };
  }, []);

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
        tokenManager.clear();
        dispatch({ type: "AUTH_LOGOUT" });
      }
      if (msg.type === "profile_completed") {
        // Re-bootstrap to get fresh user data in other tabs
        void bffMe()
          .then((data) => {
            tokenManager.set(data.access_token);
            dispatch({ type: "AUTH_PROFILE_COMPLETED", user: data.user });
          })
          .catch(() => {
            // Best-effort sync; user can reload manually
          });
      }
      if (msg.type === "email_verified") {
        // Re-bootstrap: refresh cookie is now available after verification
        void bffMe()
          .then((data) => {
            tokenManager.set(data.access_token);
            const authStatus = resolveAuthStatus(data.user);
            if (authStatus === "pending_profile") {
              dispatch({ type: "AUTH_PENDING_PROFILE", user: data.user });
            } else {
              dispatch({ type: "AUTH_SUCCESS", user: data.user });
            }
          })
          .catch(() => {
            // Best-effort; user can reload manually
          });
      }
    });
  }, []);

  const loginSuccess = useCallback((user: AuthUser, accessToken: string) => {
    void bindOfflineAccount(user.id, true);
    tokenManager.set(accessToken);

    const status = resolveAuthStatus(user);
    if (status === "pending_profile") {
      dispatch({ type: "AUTH_PENDING_PROFILE", user });
    } else {
      dispatch({ type: "AUTH_SUCCESS", user });
    }
  }, []);

  const profileUpdateSuccess = useCallback((user: AuthUser) => {
    dispatch({ type: "AUTH_PROFILE_COMPLETED", user });
    broadcastProfileCompleted();
  }, []);

  const logout = useCallback(async () => {
    // Start offline deletion immediately. Revoke push before dropping credentials,
    // but never let a stalled browser or provider hold the session open indefinitely.
    async function endSession() {
      await Promise.race([disablePush().catch(() => {}), sleep(4000)]);
      await bffLogout();
    }
    await Promise.allSettled([clearOfflineAccount(), endSession()]);
    tokenManager.clear();
    dispatch({ type: "AUTH_LOGOUT" });
    broadcastLogout();
  }, []);

  const value = useMemo(
    () => ({ ...state, loginSuccess, profileUpdateSuccess, logout }),
    [state, loginSuccess, profileUpdateSuccess, logout],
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
