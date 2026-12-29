// Shared by the online vault and the static offline reader. No HTTP or Cache Storage.
import { deriveOfflineKey, lifetime, notifyOfflineChange } from "./offline-store.js";

export const database = "goplan-offline-documents";
const encoder = new TextEncoder();

/** @typedef {{id: string, trip: string, membership: string, version: number, saved: number, revision: string, locked: boolean, verified: number, barrier: number}} Copy */
/** @typedef {{account: string, generation: string, sequence: number, copies: Copy[], pending: Copy[]}} Index */

export function expires(copy) {
  return copy.saved + lifetime;
}

function valid(copy) {
  const now = Date.now();
  return Number.isSafeInteger(copy.saved) && copy.saved <= now && now < expires(copy);
}

// Keep the index and encrypted bodies in one transaction. Listing or purging
// never has to load the originals. Resolve only after the transaction commits.
/** @template T
 * @param {(index: Index, store: IDBObjectStore) => T} action
 * @param {AbortSignal} [signal]
 * @returns {Promise<T>} */
function transaction(action, signal) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(database, 1);
    request.onupgradeneeded = () => request.result.createObjectStore("files");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction("files", "readwrite");
      db.close();
      const store = tx.objectStore("files");
      const read = store.get("index");
      const cancel = () => tx.abort();
      signal?.addEventListener("abort", cancel, { once: true });
      let result;
      let dirty = false;
      tx.onabort = () => {
        signal?.removeEventListener("abort", cancel);
        reject(tx.error ?? new Error("Storage interrupted."));
      };
      tx.oncomplete = () => {
        signal?.removeEventListener("abort", cancel);
        resolve(result);
        if (dirty) {
          try { notifyOfflineChange("documents-only"); } catch { /* A blocked channel cannot undo a committed transaction. */ }
        }
      };
      read.onsuccess = () => {
        try {
          signal?.throwIfAborted();
          const index = read.result ?? { account: "", generation: crypto.randomUUID(), sequence: 0, copies: [], pending: [] };
          const before = JSON.stringify(index);
          // An interrupted last authorization can leave metadata but never a body.
          index.pending = index.pending.filter((copy) => valid(copy) && Date.now() - copy.saved < 120000);
          index.copies = index.copies.filter((copy) => {
            if (valid(copy)) return true;
            store.delete(copy.id);
            return false;
          });
          result = action(index, store);
          dirty = before !== JSON.stringify(index);
          if (dirty || !read.result) store.put(index, "index");
        } catch (error) {
          reject(error);
          tx.abort();
        }
      };
    };
  });
}

// The account binding and copies change together. A new sign-in also cancels
// any pending first save, including when the same account signs in again.
export function bindDocuments(account, newLogin = false) {
  return transaction((index, store) => {
    if (!account || index.account !== account) {
      index.generation = crypto.randomUUID();
      store.clear();
      index.account = account;
      index.copies = [];
      index.pending = [];
    }
    if (newLogin) {
      index.generation = crypto.randomUUID();
      index.pending = [];
    }
  });
}

export function lockDocuments() {
  return transaction((index) => {
    index.pending = [];
    const barrier = ++index.sequence;
    for (const copy of index.copies) {
      copy.locked = true;
      copy.barrier = barrier;
    }
  });
}

export function documentIndex() {
  return transaction((index) => index);
}

/** @param {string} [owner] */
export function clearDocuments(owner) {
  return transaction((index, store) => {
    if (owner && owner !== index.account) return;
    store.clear();
    index.account = "";
    index.pending = [];
    index.copies = [];
    index.generation = crypto.randomUUID();
  });
}

/** @param {string | ReadonlySet<string>} trips @param {string} [id] @param {string} [account] */
export function removeDocuments(trips, id, account) {
  const ids = typeof trips === "string" ? new Set([trips]) : trips;
  return transaction((index, store) => {
    if (account && account !== index.account) return;
    const keep = (copy) => !ids.has(copy.trip) || (id && copy.id !== id);
    index.copies = index.copies.filter((copy) => {
      if (keep(copy)) return true;
      store.delete(copy.id);
      return false;
    });
    index.pending = index.pending.filter(keep);
  });
}

