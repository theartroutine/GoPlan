import { afterEach, expect, it, vi } from "vitest";
import { requireOfflineShell } from "@/shared/offline/register";
import { listDocuments, original, type Vault } from "./api";
import { beginDocumentCheck, commitDocument, documentIndex, encryptDocument, reconcileDocuments } from "@/public/offline-document-store";
import { readVault, revalidateCopies, saveCopy } from "./offline";

vi.mock("@/shared/offline/session", () => ({ offlineOwner: () => "viewer" }));
vi.mock("@/public/offline-store", () => ({ accountId: async (id: string) => id }));
vi.mock("@/shared/offline/register", () => ({ requireOfflineShell: vi.fn() }));
vi.mock("@/features/auth/infrastructure/auth-api", () => ({ bffMe: async () => ({ user: { id: "viewer" } }) }));
vi.mock("./api", () => ({ listDocuments: vi.fn(), original: vi.fn() }));
vi.mock("@/public/offline-document-store", () => ({
  documentIndex: vi.fn(async () => ({ account: "viewer", copies: [] })),
  beginDocumentCheck: vi.fn(async () => 1), reconcileDocuments: vi.fn(async () => {}),
  commitDocument: vi.fn(), reserveDocument: vi.fn(), cancelDocument: vi.fn(async () => {}),
  encryptDocument: vi.fn(async () => ({ copy: { revision: "pending" } })),
}));

const item = {
  id: "one", name: "pass.png", content_type: "image/png", size: 1,
  activity_id: null, shared: true, is_owner: false, version: 2,
};
const vault: Vault = { viewer_id: "viewer", membership_id: "active", documents: [item], activities: [], terminal: false };
const save = (signal = new AbortController().signal) => saveCopy("trip", vault, item, "", signal);

afterEach(() => vi.resetAllMocks());

it.each([
  { viewer_id: "other" }, { membership_id: "rejoined" }, { documents: [] }, { terminal: true },
  { documents: [{ ...item, version: 3 }] },
])("requires current access before requesting an original and again before commit", async (change) => {
  const stale = { ...vault, ...change };
  vi.mocked(listDocuments).mockResolvedValueOnce(stale).mockResolvedValueOnce(vault).mockResolvedValueOnce(stale);
  await expect(save()).rejects.toThrow();
  expect(original).not.toHaveBeenCalled();
  await expect(save()).rejects.toThrow();
  expect(original).toHaveBeenCalledOnce();
  expect(commitDocument).not.toHaveBeenCalled();
  if (stale.viewer_id === "viewer") expect(reconcileDocuments).toHaveBeenCalledWith("trip", "viewer", stale, 1);
});

it("cancels an in-flight save without replacing a previous copy", async () => {
  const controller = new AbortController();
  vi.mocked(listDocuments).mockResolvedValue(vault);
  vi.mocked(original).mockImplementation(async () => {
    controller.abort();
    return new Blob();
  });
  await expect(save(controller.signal)).rejects.toThrow();
  expect(encryptDocument).not.toHaveBeenCalled();
  expect(commitDocument).not.toHaveBeenCalled();
  expect(reconcileDocuments).not.toHaveBeenCalledWith("trip", "viewer", null, 1);
});

it("never starts a background download or removes copies after a transient failure", async () => {
  vi.mocked(documentIndex).mockResolvedValue({
    account: "viewer", generation: "one", sequence: 0, pending: [],
    copies: [{ trip: "10000000-0000-4000-8000-000000000001", id: "one", membership: "active", version: 2, revision: "a", saved: 1, verified: 0, barrier: 0, locked: false }],
  });
  for (const response of [{ status: 503 }, { status: 401, data: { code: "refresh_auth_soft_failed" } }]) {
    vi.mocked(listDocuments).mockRejectedValueOnce({ response });
    await revalidateCopies("viewer", new AbortController().signal);
  }
  expect(listDocuments).toHaveBeenCalledTimes(2);
  expect(original).not.toHaveBeenCalled();
  expect(reconcileDocuments).not.toHaveBeenCalled();
});

it("requires a document-capable shell before any private request", async () => {
  vi.mocked(requireOfflineShell).mockRejectedValueOnce(new Error("Old worker"));
  await expect(save()).rejects.toThrow("Old worker");
  expect(requireOfflineShell).toHaveBeenCalledWith("documents");
  expect(listDocuments).not.toHaveBeenCalled();
  expect(original).not.toHaveBeenCalled();
});

it("does not lock or check a different account from an old tab", async () => {
  vi.mocked(documentIndex).mockResolvedValue({
    account: "other", generation: "two", sequence: 0, pending: [],
    copies: [{ trip: "10000000-0000-4000-8000-000000000001", id: "one", membership: "active", version: 2, revision: "a", saved: 1, verified: 0, barrier: 0, locked: false }],
  });
  await revalidateCopies("viewer", new AbortController().signal);
  expect(beginDocumentCheck).not.toHaveBeenCalled();
  expect(listDocuments).not.toHaveBeenCalled();
});

it("limits denied lists to copies present at the start of that check", async () => {
  vi.mocked(listDocuments).mockRejectedValue({ response: { status: 404 } });
  await expect(readVault("trip", new AbortController().signal)).rejects.toBeDefined();
  expect(reconcileDocuments).toHaveBeenCalledWith("trip", "viewer", null, 1);
});
