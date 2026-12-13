import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { bffListTrips, bffLeaveTrip } from "@/features/trips/infrastructure/trips-api";
import { checkOfflineDenial } from "./session";

const storage = vi.hoisted(() => ({
  forgetOffline: vi.fn(), resetOffline: vi.fn(), notifyOfflineChange: vi.fn(),
}));
const http = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("@/public/offline-store.js", () => storage);
vi.mock("@/shared/http/bff-client", () => ({ bff: http }));

beforeEach(() => {
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("indexedDB", { deleteDatabase: () => { throw new DOMException("Blocked", "SecurityError"); } });
  vi.stubGlobal("crypto", { subtle: {} });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it("invalidates terminal trips in a paginated dashboard and on confirmed write failures", async () => {
  http.get.mockResolvedValue({ data: { next: "more", results: [
    { id: "ab", status: "ONGOING" }, { id: "cd", status: "COMPLETED" },
  ] } });
  await bffListTrips();
  expect(storage.forgetOffline).toHaveBeenCalledExactlyOnceWith("cd");
  await checkOfflineDenial({ response: { status: 409, data: { error_code: "TRIP_TERMINAL" } } }, "post", "/api/trips/ab/leave");
  expect(storage.forgetOffline).toHaveBeenCalledWith("ab");
});

it("checks JSON blob errors without confusing a missing photo or soft refresh with revocation", async () => {
  const photo = (status: number, payload: object) => checkOfflineDenial({
    response: { status, data: new Blob([JSON.stringify(payload)], { type: "application/json" }) },
  }, "get", "/api/trips/ab/photos/1");
  await photo(401, { code: "refresh_auth_soft_failed" });
  await photo(404, { error_code: "PHOTO_NOT_FOUND" });
  expect(storage.resetOffline).not.toHaveBeenCalled();
  expect(storage.forgetOffline).not.toHaveBeenCalled();
  await photo(404, { error_code: "TRIP_NOT_FOUND" });
  expect(storage.forgetOffline).toHaveBeenCalledExactlyOnceWith("ab");
  await photo(401, { code: "session_expired" });
  expect(storage.resetOffline).toHaveBeenCalledOnce();
});

it("keeps a successful leave successful even when local storage is blocked", async () => {
  storage.forgetOffline.mockRejectedValue(new DOMException("Blocked", "SecurityError"));
  await expect(bffLeaveTrip("ab")).resolves.toBeUndefined();
  storage.notifyOfflineChange.mockImplementation(() => { throw new DOMException("Blocked", "SecurityError"); });
  await expect(bffLeaveTrip("ab")).resolves.toBeUndefined();
});
