import { render, renderHook, screen, act, waitFor } from "@testing-library/react";
import { describe, expect, it, vi, afterEach } from "vitest";

import { AuthProvider, useAuth } from "@/features/auth/application/auth-context";
import { disablePush, syncPush } from "@/features/notifications/application/web-push";
import { checkOfflineDenial } from "@/shared/offline/session";
import { bffLogout, bffMe } from "@/features/auth/infrastructure/auth-api";

vi.mock("@/features/notifications/application/web-push", () => ({
  disablePush: vi.fn(async () => {}),
  syncPush: vi.fn(async () => {}),
}));

vi.mock("@/features/auth/infrastructure/auth-api", () => ({
  bffLogout: vi.fn(),
  bffMe: vi.fn(),
}));

vi.mock("@/features/auth/infrastructure/auth-channel", () => ({
  broadcastLogout: vi.fn(),
  broadcastProfileCompleted: vi.fn(),
  onAuthMessage: vi.fn(() => () => undefined),
}));

vi.mock("@/features/auth/infrastructure/token-manager", () => ({
  tokenManager: {
    clear: vi.fn(),
    get: vi.fn(),
    set: vi.fn(),
  },
}));

function StatusProbe() {
  const { status } = useAuth();
  return <div data-testid="auth-status">{status}</div>;
}

describe("AuthProvider", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("rechecks the same device when a password change replaces the session", async () => {
    const user = {
      id: "one", first_name: "", last_name: "", email: "", display_name: "",
      identify_name: null, identify_code: null, identify_tag: null, avatar_url: null,
      email_verified: true, is_profile_completed: true, requires_profile_setup: false,
    };
    vi.mocked(bffMe).mockResolvedValueOnce({ user, access_token: "" });
    const { result } = renderHook(useAuth, { wrapper: AuthProvider });
    await waitFor(() => expect(syncPush).toHaveBeenCalledOnce());
    act(() => result.current.loginSuccess({ ...user }, ""));
    expect(syncPush).toHaveBeenCalledTimes(2);
  });

  it("drops local push consent on a confirmed API session loss, never a temporary outage", async () => {
    vi.mocked(bffMe).mockReturnValueOnce(new Promise(() => {}));
    renderHook(useAuth, { wrapper: AuthProvider });
    const deny = (code: string) => checkOfflineDenial({ response: { status: 401, data: { code } } });
    await deny("refresh_auth_soft_failed");
    expect(disablePush).not.toHaveBeenCalled();
    await deny("session_expired");
    expect(disablePush).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("does not let a stalled browser operation prevent logout", async () => {
    vi.useFakeTimers();
    vi.mocked(bffMe).mockReturnValueOnce(new Promise(() => {}));
    vi.mocked(disablePush).mockReturnValueOnce(new Promise(() => {}));
    const { result } = renderHook(useAuth, { wrapper: AuthProvider });
    await act(async () => {
      void result.current.logout();
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(bffLogout).toHaveBeenCalledOnce();
    expect(result.current.status).toBe("unauthenticated");
  });

  it("falls back to unauthenticated when bootstrap request never settles", async () => {
    vi.useFakeTimers();
    vi.mocked(bffMe).mockReturnValue(new Promise(() => undefined));

    render(
      <AuthProvider>
        <StatusProbe />
      </AuthProvider>,
    );

    expect(screen.getByTestId("auth-status").textContent).toBe("loading");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(13_000);
    });

    expect(screen.getByTestId("auth-status").textContent).toBe("unauthenticated");
    expect(bffMe).toHaveBeenCalledTimes(3);
  });
});
