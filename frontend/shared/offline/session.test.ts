import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { bffListTrips, bffLeaveTrip } from "@/features/trips/infrastructure/trips-api";
import { bindOfflineAccount, checkOfflineDenial } from "./session";

const storage = vi.hoisted(() => ({
  accountId: vi.fn(), bindOffline: vi.fn(), forgetOffline: vi.fn(), resetOffline: vi.fn(), notifyOfflineChange: vi.fn(),
}));
const files = vi.hoisted(() => ({ bindDocuments: vi.fn(), clearDocuments: vi.fn(), removeDocuments: vi.fn(), database: "documents" }));
vi.mock("@/public/offline-document-store", () => files);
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

it("keeps both offline copies when a captain removes someone who already left", async () => {
  const remove = (code: string) => checkOfflineDenial(
    { response: { status: 404, data: { error_code: code } } }, "delete", "/api/trips/ab/members/cd",
  );
  await remove("MEMBER_NOT_FOUND");
  expect(storage.forgetOffline).not.toHaveBeenCalled();
  expect(files.removeDocuments).not.toHaveBeenCalled();
  expect(storage.resetOffline).not.toHaveBeenCalled();
  // Real access loss on the same request still clears the itinerary and documents.
  await remove("TRIP_NOT_FOUND");
  expect(storage.forgetOffline).toHaveBeenCalledExactlyOnceWith("ab");
  expect(files.removeDocuments).toHaveBeenCalledExactlyOnceWith("ab", undefined, undefined);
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

it("scopes original denials to that copy and removes all files on confirmed session loss", async () => {
  const expired = vi.fn();
  window.addEventListener("goplan:session-expired", expired);
  const denied = { response: { status: 404 } };
  await checkOfflineDenial(denied, "get", "/api/trips/ab/documents/cd/original");
  expect(files.removeDocuments).toHaveBeenCalledExactlyOnceWith("ab", "cd", undefined);
  expect(storage.forgetOffline).not.toHaveBeenCalled();
  await checkOfflineDenial(denied, "get", "/api/trips/ab/documents/cd/original", "previous");
  await checkOfflineDenial(denied, "get", "/api/trips/ab", "previous");
  expect(files.removeDocuments).toHaveBeenCalledOnce();
  await checkOfflineDenial({ response: { status: 401, data: { code: "refresh_auth_soft_failed" } } });
  await checkOfflineDenial({ response: { status: 401 } }, "get", "/api/trips/ab", "previous");
  expect(files.clearDocuments).not.toHaveBeenCalled();
  expect(expired).not.toHaveBeenCalled();
  await checkOfflineDenial({ response: { status: 401 } });
  window.removeEventListener("goplan:session-expired", expired);
  expect(expired).toHaveBeenCalledOnce();
  expect(files.clearDocuments).toHaveBeenCalledOnce();
});

it("keeps an itinerary if only the document store is damaged", async () => {
  storage.accountId.mockResolvedValue("owner");
  storage.bindOffline.mockResolvedValue({ records: [{ tripId: "ab" }] });
  files.bindDocuments.mockRejectedValue(new Error("Blocked"));
  await expect(bindOfflineAccount("viewer", true)).resolves.toEqual([{ tripId: "ab" }]);
  expect(files.bindDocuments).toHaveBeenCalledWith("owner", true);
  expect(files.clearDocuments).toHaveBeenCalledOnce();
  expect(storage.resetOffline).not.toHaveBeenCalled();
});
