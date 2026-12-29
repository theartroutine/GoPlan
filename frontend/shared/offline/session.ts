import { bindDocuments, clearDocuments, database, documentIndex, removeDocuments } from "@/public/offline-document-store";
import { accountId, bindOffline, forgetOffline, notifyOfflineChange, resetOffline } from "@/public/offline-store.js";
import { getApiErrorCode, getApiErrorData, getApiErrorResponse, getApiErrorStatus, parseJsonErrorBlob } from "@/shared/http/api-errors";

// Capture the requesting tab's account before HTTP. A stale tab can retain
// its previous bearer even after another account has taken over this browser.
let ownerInTab: string | undefined;

export function offlineOwner() {
  return ownerInTab;
}

export function confirmedAuthLoss(error: unknown): boolean {
  const data = getApiErrorData(error);
  return getApiErrorStatus(error) === 401 &&
    !(data && typeof data === "object" && "code" in data && data.code === "refresh_auth_soft_failed");
}

export function offlineAvailable() {
  return typeof window !== "undefined" && window.isSecureContext && "indexedDB" in window &&
    "BroadcastChannel" in window && !!window.crypto.subtle;
}

async function cleanup(remove: () => Promise<unknown>, store = "goplan-itineraries") {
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
      indexedDB.deleteDatabase(store);
    } catch {
      // A browser blocking IndexedDB can deny both open and delete.
    }
  }
}

export async function clearOfflineAccount(owner = ownerInTab): Promise<void> {
  if (owner && ownerInTab !== owner) return;
  ownerInTab = undefined;
  await Promise.all([cleanup(resetOffline), cleanup(() => clearDocuments(owner), database)]);
}

export function clearExpiredSession(owner = ownerInTab) {
  if (owner && owner !== ownerInTab) return;
  // Other device opt-ins must also be invalidated. Storage failures and a
  // single trip denial are not evidence of a lost account session.
  if (typeof window !== "undefined") window.dispatchEvent(new Event("goplan:session-expired"));
  return clearOfflineAccount(owner);
}

export async function clearOfflineTrips(tripIds: ReadonlySet<string>, owner = ownerInTab): Promise<void> {
  if (!tripIds.size || (owner && owner !== ownerInTab)) return;
  await Promise.all([
    cleanup(() => forgetOffline(tripIds, owner)),
    cleanup(() => removeDocuments(tripIds, undefined, owner), database),
  ]);
}

export function clearOfflineTrip(tripId: string, owner = ownerInTab): Promise<void> {
  return clearOfflineTrips(new Set([tripId]), owner);
}

export async function checkOfflineDenial(error: unknown, method?: string, url?: string, owner?: string) {
  if (owner && owner !== ownerInTab) return;
  const response = getApiErrorResponse(error);
  if (response && response.data instanceof Blob) {
    const data = await parseJsonErrorBlob(response.data, response.headers).catch(() => null);
    if (data === null) return;
    error = { response: { status: response.status, data } };
  }
  if (owner && [401, 403, 404, 409].includes(getApiErrorStatus(error) ?? 0)) {
    const current = await documentIndex().catch(() => null);
    if (current?.account && owner !== current.account) return;
  }
  if (confirmedAuthLoss(error)) return clearExpiredSession(owner);
  const trip = url?.match(/^\/api\/trips\/([a-f0-9-]+)(\/.*)?$/i);
  if (!trip) return;
  const status = getApiErrorStatus(error);
  const code = getApiErrorCode(error);
  if (method === "get" && (status === 403 || status === 404)) {
    const original = trip[2]?.match(/^\/documents\/([a-f0-9-]+)\/original$/i);
    if (original) return cleanup(() => removeDocuments(trip[1], original[1], owner), database);
  }
  if (code === "TRIP_NOT_FOUND" || code === "TRIP_TERMINAL" ||
      (method === "get" && (!trip[2] || trip[2] === "/timeline") && (status === 403 || status === 404))) {
    return clearOfflineTrip(trip[1], owner);
  }
}

export async function bindOfflineAccount(userId: string, newLogin = false) {
  if (!offlineAvailable()) return [];
  const owner = await accountId(userId);
  ownerInTab = owner;
  // A problem opening one store must not erase valid copies in the other.
  const [state] = await Promise.all([
    bindOffline(owner, newLogin).catch(async () => {
      await cleanup(resetOffline);
      return null;
    }),
    bindDocuments(owner, newLogin).catch(() => cleanup(clearDocuments, database)),
  ]);
  return state?.records ?? [];
}
