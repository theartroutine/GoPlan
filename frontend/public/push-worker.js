// Imported by the root worker. This module handles no fetches and stores no content.
(() => {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

  function accepts(device, eventId, click = false) {
    return new Promise((resolve) => {
      const open = indexedDB.open("goplan-push", 1);
      open.onupgradeneeded = () => open.result.createObjectStore("opt-in");
      open.onerror = () => resolve(false);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction("opt-in", "readwrite");
        const store = tx.objectStore("opt-in");
        const read = store.get("current");
        let accepted = false;
        read.onsuccess = () => {
          const current = read.result;
          if (!current || current.id !== device || current.expires <= Date.now()) return;
          if (click) {
            if (!current.seen.includes(eventId)) return;
            current.click = { event: eventId, until: Date.now() + 60_000 };
          } else {
            if (current.seen.includes(eventId)) return;
            current.seen = [...current.seen.slice(-63), eventId];
          }
          store.put(current, "current");
          accepted = true;
        };
        tx.oncomplete = () => resolve(accepted);
        tx.onabort = () => resolve(false);
        db.close();
      };
    });
  }

  self.addEventListener("push", (event) => {
    let message;
    try {
      message = event.data?.json();
    } catch {
      return;
    }
    if (!uuid.test(message?.device) || !uuid.test(message?.event)) return;
    event.waitUntil(navigator.locks.request("goplan-push", async () => {
      if (!await accepts(message.device, message.event)) return;
      await self.registration.showNotification("GoPlan", {
        body: "Open GoPlan to see your latest update.",
        tag: "goplan-" + message.event,
        data: { device: message.device, eventId: message.event },
      });
    }));
  });

  self.addEventListener("notificationclick", (event) => {
    const { device, eventId } = event.notification.data ?? {};
    if (!uuid.test(device) || !uuid.test(eventId)) return;
    event.notification.close();
    event.waitUntil((async () => {
      const accepted = await navigator.locks.request("goplan-push", () => accepts(device, eventId, true));
      if (!accepted) return;
      // Never navigate to a payload URL or reuse an old tab's authenticated state.
      await self.clients.openWindow(new URL("/#notifications", self.location.origin).href);
    })());
  });
})();