// A newer lock blocks late successes. A denial still applies when a later
// request failed, unless a newer successful list verified that same copy.
export function beginDocumentCheck(trip, account, lock) {
  return transaction((index) => {
    if (!account || index.account !== account) return null;
    const rows = [...index.copies, ...index.pending].filter((copy) => copy.trip === trip);
    if (!rows.length) return null;
    const check = ++index.sequence;
    if (lock) {
      for (const copy of rows) {
        copy.locked = true;
        copy.barrier = check;
      }
    }
    return check;
  });
}

/** @param {string} trip @param {string} account
 * @param {{membership_id: string, terminal: boolean, documents: {id: string, version: number}[]} | null} vault
 * @param {number} check */
export function reconcileDocuments(trip, account, vault, check) {
  return transaction((index, store) => {
    if (index.account !== account) return;
    function keep(copy) {
      if (copy.trip !== trip || check < copy.verified) return true;
      if (!vault || vault.terminal || vault.membership_id !== copy.membership ||
          !vault.documents.some((item) => item.id === copy.id && item.version === copy.version)) return false;
      if (check >= copy.barrier) {
        copy.verified = check;
        copy.locked = false;
      }
      return true;
    }
    index.pending = index.pending.filter(keep);
    index.copies = index.copies.filter((copy) => {
      if (keep(copy)) return true;
      store.delete(copy.id);
      return false;
    });
  });
}

function parameters(account, copy, iv) {
  const { trip, membership, id, version, saved, revision } = copy;
  const additionalData = encoder.encode(JSON.stringify([account, trip, membership, id, version, saved, revision]));
  return { name: "AES-GCM", iv, additionalData };
}

export async function encryptDocument(account, trip, membership, item, blob, passphrase) {
  if (!globalThis.BroadcastChannel || !account || !membership || passphrase.trim().length < 12) throw new Error("Invalid save.");
  const copy = {
    trip, membership, id: item.id, version: item.version,
    saved: Date.now(), revision: crypto.randomUUID(), locked: true, verified: 0, barrier: 0,
  };
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveOfflineKey(passphrase, salt);
  const payload = new Blob([JSON.stringify([item.name, blob.type]), "\n", blob]);
  const ciphertext = await crypto.subtle.encrypt(parameters(account, copy, iv), key, await payload.arrayBuffer());
  return { copy, body: { salt, iv, ciphertext } };
}

// Reserve just metadata before the final list, including for a first save.
// Other tabs can revoke the reservation. The old body stays intact until commit.
export function reserveDocument(snapshot, copy, signal) {
  return transaction((index) => {
    const current = index.copies.find((row) => row.id === copy.id);
    const previous = snapshot.copies.find((row) => row.id === copy.id);
    if (!index.account || index.account !== snapshot.account || index.generation !== snapshot.generation ||
        current?.revision !== previous?.revision) throw new Error("Save interrupted.");
    index.pending = index.pending.filter((row) => row.id !== copy.id);
    index.pending.push({ ...copy, verified: ++index.sequence, locked: true });
  }, signal);
}

export function cancelDocument(revision) {
  return transaction((index) => {
    index.pending = index.pending.filter((row) => row.revision !== revision);
  });
}

export function commitDocument(encrypted, signal) {
  return transaction((index, store) => {
    const copy = index.pending.find((row) => row.revision === encrypted.copy.revision);
    if (!copy || copy.locked) throw new Error("Save interrupted.");
    index.pending = index.pending.filter((row) => row !== copy);
    index.copies = index.copies.filter((row) => row.id !== copy.id);
    index.copies.push(copy);
    store.put(encrypted.body, copy.id);
  }, signal);
}

export async function unlockDocument(copy, passphrase) {
  const check = (index) => {
    if (!index.account || !index.copies.some((row) => !row.locked && row.revision === copy.revision)) {
      throw new Error("Copy unavailable.");
    }
    return index.account;
  };
  const { account, request } = await transaction((index, store) => ({
    account: check(index), request: store.get(copy.id),
  }));
  const { salt, iv, ciphertext } = request.result;
  const key = await deriveOfflineKey(passphrase, salt);
  const data = await crypto.subtle.decrypt(parameters(account, copy, iv), key, ciphertext);
  const split = new Uint8Array(data).indexOf(10);
  const [name, type] = JSON.parse(new TextDecoder().decode(data.slice(0, split)));
  if (check(await documentIndex()) !== account || !["image/jpeg", "image/png", "application/pdf"].includes(type)) {
    throw new Error("Invalid copy.");
  }
  return { name, blob: new Blob([data.slice(split + 1)], { type }) };
}
