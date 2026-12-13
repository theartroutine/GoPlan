// Shared by the online vault and the static offline reader. No HTTP or Cache Storage.
const database = "goplan-offline-documents";
const binding = "goplan-document-account";
const lifetime = 7 * 24 * 60 * 60 * 1000;
const encoder = new TextEncoder();

/** @typedef {{id: string, trip: string, membership: string, version: number, saved: number, revision: string, locked: boolean}} Copy */
/** @typedef {{account: string, generation: string, copies: Copy[]}} Index */

function changed() {
  if (!globalThis.BroadcastChannel) return;
  const channel = new BroadcastChannel("goplan-offline");
  channel.postMessage("changed");
  channel.close();
}

export function watchDocuments(refresh) {
  const channel = new BroadcastChannel("goplan-offline");
  channel.onmessage = refresh;
  return () => channel.close();
}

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
        if (dirty) changed();
        resolve(result);
      };
      read.onsuccess = () => {
        try {
          signal?.throwIfAborted();
          const account = localStorage.getItem(binding) ?? "";
          const index = read.result ?? { account, generation: crypto.randomUUID(), copies: [] };
          const before = JSON.stringify(index);
          if (!account || index.account !== account) {
            store.clear();
            index.account = account;
            index.copies = [];
          }
          index.copies = index.copies.filter((copy) => {
            if (valid(copy)) return true;
            store.delete(copy.id);
            return false;
          });
          result = action(index, store);
          dirty = before !== JSON.stringify(index);
          if (dirty) index.generation = crypto.randomUUID();
          if (dirty || !read.result) store.put(index, "index");
        } catch (error) {
          reject(error);
          tx.abort();
        }
      };
    };
  });
}

export async function accountHash(userId) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode("documents:" + userId));
  return Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, "0")).join("");
}

export async function bindDocuments(userId) {
  const account = await accountHash(userId);
  if (localStorage.getItem(binding) !== account) {
    localStorage.setItem(binding, account);
    changed();
  }
  await documentIndex();
}

export function lockDocuments() {
  return transaction((index) => {
    for (const copy of index.copies) copy.locked = true;
  });
}

export function documentIndex() {
  return transaction((index) => index);
}

export function clearDocuments() {
  localStorage.removeItem(binding);
  changed();
  return transaction((index, store) => {
    store.clear();
    index.copies = [];
  });
}

/** @param {string} trip @param {string} [id] */
export function removeDocuments(trip, id) {
  return transaction((index, store) => {
    index.copies = index.copies.filter((copy) => {
      if (copy.trip !== trip || (id && copy.id !== id)) return true;
      store.delete(copy.id);
      return false;
    });
    // Invalidate pending saves even when the trip has no committed copy yet.
    index.generation = crypto.randomUUID();
  });
}

/** @param {string} trip @param {string} account
 * @param {{membership_id: string, terminal: boolean, documents: {id: string, version: number}[]}} [vault] */
export function reconcileDocuments(trip, account, vault) {
  return transaction((index, store) => {
    if (index.account !== account) return;
    index.copies = index.copies.filter((copy) => {
      if (copy.trip !== trip) return true;
      copy.locked = !vault;
      if (!vault || (!vault.terminal && vault.membership_id === copy.membership &&
          vault.documents.some((item) => item.id === copy.id && item.version === copy.version))) return true;
      store.delete(copy.id);
      return false;
    });
  });
}

async function derive(passphrase, salt) {
  const material = await crypto.subtle.importKey("raw", encoder.encode(passphrase), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, hash: "SHA-256", iterations: 600000 },
    material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"],
  );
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
  const key = await derive(passphrase, salt);
  const payload = new Blob([JSON.stringify([item.name, blob.type]), "\n", blob]);
  const ciphertext = await crypto.subtle.encrypt(parameters(account, copy, iv), key, await payload.arrayBuffer());
  return { copy, body: { salt, iv, ciphertext } };
}

export function commitDocument(snapshot, encrypted, signal) {
  return transaction((index, store) => {
    if (!index.account || index.account !== snapshot.account || index.generation !== snapshot.generation ||
        !valid(encrypted.copy)) throw new Error("Save interrupted.");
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
  const key = await derive(passphrase, salt);
  const data = await crypto.subtle.decrypt(parameters(account, copy, iv), key, ciphertext);
  const split = new Uint8Array(data).indexOf(10);
  const [name, type] = JSON.parse(new TextDecoder().decode(data.slice(0, split)));
  if (check(await documentIndex()) !== account || !["image/jpeg", "image/png", "application/pdf"].includes(type)) {
    throw new Error("Invalid copy.");
  }
  return { name, blob: new Blob([data.slice(split + 1)], { type }) };
}
