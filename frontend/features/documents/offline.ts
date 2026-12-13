import { bffMe } from "@/features/auth/infrastructure/auth-api";
import { accountId } from "@/public/offline-store";
import {
  beginDocumentCheck, cancelDocument, commitDocument, documentIndex, encryptDocument, reconcileDocuments, reserveDocument,
} from "@/public/offline-document-store";
import { requireOfflineShell } from "@/shared/offline/register";
import { getApiErrorStatus } from "@/shared/http/api-errors";
import { bindOfflineAccount, offlineOwner } from "@/shared/offline/session";
import { listDocuments, original, type TripDocument, type Vault } from "./api";

export async function readVault(trip: string, signal: AbortSignal, background = false) {
  const owner = offlineOwner();
  const check = owner && await beginDocumentCheck(trip, owner, background).catch(() => null);
  if (background && !check) throw new Error("Account changed.");
  signal.throwIfAborted();
  let vault: Vault;
  try {
    vault = await listDocuments(trip, signal);
  } catch (error) {
    if (owner && check && [403, 404].includes(getApiErrorStatus(error) ?? 0)) {
      await reconcileDocuments(trip, owner, null, check).catch(() => {});
    }
    throw error;
  }
  if (owner && check && !signal.aborted && await accountId(vault.viewer_id) === owner) {
    await reconcileDocuments(trip, owner, vault, check).catch(() => {});
  }
  return vault;
}

// Only recheck this tab's account. Never download originals in the background.
export async function revalidateCopies(userId: string, signal: AbortSignal, onlyTrip?: string) {
  const { account, copies, pending } = await documentIndex();
  if (account !== await accountId(userId)) return;
  const trips = new Set([...copies, ...pending].map((copy) => copy.trip).filter((id) => !onlyTrip || id === onlyTrip));
  for (const trip of trips) {
    if (signal.aborted) return;
    if (!/^[a-f0-9-]{36}$/i.test(trip)) continue;
    await readVault(trip, signal, true).catch(() => null);
  }
}

export async function saveCopy(
  trip: string, vault: Vault, item: TripDocument, passphrase: string, signal: AbortSignal,
) {
  const [snapshot, account] = await Promise.all([
    documentIndex(), accountId(vault.viewer_id), requireOfflineShell("documents"),
  ]);
  if (snapshot.account !== account) throw new Error("Account changed.");
  // An old tab can still have a valid bearer after the cookie changes.
  const { user } = await bffMe(signal);
  if (user.id !== vault.viewer_id || user.requires_profile_setup) {
    await bindOfflineAccount(user.id);
    throw new Error("Account changed.");
  }
  async function authorize() {
    signal.throwIfAborted();
    const fresh = await readVault(trip, signal);
    signal.throwIfAborted();
    if (vault.viewer_id !== fresh.viewer_id || vault.membership_id !== fresh.membership_id ||
        fresh.terminal || !fresh.documents.some((doc) => doc.id === item.id && doc.version === item.version)) {
      throw new Error("Access changed.");
    }
  }
  await authorize();
  const blob = await original(trip, item, signal);
  signal.throwIfAborted();
  const encrypted = await encryptDocument(account, trip, vault.membership_id, item, blob, passphrase);
  await reserveDocument(snapshot, encrypted.copy, signal);
  try {
    await authorize();
    await commitDocument(encrypted, signal);
  } catch (error) {
    await cancelDocument(encrypted.copy.revision).catch(() => {});
    throw error;
  }
}
