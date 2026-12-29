import { act, fireEvent, render, screen } from "@testing-library/react";
import { AxiosError, AxiosHeaders } from "axios";
import { useLayoutEffect } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { AuthProvider, useAuth } from "@/features/auth/application/auth-context";
import type { AuthUser, BffAuthResponse } from "@/features/auth/domain/types";
import { bffMe } from "@/features/auth/infrastructure/auth-api";
import { onAuthMessage } from "@/features/auth/infrastructure/auth-channel";
import { tokenManager } from "@/features/auth/infrastructure/token-manager";
import { AuthGuard } from "@/features/auth/presentation/auth-guard";
import { PublicAuthGuard } from "@/features/auth/presentation/public-auth-guard";
import { disablePush } from "@/features/notifications/application/web-push";

const replace = vi.hoisted(() => vi.fn());
const router = vi.hoisted(() => ({ replace }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/features/notifications/application/web-push", () => ({
  disablePush: vi.fn(async () => {}),
  syncPush: vi.fn(async () => {}),
}));
vi.mock("@/features/auth/infrastructure/auth-api", () => ({ bffLogout: vi.fn(), bffMe: vi.fn() }));
vi.mock("@/features/auth/infrastructure/auth-channel", () => ({
  broadcastLogout: vi.fn(),
  broadcastProfileCompleted: vi.fn(),
  onAuthMessage: vi.fn(() => () => undefined),
}));

const user: AuthUser = {
  id: "one", first_name: "Lan", last_name: "Tran", email: "lan@example.test", display_name: "Lan",
  identify_name: null, identify_code: null, identify_tag: null, avatar_url: null,
  email_verified: true, is_profile_completed: true, requires_profile_setup: false,
};
const session: BffAuthResponse = { user, access_token: "synthetic" };

let start: number;
let calls: number[];

function failure(status: number | null, retryAfter?: string, code?: string) {
  const config = { headers: new AxiosHeaders() };
  if (status === null) return new AxiosError("Network Error", "ERR_NETWORK", config);
  return new AxiosError("Refused", "ERR_BAD_REQUEST", config, null, {
    status, statusText: "", config, data: { code },
    headers: retryAfter === undefined ? {} : { "retry-after": retryAfter },
  });
}

/** Answer checks in order, repeating the last answer. */
function answer(...results: (Error | BffAuthResponse | Promise<BffAuthResponse>)[]) {
  vi.mocked(bffMe).mockImplementation(async () => {
    calls.push(Date.now() - start);
    const result = results.length > 1 ? results.shift() : results[0];
    if (!result || result instanceof Error) throw result;
    return result;
  });
}

const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const otherTab = (type: "logout" | "profile_completed" | "email_verified") => act(async () => {
  for (const [listener] of vi.mocked(onAuthMessage).mock.calls) listener({ type });
});

