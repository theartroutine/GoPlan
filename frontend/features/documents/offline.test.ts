import { afterEach, expect, it, vi } from "vitest";
import { listDocuments, original, type Vault } from "./api";
import { clearDocuments, commitDocument, documentIndex, encryptDocument, removeDocuments } from "@/public/offline-document-store";
import { deniedDocuments, revalidateCopies, saveCopy } from "./offline";

vi.mock("./api", () => ({ listDocuments: vi.fn(), original: vi.fn() }));
vi.mock("@/public/offline-document-store", () => ({
  accountHash: async (id: string) => id,
  documentIndex: vi.fn(async () => ({ account: "viewer", copies: [] })),
  clearDocuments: vi.fn(), removeDocuments: vi.fn(), reconcileDocuments: vi.fn(),
  commitDocument: vi.fn(), encryptDocument: vi.fn(),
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
  expect(removeDocuments).toHaveBeenCalledWith("trip", item.id);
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
  expect(removeDocuments).not.toHaveBeenCalled();
});

it("never starts a background download and separates soft failures from denial", async () => {
  vi.mocked(documentIndex).mockResolvedValue({
    account: "viewer", generation: "one",
    copies: [{ trip: "trip", id: "one", membership: "active", version: 2, revision: "a", saved: 1, locked: false }],
  });
  for (const response of [{ status: 503 }, { status: 401, data: { code: "refresh_auth_soft_failed" } }]) {
    vi.mocked(listDocuments).mockRejectedValueOnce({ response });
    await revalidateCopies(new AbortController().signal);
  }
  expect(listDocuments).toHaveBeenCalledTimes(2);
  expect(original).not.toHaveBeenCalled();
  expect(clearDocuments).not.toHaveBeenCalled();
  expect(removeDocuments).not.toHaveBeenCalled();
  await deniedDocuments("trip", { response: { status: 404 } });
  expect(removeDocuments).toHaveBeenCalledWith("trip", undefined);
  await deniedDocuments("trip", { response: { status: 401 } });
  expect(clearDocuments).toHaveBeenCalledOnce();
});

it("does not erase unrelated files when only the selected original disappears", async () => {
  vi.mocked(listDocuments).mockResolvedValue(vault);
  vi.mocked(original).mockRejectedValueOnce({ response: { status: 404 } });
  await expect(save()).rejects.toBeDefined();
  expect(removeDocuments).toHaveBeenCalledWith("trip", item.id);
  expect(commitDocument).not.toHaveBeenCalled();
});
