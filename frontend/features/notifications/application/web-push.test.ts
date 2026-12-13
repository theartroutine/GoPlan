import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { bff } from "@/shared/http/bff-client";
import { pushDevice, type PushDevice } from "@/features/notifications/infrastructure/push-device";
import { canOpenPush, checkPush, disablePush, enablePush, support, syncPush } from "./web-push";

vi.mock("@/shared/http/bff-client", () => ({
  bff: { get: vi.fn(), post: vi.fn(), delete: vi.fn() },
}));
vi.mock("@/features/notifications/infrastructure/push-device", () => ({
  pushDevice: vi.fn(),
  pushOwner: async (user: string) => user,
}));

const permission = vi.fn();
const unsubscribe = vi.fn();
const close = vi.fn();
const subscription = { toJSON: () => ({}), unsubscribe };
const subscribe = vi.fn();
const getSubscription = vi.fn();
const registration = {
  active: true, pushManager: { subscribe, getSubscription },
  getNotifications: async () => [{ data: { device: "current" }, close }],
};
const device: PushDevice = { id: "current", owner: "one", expires: Date.now() + 60_000, seen: [] };

beforeEach(() => {
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("indexedDB", {});
  vi.stubGlobal("PushManager", class {});
  vi.stubGlobal("Notification", { permission: "granted", requestPermission: permission });
  vi.stubGlobal("navigator", {
    serviceWorker: { getRegistration: async () => registration },
    locks: { request: (_: string, run: () => Promise<void>) => run() },
  });
  vi.mocked(pushDevice).mockResolvedValue(undefined);
  vi.mocked(bff.get).mockResolvedValue({ data: { public_key: "public" } });
  vi.mocked(bff.post).mockResolvedValue({
    data: { device_id: "current", expires_at: new Date(device.expires).toISOString() },
  });
  permission.mockResolvedValue("granted");
  unsubscribe.mockResolvedValue(true);
  getSubscription.mockResolvedValue(subscription);
  subscribe.mockResolvedValue(subscription);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it("requires explicit opt-in before requesting permission or creating a subscription", async () => {
  await syncPush("one");
  const state = await checkPush("one");
  if (state.status !== "off") throw new Error("Expected an opt-in");
  expect(permission).not.toHaveBeenCalled();
  expect(subscribe).not.toHaveBeenCalled();
  await enablePush("one", state, new AbortController().signal);
  expect(permission).toHaveBeenCalledTimes(1);
  expect(subscribe).toHaveBeenCalledWith({ applicationServerKey: "public", userVisibleOnly: true });
  expect(pushDevice).toHaveBeenCalledWith(device);
});

it("handles a denied prompt and cancellation while the permission dialog is open", async () => {
  const state = await checkPush("one");
  if (state.status !== "off") throw new Error("Expected an opt-in");
  const controller = new AbortController();
  permission.mockResolvedValueOnce("denied");
  await enablePush("one", state, controller.signal);
  const enabling = enablePush("one", state, controller.signal);
  controller.abort();
  await enabling;
  expect(subscribe).not.toHaveBeenCalled();
  expect(bff.post).not.toHaveBeenCalled();
});

it("gives Home Screen guidance on iOS and detects insecure or blocked browsers", () => {
  vi.stubGlobal("isSecureContext", false);
  expect(support()).toBe("unsupported");
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("Notification", { permission: "denied" });
  expect(support()).toBe("blocked");
  vi.stubGlobal("navigator", { userAgent: "iPhone" });
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  expect(support()).toBe("install");
});

it("disables opt-in when the service has no public key", async () => {
  vi.mocked(bff.get).mockResolvedValue({ data: { public_key: null } });
  expect(await checkPush("one")).toEqual({ status: "unavailable" });
  expect(permission).not.toHaveBeenCalled();
});

it("keeps opt-out available during a service outage", async () => {
  vi.mocked(pushDevice).mockResolvedValue(device);
  vi.mocked(bff.get).mockRejectedValue(new Error());
  expect(await checkPush("one")).toEqual({ status: "paused" });
  expect(unsubscribe).not.toHaveBeenCalled();
});

it("revokes only this browser and closes alerts even if the server is unreachable", async () => {
  vi.mocked(pushDevice).mockResolvedValue(device);
  vi.mocked(bff.delete).mockRejectedValue(new Error());
  await disablePush();
  expect(pushDevice).toHaveBeenCalledWith(null);
  expect(unsubscribe).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
  expect(bff.delete).toHaveBeenCalledOnce();
});

it("never transfers consent on account switch", async () => {
  vi.mocked(pushDevice).mockResolvedValue(device);
  await syncPush("two");
  expect(pushDevice).toHaveBeenCalledWith(null);
  expect(unsubscribe).toHaveBeenCalledOnce();
  expect(bff.post).not.toHaveBeenCalled();
  expect(bff.delete).not.toHaveBeenCalled();
});

it("keeps consent across outages but clears a rejected renewal", async () => {
  vi.mocked(pushDevice).mockResolvedValue(device);
  vi.mocked(bff.post)
    .mockRejectedValueOnce({ response: { status: 503 } })
    .mockRejectedValueOnce({ response: { status: 401, data: { code: "refresh_auth_soft_failed" } } })
    .mockRejectedValueOnce({ response: { status: 409 } });
  await syncPush("one");
  await syncPush("one");
  expect(unsubscribe).not.toHaveBeenCalled();
  await syncPush("one");
  expect(unsubscribe).toHaveBeenCalledOnce();
});

it("drops expired and revoked subscriptions without prompting again", async () => {
  vi.mocked(pushDevice).mockResolvedValueOnce({ ...device, expires: 0 }).mockResolvedValue(device);
  await syncPush("one");
  getSubscription.mockResolvedValue(null);
  await syncPush("one");
  expect(bff.delete).toHaveBeenCalledTimes(2);
  expect(permission).not.toHaveBeenCalled();
  expect(subscribe).not.toHaveBeenCalled();
});

it("consumes only fresh clicks and asks the server to recheck access", async () => {
  vi.mocked(pushDevice).mockResolvedValueOnce({
    ...device, click: { event: "old", until: 0 },
  });
  expect(await canOpenPush()).toBe(false);
  expect(bff.post).not.toHaveBeenCalled();
  vi.mocked(pushDevice).mockResolvedValueOnce({
    ...device, click: { event: "recent", until: Date.now() + 60_000 },
  });
  vi.mocked(bff.post).mockResolvedValueOnce({ data: { allowed: false } });
  expect(await canOpenPush()).toBe(false);
  expect(pushDevice).toHaveBeenLastCalledWith(device);
  expect(bff.post).toHaveBeenCalledWith("/api/notifications/push/open", {
    device_id: "current", notification_id: "recent",
  }, expect.anything());
});
