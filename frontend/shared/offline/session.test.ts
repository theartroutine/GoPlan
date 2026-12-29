import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { tokenManager } from "@/features/auth/infrastructure/token-manager";
import { bffListTrips, bffLeaveTrip } from "@/features/trips/infrastructure/trips-api";
import { bindOfflineAccount, checkOfflineDenial, clearOfflineAccount } from "./session";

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

afterEach(async () => {
  tokenManager.clear();
  await clearOfflineAccount();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it.each(["itineraries", "documents"])("batches terminal trips once per store and waits for %s", async (store) => {
  storage.accountId.mockResolvedValue("owner");
  storage.bindOffline.mockResolvedValue({ records: [] });
  files.bindDocuments.mockResolvedValue(undefined);
  await bindOfflineAccount("viewer");
  const data = { next: "more", results: [
    { id: "ab", status: "ONGOING" }, { id: "cd", status: "COMPLETED" },
    { id: "ef", status: "CANCELLED" }, { id: "cd", status: "COMPLETED" },
  ] };
  http.get.mockResolvedValue({ config: { offlineAccount: "owner" }, data });
  const removal = Promise.withResolvers<void>();
  const pending = store === "itineraries" ? storage.forgetOffline : files.removeDocuments;
  pending.mockReturnValue(removal.promise);
  const done = vi.fn();
  const page = bffListTrips().then(done);
  await vi.waitFor(() => expect(files.removeDocuments).toHaveBeenCalledOnce());
  expect(done).not.toHaveBeenCalled();
  const trips = new Set(["cd", "ef"]);
  expect(storage.forgetOffline).toHaveBeenCalledExactlyOnceWith(trips, "owner");
  expect(files.removeDocuments).toHaveBeenCalledWith(trips, undefined, "owner");
  expect(storage.notifyOfflineChange).toHaveBeenCalledTimes(2);
  removal.resolve();
  await page;
  expect(done).toHaveBeenCalledWith(data);
});

it("skips storage for active pages and failed reads", async () => {
  http.get.mockResolvedValueOnce({ data: { results: [{ id: "ab", status: "PLANNING" }] } })
    .mockRejectedValueOnce(new Error("Offline"));
  await bffListTrips();
  await expect(bffListTrips()).rejects.toThrow("Offline");
  expect(storage.notifyOfflineChange).not.toHaveBeenCalled();
  expect(storage.forgetOffline).not.toHaveBeenCalled();
  expect(files.removeDocuments).not.toHaveBeenCalled();
});

it("fails closed only for the damaged store without losing the page", async () => {
  const deleteDatabase = vi.fn();
  vi.stubGlobal("indexedDB", { deleteDatabase });
  const data = { results: [{ id: "ab", status: "COMPLETED" }, { id: "cd", status: "CANCELLED" }] };
  http.get.mockResolvedValue({ data });
  storage.forgetOffline.mockRejectedValue(new Error("Damaged snapshot"));
  await expect(bffListTrips()).resolves.toBe(data);
  expect(deleteDatabase).toHaveBeenCalledExactlyOnceWith("goplan-itineraries");
  expect(files.removeDocuments).toHaveBeenCalledOnce();
});

it("invalidates a single trip on confirmed write failures", async () => {
  await checkOfflineDenial({ response: { status: 409, data: { error_code: "TRIP_TERMINAL" } } }, "post", "/api/trips/ab/leave");
  expect(storage.forgetOffline).toHaveBeenCalledExactlyOnceWith(new Set(["ab"]), undefined);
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
  expect(storage.forgetOffline).toHaveBeenCalledExactlyOnceWith(new Set(["ab"]), undefined);
  expect(files.removeDocuments).toHaveBeenCalledExactlyOnceWith(new Set(["ab"]), undefined, undefined);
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
  expect(storage.forgetOffline).toHaveBeenCalledExactlyOnceWith(new Set(["ab"]), undefined);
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

it("ignores a late terminal page after an account switch", async () => {
  storage.accountId.mockResolvedValue("new-owner");
  storage.bindOffline.mockResolvedValue({ records: [] });
  files.bindDocuments.mockResolvedValue(undefined);
  await bindOfflineAccount("viewer");
  const data = { results: [{ id: "ab", status: "CANCELLED" }] };
  http.get.mockResolvedValue({ config: { offlineAccount: "previous-owner" }, data });
  await expect(bffListTrips()).resolves.toBe(data);
  expect(storage.notifyOfflineChange).not.toHaveBeenCalled();
  expect(storage.forgetOffline).not.toHaveBeenCalled();
  expect(files.removeDocuments).not.toHaveBeenCalled();
});

it.each([true, false])("scopes a page requested before offline binding to its session (switched: %s)", async (switched) => {
  tokenManager.set("first-session");
  const config = { offlineAccount: undefined, authSessionVersion: tokenManager.version() };
  const data = { results: [{ id: "ab", status: "COMPLETED" }] };
  const response = Promise.withResolvers<{ config: typeof config; data: typeof data }>();
  http.get.mockReturnValue(response.promise);
  const page = bffListTrips();

  if (switched) tokenManager.set("second-session");
  storage.accountId.mockResolvedValue("viewer");
  storage.bindOffline.mockResolvedValue({ records: [] });
  files.bindDocuments.mockResolvedValue(undefined);
  await bindOfflineAccount("viewer");
  response.resolve({ config, data });
  await expect(page).resolves.toBe(data);
  if (switched) {
    expect(storage.notifyOfflineChange).not.toHaveBeenCalled();
    expect(storage.forgetOffline).not.toHaveBeenCalled();
    expect(files.removeDocuments).not.toHaveBeenCalled();
  } else {
    expect(storage.forgetOffline).toHaveBeenCalledExactlyOnceWith(new Set(["ab"]), "viewer");
    expect(files.removeDocuments).toHaveBeenCalledExactlyOnceWith(new Set(["ab"]), undefined, "viewer");
  }
});
