// Shared by the online vault and the static offline reader. No HTTP or Cache Storage.
import { deriveOfflineKey, lifetime, notifyOfflineChange } from "./offline-store.js";

export const database = "goplan-offline-documents";
const encoder = new TextEncoder();

/** @typedef {{id: string, trip: string, membership: string, version: number, saved: number, revision: string, locked: boolean, check?: string}} Copy */
/** @typedef {{account: string, generation: string, copies: Copy[]}} Index */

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
          try { notifyOfflineChange(); } catch { /* A blocked channel cannot undo a committed transaction. */ }
        }
      };
      read.onsuccess = () => {
        try {
          signal?.throwIfAborted();
          const index = read.result ?? { account: "", generation: crypto.randomUUID(), copies: [] };
          const before = JSON.stringify(index);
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
    }
    if (newLogin) index.generation = crypto.randomUUID();
  });
}

export function lockDocuments() {
  return transaction((index) => {
    for (const copy of index.copies) {
      copy.locked = true;
      delete copy.check;
    }
  });
}

export function documentIndex() {
  return transaction((index) => index);
}

export function clearDocuments() {
  return bindDocuments("", true);
}

/** @param {string} trip @param {string} [id] @param {string} [account] */
export function removeDocuments(trip, id, account) {
  return transaction((index, store) => {
    if (account && account !== index.account) return;
    index.copies = index.copies.filter((copy) => {
      if (copy.trip !== trip || (id && copy.id !== id)) return true;
      store.delete(copy.id);
      return false;
    });
    // Invalidate pending saves even when the trip has no committed copy yet.
    index.generation = crypto.randomUUID();
  });
}

// Tag only the copies present when this read starts. A newer hint, a new
// save or an account switch makes an earlier response ineligible to unlock.
export function beginDocumentCheck(trip, account, lock) {
  return transaction((index) => {
    if (!account || index.account !== account) return null;
    const check = crypto.randomUUID();
    for (const copy of index.copies) {
      if (copy.trip !== trip) continue;
      copy.check = check;
      if (lock) copy.locked = true;
    }
    return check;
  });
}

/** @param {string} trip @param {string} account
 * @param {{membership_id: string, terminal: boolean, documents: {id: string, version: number}[]} | null} vault
 * @param {string} check */
export function reconcileDocuments(trip, account, vault, check) {
  return transaction((index, store) => {
    if (index.account !== account) return;
    index.copies = index.copies.filter((copy) => {
      if (copy.trip !== trip || copy.check !== check) return true;
      delete copy.check;
      if (vault && !vault.terminal && vault.membership_id === copy.membership &&
          vault.documents.some((item) => item.id === copy.id && item.version === copy.version)) {
        copy.locked = false;
        return true;
      }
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
    saved: Date.now(), revision: crypto.randomUUID(), locked: false,
  };
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveOfflineKey(passphrase, salt);
  const payload = new Blob([JSON.stringify([item.name, blob.type]), "\n", blob]);
  const ciphertext = await crypto.subtle.encrypt(parameters(account, copy, iv), key, await payload.arrayBuffer());
  return { copy, body: { salt, iv, ciphertext } };
}

export function commitDocument(snapshot, encrypted, signal) {
  return transaction((index, store) => {
    const current = index.copies.find((copy) => copy.id === encrypted.copy.id);
    const previous = snapshot.copies.find((copy) => copy.id === encrypted.copy.id);
    if (!index.account || index.account !== snapshot.account || index.generation !== snapshot.generation ||
        current?.revision !== previous?.revision || current?.locked || !valid(encrypted.copy)) throw new Error("Save interrupted.");
    index.copies = index.copies.filter((copy) => copy.id !== encrypted.copy.id);
    index.copies.push(encrypted.copy);
    store.put(encrypted.body, encrypted.copy.id);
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
