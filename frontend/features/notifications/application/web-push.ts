import { getApiErrorStatus } from "@/shared/http/api-errors";
import { bff } from "@/shared/http/bff-client";
import { readFailure } from "@/shared/http/read-failure";
import { pushDevice, pushOwner, type PushDevice } from "@/features/notifications/infrastructure/push-device";

const url = "/api/notifications/push";
const options = { suppressThrottleToast: true, timeout: 4000 };
const lock = "goplan-push";

type Ready = { status: "off"; key: string; registration: ServiceWorkerRegistration };
export type PushState = Ready | {
  status: "checking" | "unsupported" | "install" | "blocked" | "unavailable" | "failed" | "on" | "paused";
};

export function support() {
  const appleMobile = /iPhone|iPad|iPod/.test(navigator.userAgent)
    || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (appleMobile && !window.matchMedia("(display-mode: standalone)").matches
    && !("standalone" in navigator && navigator.standalone)) return "install";
  if (!window.isSecureContext || !navigator.serviceWorker || !navigator.locks
    || !window.indexedDB || !window.PushManager || !window.Notification) return "unsupported";
  if (Notification.permission === "denied") return "blocked";
  return null;
}

function changed() {
  if (typeof BroadcastChannel !== "function") return;
  const channel = new BroadcastChannel(lock);
  channel.postMessage("changed");
  channel.close();
}

async function remove(device: PushDevice, revoke: boolean) {
  await pushDevice(null);
  changed();
  const registration = navigator.serviceWorker.getRegistration("/");
  await Promise.allSettled([
    registration.then(async (worker) => {
      const subscription = await worker?.pushManager.getSubscription();
      await subscription?.unsubscribe();
    }),
    registration.then(async (worker) => {
      for (const alert of await worker?.getNotifications() ?? []) {
        if (alert.data?.device === device.id) alert.close();
      }
    }),
    revoke && bff.delete(url, { ...options, data: { device_id: device.id } }),
  ]);
}

export async function disablePush(revoke = true) {
  if (!navigator.locks || !window.indexedDB) return;
  await navigator.locks.request(lock, async () => {
    const device = await pushDevice();
    if (device) await remove(device, revoke);
  });
}

type SubscriptionResult = { device_id: string; expires_at: string };

async function save(account: string, subscription: PushSubscription, device?: PushDevice) {
  const { endpoint, keys } = subscription.toJSON();
  const { data } = await bff.post<SubscriptionResult>(url, {
    account_id: account, device_id: device?.id, endpoint, keys,
  }, options);
  await pushDevice({
    id: data.device_id,
    owner: await pushOwner(account),
    expires: Date.parse(data.expires_at),
    seen: device?.seen ?? [],
    click: device?.click,
  });
}

// Never prompt, create a subscription or transfer consent during session restore.
export async function syncPush(account: string) {
  if (!navigator.locks || !window.indexedDB) return;
  await navigator.locks.request(lock, async () => {
    const device = await pushDevice();
    if (!device) return;
    if (device.owner !== await pushOwner(account)) return remove(device, false);
    if (device.expires <= Date.now() || Notification.permission !== "granted") {
      return remove(device, true);
    }
    const registration = await navigator.serviceWorker.getRegistration("/");
    if (!registration) return;
    const subscription = await registration.pushManager.getSubscription();
    if (!subscription) return remove(device, true);
    try {
      await save(account, subscription, device);
    } catch (error) {
      if (getApiErrorStatus(error) === 409 || readFailure(error) === "unavailable") {
        await remove(device, true);
      }
    }
  });
}

export async function checkPush(account: string): Promise<PushState> {
  const problem = support();
  if (problem === "blocked") await disablePush();
  if (problem) return { status: problem };
  const device = await pushDevice();
  const optedIn = device && device.owner === await pushOwner(account) && device.expires > Date.now()
    && Notification.permission === "granted";
  const { data } = await bff.get<{ public_key: string | null }>(url, options).catch((error) => {
    if (optedIn) return { data: { public_key: null } };
    throw error;
  });
  if (optedIn) return { status: data.public_key ? "on" : "paused" };
  if (!data.public_key) return { status: "unavailable" };
  const registration = await navigator.serviceWorker.getRegistration("/");
  if (!registration?.active || !registration.pushManager) return { status: "unavailable" };
  return { status: "off", key: data.public_key, registration };
}

export async function enablePush(account: string, ready: Ready, signal: AbortSignal) {
  const permission = await Notification.requestPermission();
  if (permission !== "granted" || signal.aborted) return;
  await navigator.locks.request(lock, async () => {
    if (signal.aborted) return;
    const existing = await pushDevice();
    if (existing && existing.owner !== await pushOwner(account)) await remove(existing, false);
    const subscription = await ready.registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: ready.key,
    });
    try {
      if (signal.aborted) {
        await subscription.unsubscribe();
        return;
      }
      await save(account, subscription);
      changed();
    } catch (error) {
      await subscription.unsubscribe().catch(() => false);
      throw error;
    }
  });
}

export async function canOpenPush() {
  const click = await navigator.locks.request(lock, async () => {
    const device = await pushDevice();
    if (!device?.click) return;
    const { click, ...rest } = device;
    await pushDevice(rest);
    if (click.until > Date.now() && device.expires > Date.now()) {
      return { device_id: device.id, notification_id: click.event };
    }
  });
  if (!click) return false;
  const { data } = await bff.post<{ allowed: boolean }>(url + "/open", click, options);
  return data.allowed === true;
}