let auth: ReturnType<typeof useAuth>;
function Probe() {
  const value = useAuth();
  useLayoutEffect(() => { auth = value; }, [value]);
  return null;
}
function open(guarded = <AuthGuard><h1>My Trips</h1></AuthGuard>) {
  return render(<AuthProvider><Probe />{guarded}</AuthProvider>);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(0);
  start = Date.now();
  calls = [];
  tokenManager.clear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it("waits for Retry-After, then opens the page without a trip through sign-in", async () => {
  answer(failure(429, "30"), session);
  open();
  await advance(1_000);
  expect(screen.getByText(/Next check in 29 seconds/)).toBeVisible();
  expect(screen.queryByText("My Trips")).toBeNull();

  fireEvent.focus(window);
  fireEvent(window, new Event("online"));
  fireEvent(document, new Event("visibilitychange"));
  await otherTab("email_verified");
  act(() => auth.retrySession());
  await advance(28_999);
  expect(calls).toEqual([0]);

  await advance(1);
  expect(calls).toEqual([0, 30_000]);
  expect(screen.getByText("My Trips")).toBeVisible();
  expect(tokenManager.get()).toBe("synthetic");
  expect(replace).not.toHaveBeenCalled();
  expect(disablePush).not.toHaveBeenCalled();
});

it.each([undefined, "soon", "-5"])("backs off and then stops when Retry-After is %s", async (header) => {
  answer(failure(429, header));
  open();
  await advance(10 * 60_000);
  expect(calls).toEqual([0, 5_000, 20_000, 60_000]);
  expect(auth.status).toBe("waiting");
});

it("holds the manual retry until the last deadline", async () => {
  answer(failure(429, "30"));
  open();
  await advance(90_000);
  expect(calls).toEqual([0, 30_000, 60_000, 90_000]);
  const retry = screen.getByRole("button", { name: "Try again" });
  expect(retry).toBeDisabled();
  act(() => auth.retrySession());
  await advance(29_000);
  expect(calls).toHaveLength(4);
  await advance(1_000);
  await otherTab("email_verified");
  expect(calls).toHaveLength(4);
  expect(screen.getByRole("link", { name: "Sign in again" })).toHaveAttribute("href", "/login");

  answer(session);
  fireEvent.click(retry);
  await advance(0);
  expect(calls).toHaveLength(5);
  expect(screen.getByText("My Trips")).toBeVisible();
});

it("honors an HTTP date and leaves a very long wait to the person", async () => {
  vi.setSystemTime(new Date("2028-01-01T00:00:00Z"));
  start = Date.now();
  answer(failure(503, "Sat, 01 Jan 2028 00:00:20 GMT"), failure(429, "3600"));
  open();
  await advance(20_000);
  expect(calls).toEqual([0, 20_000]);
  expect(screen.getByText(/You can try again in 60 minutes/)).toBeVisible();
  await advance(3_600_000);
  expect(calls).toHaveLength(2);
});

it.each([503, null])("retries quickly, then waits, when the server fails with %s", async (status) => {
  answer(failure(status), failure(status), failure(status), session);
  open();
  await advance(1_000);
  expect(calls).toEqual([0, 150, 550]);
  expect(auth.status).toBe("waiting");
  await advance(5_000);
  expect(screen.getByText("My Trips")).toBeVisible();
});

it("wakes the second offline wait once and keeps protected content hidden until confirmed", async () => {
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  let finish!: (value: BffAuthResponse) => void;
  answer(...Array.from({ length: 6 }, () => failure(null)), new Promise((resolve) => { finish = resolve; }));
  open();
  await advance(7_500);
  fireEvent(window, new Event("online")); // Already offline again when the event arrives.
  await advance(0);
  expect(calls).toHaveLength(6);

  online.mockReturnValue(true);
  fireEvent(window, new Event("online"));
  fireEvent(window, new Event("online"));
  await advance(0);
  expect(calls).toEqual([0, 150, 550, 5_550, 5_700, 6_100, 7_500]);
  expect(screen.getByText(/Checking your sign-in again/)).toBeVisible();
  expect(screen.queryByText("My Trips")).toBeNull();
  expect(tokenManager.get()).toBeNull();

  fireEvent(window, new Event("online"));
  await act(async () => finish(session));
  await advance(60_000);
  expect(calls).toHaveLength(7);
  expect(screen.getByText("My Trips")).toBeVisible();
});

it("spends the normal retry budget across reconnects and stops in manual mode", async () => {
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  answer(failure(null));
  open();
  for (let round = 1; round <= 3; round++) {
    await advance(600);
    expect(calls).toHaveLength(round * 3);
    online.mockReturnValue(true);
    fireEvent(window, new Event("online"));
    online.mockReturnValue(false);
    await advance(0);
    expect(calls).toHaveLength(round * 3 + 1);
  }
  await advance(600);
  online.mockReturnValue(true);
  fireEvent(window, new Event("online"));
  await advance(60_000);
  fireEvent(window, new Event("online"));
  await advance(0);
  expect(calls).toHaveLength(12);
  expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
});

it.each([
  ["an online network error", true, failure(null), 5_550],
  ["a request timeout", false, new AxiosError("Timeout", "ECONNABORTED"), 5_550],
  ["a throttle", false, failure(429), 5_000],
  ["a busy server", false, failure(503), 5_550],
  ["a server deadline", false, failure(503, "30"), 30_000],
] as const)("keeps the scheduled wait after %s", async (_, connected, error, deadline) => {
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(connected);
  answer(error);
  open();
  await advance(1_000);
  const attempts = calls.length;
  online.mockReturnValue(true);
  fireEvent(window, new Event("online"));
  await advance(deadline - 1_001);
  expect(calls).toHaveLength(attempts);
  await advance(1);
  expect(calls.at(-1)).toBe(deadline);
});

it("discards a reconnect response when a new login replaces the session", async () => {
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  let finish!: (value: BffAuthResponse) => void;
  answer(failure(null), failure(null), failure(null), new Promise((resolve) => { finish = resolve; }));
  open();
  await advance(1_000);
  online.mockReturnValue(true);
  fireEvent(window, new Event("online"));
  await advance(0);
  expect(calls).toHaveLength(4);
  act(() => auth.loginSuccess({ ...user, id: "two" }, "new"));
  await act(async () => finish(session));
  await advance(60_000);
  expect(auth.user?.id).toBe("two");
  expect(tokenManager.get()).toBe("new");
  expect(calls).toHaveLength(4);
});

it.each(["replacement", "refresh"])("does not wake a wait across token %s", async (change) => {
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  tokenManager.set("original");
  answer(failure(null));
  open();
  await advance(1_000);
  if (change === "replacement") tokenManager.set("original");
  else tokenManager.refresh("rotated", tokenManager.version());
  online.mockReturnValue(true);
  fireEvent(window, new Event("online"));
  await advance(1_000);
  expect(calls).toHaveLength(3);
});

it("lets logout cancel a reconnect before the next request starts", async () => {
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  answer(failure(null));
  open();
  await advance(1_000);
  online.mockReturnValue(true);
  fireEvent(window, new Event("online"));
  await otherTab("logout");
  await advance(60_000);
  expect(calls).toHaveLength(3);
  expect(auth.status).toBe("unauthenticated");
  expect(tokenManager.get()).toBeNull();
});

it.each(["online", "timer"])("checks once when the deadline and reconnect coincide (%s first)", async (first) => {
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const reconnect = () => {
    online.mockReturnValue(true);
    window.dispatchEvent(new Event("online"));
  };
  // Queue both callbacks for the same tick, in either registration order.
  if (first === "online") setTimeout(reconnect, 5_550);
  let finish!: (value: BffAuthResponse) => void;
  answer(failure(null), failure(null), failure(null), new Promise((resolve) => { finish = resolve; }));
  open();
  await advance(550);
  if (first === "timer") setTimeout(reconnect, 5_000);
  await advance(5_000);
  expect(calls).toEqual([0, 150, 550, 5_550]);
  await act(async () => finish(session));
  await advance(60_000);
  expect(calls).toHaveLength(4);
  expect(auth.status).toBe("authenticated");
});

it("keeps a refused session private when the reconnect retry confirms expiry", async () => {
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  answer(failure(null), failure(null), failure(null),
    failure(401, undefined, "refresh_auth_soft_failed"), failure(401, undefined, "session_expired"));
  open();
  await advance(1_000);
  online.mockReturnValue(true);
  fireEvent(window, new Event("online"));
  await advance(149);
  expect(auth.status).toBe("waiting");
  expect(screen.queryByText("My Trips")).toBeNull();
  expect(replace).not.toHaveBeenCalled();
  await advance(1);
  fireEvent(window, new Event("online"));
  await advance(60_000);
  expect(calls).toEqual([0, 150, 550, 1_000, 1_150]);
  expect(auth.status).toBe("unauthenticated");
  expect(tokenManager.get()).toBeNull();
  expect(replace).toHaveBeenCalledExactlyOnceWith("/login");
});

it("keeps waiting when a busy server then stops answering", async () => {
  answer(failure(503), failure(503), new Promise(() => {}));
  open();
  await advance(5_000);
  expect(calls).toEqual([0, 150, 550]);
  expect(auth.status).toBe("waiting");
  // The next round times out three times. The server has still not ended the session.
  await advance(20_000);
  expect(calls).toHaveLength(6);
  expect(auth.status).toBe("waiting");
});

it("adds no parallel check when another tab reports during a quick retry", async () => {
  answer(failure(503), failure(429, "30"), session);
  open();
  await advance(10);
  await otherTab("email_verified");
  await advance(1_000);
  expect(calls).toEqual([0, 150]);
  await advance(29_150);
  expect(calls).toEqual([0, 150, 30_150]);
  expect(auth.status).toBe("authenticated");
});

it("checks once more when email is verified elsewhere during a refused check", async () => {
  let refuse!: (error: Error) => void;
  answer(new Promise((_, reject) => { refuse = reject; }), session);
  open();
  await otherTab("email_verified");
  await act(async () => refuse(failure(401)));
  expect(calls).toHaveLength(2);
  expect(auth.status).toBe("authenticated");
});

it.each([
  ["session_expired", [0]],
  ["refresh_auth_soft_failed", [0, 150, 550]],
])("ends the session after %s", async (code, expected) => {
  answer(failure(401, undefined, code));
  open();
  await advance(60_000);
  expect(calls).toEqual(expected);
  expect(replace).toHaveBeenCalledExactlyOnceWith("/login");
});

it("ends the session when the check after a wait is refused", async () => {
  answer(failure(429, "30"), failure(401, undefined, "session_expired"));
  open();
  await advance(60_000);
  expect(calls).toEqual([0, 30_000]);
  expect(auth.status).toBe("unauthenticated");
});

it("sends an unfinished profile to setup after a wait", async () => {
  answer(failure(429, "30"), { ...session, user: { ...user, requires_profile_setup: true } });
  open();
  await advance(30_000);
  expect(replace).toHaveBeenCalledExactlyOnceWith("/setup-profile");
});

it.each([
  ["signing out in another tab", () => otherTab("logout"), "unauthenticated"],
  ["signing out here", () => act(() => auth.logout()), "unauthenticated"],
  ["signing in", () => act(async () => auth.loginSuccess({ ...user, id: "two" }, "new")), "authenticated"],
])("cancels the pending check after %s", async (_, change, status) => {
  answer(failure(429, "30"), session);
  open();
  await advance(1_000);
  await change();
  await advance(60_000);
  expect(calls).toEqual([0]);
  expect(auth.status).toBe(status);
  if (status === "authenticated") expect(auth.user?.id).toBe("two");
});

it("ignores a response that arrives after signing out in another tab", async () => {
  let finish!: (value: BffAuthResponse) => void;
  answer(failure(429, "30"), new Promise((resolve) => { finish = resolve; }));
  open();
  await advance(30_000);
  expect(screen.getByText(/Checking your sign-in again/)).toBeVisible();
  await otherTab("logout");
  await act(async () => finish(session));
  expect(auth.status).toBe("unauthenticated");
  expect(tokenManager.get()).toBeNull();
});

it("stops checking after unmount", async () => {
  answer(failure(429, "30"), session);
  const { unmount } = open();
  await advance(1_000);
  unmount();
  await advance(60_000);
  expect(calls).toEqual([0]);
});

it("keeps a public form usable, with its text, while checks continue", async () => {
  answer(failure(429, "30"));
  open(<PublicAuthGuard><input aria-label="Email" /></PublicAuthGuard>);
  await advance(1_000);
  const email = screen.getByLabelText("Email");
  fireEvent.change(email, { target: { value: "lan@" } });
  await advance(120_000);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await advance(1_000);
  expect(calls).toHaveLength(5);
  expect(screen.getByLabelText("Email")).toBe(email);
  expect(email).toHaveValue("lan@");
});
