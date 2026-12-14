import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";

import { proxy } from "@/proxy";

function requestFor(pathname: string): NextRequest {
  return new NextRequest(`http://localhost:3000${pathname}`);
}

describe("proxy", () => {
  it("allows anonymous public memory share pages", () => {
    const response = proxy(requestFor("/share/memories/public-slug"));

    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
  });

  it.each([
    "/fonts/be-vietnam-pro-latin-600-normal.woff2",
    "/fonts/be-vietnam-pro-vietnamese-400-normal.woff2",
  ])("loads the shared memory font anonymously at %s", (path) => {
    expect(proxy(requestFor(path)).status).toBe(200);
  });

  it("redirects anonymous protected pages to login", () => {
    const response = proxy(requestFor("/trips/trip_1/memories"));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("http://localhost:3000/login");
  });
});

describe("install metadata", () => {
  it.each([
    "/sw.js", "/offline.html", "/offline-reader.js", "/offline-store.js",
    "/offline-documents.js", "/offline-document-store.js",
    "/manifest.webmanifest",
    "/favicon.ico",
    "/apple-touch-icon.png",
    "/goplan-192.png",
    "/goplan-512.png",
    "/goplan-maskable.png",
    "/push-worker.js",
  ])("allows unsigned requests to %s", (path) => {
    expect(proxy(requestFor(path)).status).toBe(200);
  });

  it.each([
    "/fonts/private.woff2", "/fonts/be-vietnam-pro-latin-600-normal.woff2/private",
    "/sw.js.bak", "/offline.html/private", "/offline-reader.js.map", "/offline-store.js.bak",
    "/offline-documents.js/private", "/offline-document-store.js.map",
    "/", "/settings", "/join/private", "/manifest.webmanifest/private",
    "/goplan-512.png.bak", "/trips/goplan-192.png", "/push-worker.js/private", "/another.png", "/favicon.ico.bak",
  ])("still protects %s", (path) => {
    expect(proxy(requestFor(path)).status).toBe(307);
  });
});
