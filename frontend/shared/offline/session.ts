import { accountId, bindOffline, forgetOffline, notifyOfflineChange, resetOffline } from "@/public/offline-store.js";
import { getApiErrorCode, getApiErrorData, getApiErrorResponse, getApiErrorStatus, parseJsonErrorBlob } from "@/shared/http/api-errors";

export function confirmedAuthLoss(error: unknown): boolean {
  const data = getApiErrorData(error);
  return getApiErrorStatus(error) === 401 &&
    !(data && typeof data === "object" && "code" in data && data.code === "refresh_auth_soft_failed");
}

export function offlineAvailable() {
  return typeof window !== "undefined" && window.isSecureContext && "indexedDB" in window &&
    "BroadcastChannel" in window && !!window.crypto.subtle;
}

async function cleanup(remove: () => Promise<unknown>) {
  if (!offlineAvailable()) return;
  try {
    notifyOfflineChange();
  } catch {
    // Storage restrictions can also block cross-tab messages.
  }
  try {
    await remove();
  } catch {
    // Fail closed if a damaged store prevents targeted removal.
    try {
      indexedDB.deleteDatabase("goplan-itineraries");
    } catch {
      // A browser blocking IndexedDB can deny both open and delete.
    }
  }
}

export async function clearOfflineAccount(): Promise<void> {
  await cleanup(resetOffline);
}

export function clearExpiredSession() {
  // Other device opt-ins must also be invalidated. Storage failures and a
  // single trip denial are not evidence of a lost account session.
  if (typeof window !== "undefined") window.dispatchEvent(new Event("goplan:session-expired"));
  return clearOfflineAccount();
}

export async function clearOfflineTrip(tripId: string): Promise<void> {
  await cleanup(() => forgetOffline(tripId));
}

export async function checkOfflineDenial(error: unknown, method?: string, url?: string) {
  const response = getApiErrorResponse(error);
  if (response && response.data instanceof Blob) {
    const data = await parseJsonErrorBlob(response.data, response.headers).catch(() => null);
    if (data === null) return;
    error = { response: { status: response.status, data } };
  }
  if (confirmedAuthLoss(error)) return clearExpiredSession();
  const trip = url?.match(/^\/api\/trips\/([a-f0-9-]+)(\/.*)?$/i);
  if (!trip) return;
  const status = getApiErrorStatus(error);
  const code = getApiErrorCode(error);
  if (code === "TRIP_NOT_FOUND" || code === "TRIP_TERMINAL" ||
      (method === "get" && (!trip[2] || trip[2] === "/timeline") && (status === 403 || status === 404))) {
    return clearOfflineTrip(trip[1]);
  }
}

export async function bindOfflineAccount(userId: string, newLogin = false) {
  if (!offlineAvailable()) return [];
  const owner = await accountId(userId);
  try {
    const state = await bindOffline(owner, newLogin);
    return state.records;
  } catch {
    await clearOfflineAccount();
    return [];
  }
}
