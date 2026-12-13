import { bffMe } from "@/features/auth/infrastructure/auth-api";
import { accountId } from "@/public/offline-store";
import {
  commitDocument, documentIndex, encryptDocument, reconcileDocuments, removeDocuments,
} from "@/public/offline-document-store";
import { requireOfflineShell } from "@/shared/offline/register";
import { bindOfflineAccount } from "@/shared/offline/session";
import { listDocuments, original, type TripDocument, type Vault } from "./api";

export async function checkCopies(trip: string, vault: Vault) {
  await reconcileDocuments(trip, await accountId(vault.viewer_id), vault);
}

// Hints only lock copies and trigger a fresh list. The BFF client handles
// confirmed denials. An outage keeps ciphertext locked until a successful read.
export async function revalidateCopies(signal: AbortSignal, onlyTrip?: string) {
  const { account, copies } = await documentIndex();
  const trips = new Set(copies.map((copy) => copy.trip).filter((id) => !onlyTrip || id === onlyTrip));
  for (const trip of trips) {
    if (signal.aborted) return;
    await reconcileDocuments(trip, account);
    if (!/^[a-f0-9-]{36}$/i.test(trip)) continue;
    const vault = await listDocuments(trip, signal).catch(() => null);
    if (vault && !signal.aborted && await accountId(vault.viewer_id) === account) {
      await reconcileDocuments(trip, account, vault);
    }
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
    const fresh = await listDocuments(trip, signal);
    signal.throwIfAborted();
    if (vault.viewer_id !== fresh.viewer_id || vault.membership_id !== fresh.membership_id ||
        fresh.terminal || !fresh.documents.some((doc) => doc.id === item.id && doc.version === item.version)) {
      await removeDocuments(trip, item.id);
      throw new Error("Access changed.");
    }
  }
  await authorize();
  const blob = await original(trip, item, signal);
  signal.throwIfAborted();
  const encrypted = await encryptDocument(account, trip, vault.membership_id, item, blob, passphrase);
  await authorize();
  await commitDocument(snapshot, encrypted, signal);
}
