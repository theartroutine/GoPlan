export async function registerServiceWorker(): Promise<ServiceWorkerRegistration> {
  if (!window.isSecureContext || !("serviceWorker" in navigator)) {
    throw new Error("Service workers are unavailable.");
  }
  return navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
}

export async function requireOfflineShell(feature: "itinerary" | "documents" = "itinerary") {
  const registration = await registerServiceWorker();
  if (!registration.active || !navigator.serviceWorker.controller) {
    throw new Error("Offline setup is not ready.");
  }
  const worker = navigator.serviceWorker.controller;
  await new Promise<void>((resolve, reject) => {
    const { port1, port2 } = new MessageChannel();
    function finish(ready: boolean) {
      clearTimeout(timer);
      port1.close();
      if (ready) resolve();
      else reject(new Error("Offline files unavailable."));
    }
    const timer = setTimeout(() => finish(false), 5000);
    port1.onmessage = (event) => finish(event.data === true);
    worker.postMessage(feature === "documents" ? "prepare-offline-documents" : "prepare-offline", [port2]);
  });
}
