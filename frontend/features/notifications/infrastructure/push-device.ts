// Shared with /push-worker.js. No subscription details or credentials in IndexedDB.
export type PushDevice = {
  id: string;
  owner: string;
  expires: number;
  seen: string[];
  click?: { event: string; until: number };
};

export async function pushOwner(account: string) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(account));
  return btoa(String.fromCharCode(...new Uint8Array(hash)));
}

export function pushDevice(change?: PushDevice | null): Promise<PushDevice | undefined> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("goplan-push", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("opt-in");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction("opt-in", change === undefined ? "readonly" : "readwrite");
      const store = tx.objectStore("opt-in");
      if (change === null) store.clear();
      else if (change) store.put(change, "current");
      const read = store.get("current");
      tx.oncomplete = () => resolve(read.result);
      tx.onabort = () => reject(tx.error);
      db.close();
    };
  });
}
