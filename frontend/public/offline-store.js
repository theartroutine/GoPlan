// Shared by the standalone reader and the online app. Keep this module
// independent of Next, auth and HTTP. Only ciphertext crosses the IDB boundary.
/**
 * @typedef {{ tripId: string, membership: string, savedAt: number, iv: Uint8Array, data: ArrayBuffer }} RecordEntry
 * @typedef {{ revision: string, records: RecordEntry[], owner?: string, salt?: Uint8Array }} State
 */
export const lifetime = 7 * 24 * 60 * 60 * 1000;
const encoder = new TextEncoder();

/**
 * @param {(event?: MessageEvent<unknown>) => void} callback
 */
export function onOfflineChange(callback) {
  const channel = new BroadcastChannel("goplan-offline");
  channel.onmessage = callback;
  return () => channel.close();
}

/** @param {"changed" | "documents-only"} [kind] */
export function notifyOfflineChange(kind = "changed") {
  if (!("BroadcastChannel" in window)) return;
  const channel = new BroadcastChannel("goplan-offline");
  channel.postMessage(kind);
  channel.close();
}

function empty() {
  return { records: [], revision: crypto.randomUUID() };
}

// A single transaction prunes expired records and applies a synchronous change.
// Nothing waits on the network or Web Crypto while holding the transaction.
/** @param {(state: State) => State | null} change
 * @returns {Promise<State>} */
function transact(change) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("goplan-itineraries", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("snapshots");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction("snapshots", "readwrite");
      db.close();
      const store = tx.objectStore("snapshots");
      const get = store.get("current");
      let next;
      let changed = false;
      tx.onabort = () => reject(tx.error ?? new Error("Saved trips changed. Please retry."));
      tx.oncomplete = () => {
        resolve(next);
        if (changed) {
          try {
            notifyOfflineChange();
          } catch {
            // The transaction already committed. Channel access can be blocked.
          }
        }
      };
      get.onsuccess = () => {
        const current = get.result ?? empty();
        const now = Date.now();
        const records = current.records.filter(({ savedAt }) => savedAt <= now && now < savedAt + lifetime);
        const expired = records.length !== current.records.length;
        const valid = expired ? { ...current, records, revision: crypto.randomUUID() } : current;
        next = change(valid);
        if (!next) return tx.abort();
        changed = expired || next !== current;
        if (changed || !get.result) {
          if (changed) next = next.records.length ? { ...next, revision: crypto.randomUUID() } : empty();
          try {
            store.put(next, "current");
          } catch (error) {
            tx.abort();
            reject(error);
          }
        }
      };
    };
  });
}

export function readOffline() {
  return transact((state) => state);
}

/**
 * @param {string | ReadonlySet<string>} trips
 * @param {string} [owner]
 */
export function forgetOffline(trips, owner) {
  const ids = typeof trips === "string" ? new Set([trips]) : trips;
  return transact((state) => {
    if (owner && state.owner && state.owner !== owner) return state;
    // Advance the revision even when the first save is still in flight.
    return { ...state, records: state.records.filter((record) => !ids.has(record.tripId)) };
  });
}

export function resetOffline() {
  return transact(empty);
}

/**
 * @param {string} userId
 */
export async function accountId(userId) {
  const hash = await crypto.subtle.digest("SHA-256", encoder.encode("goplan:offline:" + userId));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * @param {string} owner
 * @param {boolean} newLogin
 */
export function bindOffline(owner, newLogin) {
  return transact((state) => {
    if (state.owner && state.owner !== owner) return empty();
    return newLogin ? { ...state } : state;
  });
}

export async function deriveOfflineKey(passphrase, salt) {
  const input = await crypto.subtle.importKey("raw", encoder.encode(passphrase), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", iterations: 600000, salt },
    input, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"],
  );
}

function algorithm(owner, { tripId, membership, savedAt, iv }) {
  return { name: "AES-GCM", iv, additionalData: encoder.encode(JSON.stringify([1, owner, tripId, membership, savedAt])) };
}

function decrypt(state, record, key) {
  return crypto.subtle.decrypt(algorithm(state.owner, record), key, record.data);
}

/**
 * @param {State} state
 * @param {string} owner
 * @param {string} tripId
 * @param {string} membership
 * @param {string} passphrase
 * @param {object} snapshot
 * @param {AbortSignal} signal
 */
export async function saveOffline(state, owner, tripId, membership, passphrase, snapshot, signal) {
  if (state.owner && state.owner !== owner) throw new Error("Account changed.");
  const salt = state.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const key = await deriveOfflineKey(passphrase, salt);
  // All trips on this device use one passphrase. Never overwrite a copy
  // or create an unreadable mixed list on a mistyped update.
  if (state.records.length) await decrypt(state, state.records[0], key);
  const record = { tripId, membership, savedAt: Date.now(), iv: crypto.getRandomValues(new Uint8Array(12)) };
  const data = await crypto.subtle.encrypt(algorithm(owner, record), key, encoder.encode(JSON.stringify(snapshot)));
  return transact((current) => {
    if (signal.aborted || current.revision !== state.revision) return null;
    const records = current.records.filter((item) => item.tripId !== tripId);
    return { ...current, owner, salt, records: [...records, { ...record, data }] };
  });
}

export async function unlockOffline(passphrase) {
  const state = await readOffline();
  if (!state.records.length) return [];
  const key = await deriveOfflineKey(passphrase, state.salt);
  const trips = await Promise.all(state.records.map(async (record) => {
    const bytes = await decrypt(state, record, key);
    return {
      ...JSON.parse(new TextDecoder().decode(bytes)),
      tripId: record.tripId, savedAt: record.savedAt, expires: record.savedAt + lifetime,
    };
  }));
  if ((await readOffline()).revision !== state.revision) throw new Error("Saved trips changed.");
  return trips;
}
