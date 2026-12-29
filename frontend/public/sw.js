importScripts("/push-worker.js");

// Bump the shell version when any reader asset changes. Push handlers belong
// in a separate worker script imported here, never a second registration.
const prefix = "goplan-offline-shell-";
const version = prefix + "3";
const assets = [
  "/offline.html", "/offline-reader.js", "/offline-store.js", "/offline-documents.js", "/offline-document-store.js",
];
// Distinguish shells with scoped broadcasts across independent reader upgrades.
const cacheName = version + "-document-events";

async function installShell(cache) {
  await cache.addAll(assets.map((path) => new Request(path, {
    cache: "reload", credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
  })));
}

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    await installShell(await caches.open(cacheName));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith(prefix) && key !== cacheName) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

async function ready(cache) {
  return (await Promise.all(assets.map((path) => cache.match(path)))).every((response) => response?.ok);
}

// Check the active version, including after partial eviction.
self.addEventListener("message", (event) => {
  if (!["prepare-offline", "prepare-offline-documents"].includes(event.data) || !event.ports[0]) return;
  event.waitUntil((async () => {
    try {
      const cache = await caches.open(cacheName);
      if (!await ready(cache)) await installShell(cache);
      event.ports[0].postMessage(true);
    } catch {
      event.ports[0].postMessage(false);
    }
  })());
});

async function cached(path) {
  const cache = await caches.open(cacheName);
  if (path === "/offline.html" && !await ready(cache)) {
    return new Response("Offline files unavailable. Reconnect and save your trip again.", {
      headers: { "Content-Type": "text/plain", "Cache-Control": "no-store" },
    });
  }
  return await cache.match(path) ?? Response.error();
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  if (!url.search && assets.includes(url.pathname)) {
    event.respondWith(cached(url.pathname).then((response) =>
      response.type === "error" ? fetch(request) : response));
    return;
  }
  if (request.mode !== "navigate" || request.destination !== "document") return;
  const trip = /^\/trips\/[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}(?:\/(?:overview|timeline|checklist|documents))?$/i;
  if (url.pathname !== "/" && !trip.test(url.pathname)) return;

  // A redirect, auth denial or server error is still an online response.
  event.respondWith(fetch(request).catch(() => cached("/offline.html")));
});
