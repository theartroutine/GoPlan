import { getApiErrorData, getApiErrorStatus } from "@/shared/http/api-errors";
import {
  accountHash, clearDocuments, commitDocument, documentIndex, encryptDocument,
  reconcileDocuments, removeDocuments,
} from "@/public/offline-document-store";
import { listDocuments, original, type TripDocument, type Vault } from "./api";

export async function deniedDocuments(trip: string, error: unknown, originalId?: string) {
  const status = getApiErrorStatus(error);
  if (status === 401) {
    let data = getApiErrorData(error);
    // Axios also returns a Blob for JSON errors from the original endpoint.
    if (data instanceof Blob) {
      try { data = JSON.parse(await data.text()); } catch { return; }
    }
    if (data && typeof data === "object" && "code" in data && data.code === "refresh_auth_soft_failed") return;
    await clearDocuments();
  } else if (status === 403 || status === 404) {
    await removeDocuments(trip, originalId);
  }
}

export async function checkCopies(trip: string, vault: Vault) {
  await reconcileDocuments(trip, await accountHash(vault.viewer_id), vault);
}

// A hint can only lock copies and request a fresh authorized snapshot.
// Never fetch originals in the background.
export async function revalidateCopies(signal: AbortSignal, onlyTrip?: string) {
  const { account, copies } = await documentIndex();
  const trips = new Set(copies.map((copy) => copy.trip).filter((id) => !onlyTrip || id === onlyTrip));
  await Promise.all([...trips].map(async (trip) => {
    await reconcileDocuments(trip, account);
    if (signal.aborted) return;
    try {
      const vault = await listDocuments(trip, signal);
      if (signal.aborted) return;
      if (await accountHash(vault.viewer_id) !== account) return;
      await reconcileDocuments(trip, account, vault);
    } catch (error) {
      if (!signal.aborted) await deniedDocuments(trip, error);
    }
  }));
}

export async function saveCopy(
  trip: string, vault: Vault, item: TripDocument, passphrase: string, signal: AbortSignal,
) {
  const snapshot = await documentIndex();
  if (snapshot.account !== await accountHash(vault.viewer_id)) throw new Error("Account changed.");
  async function authorize() {
    signal.throwIfAborted();
    const fresh = await listDocuments(trip, signal);
    signal.throwIfAborted();
    if (vault.viewer_id !== fresh.viewer_id || vault.membership_id !== fresh.membership_id ||
        fresh.terminal || !fresh.documents.some((doc) => doc.id === item.id && doc.version === item.version)) {
      await removeDocuments(trip, item.id);
      throw new Error("Access changed.");
    }
  }
  let originalId: string | undefined;
  try {
    await authorize();
    originalId = item.id;
    const blob = await original(trip, item, signal);
    originalId = undefined;
    signal.throwIfAborted();
    const encrypted = await encryptDocument(snapshot.account, trip, vault.membership_id, item, blob, passphrase);
    await authorize();
    await commitDocument(snapshot, encrypted, signal);
  } catch (error) {
    if (!signal.aborted) await deniedDocuments(trip, error, originalId);
    throw error;
  }
}
