import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import * as dates from "@/features/trips/domain/date-only";
import { TripInvalidations, type TripListener } from "@/features/trips/presentation/trip-invalidation";
import { removeDocuments } from "@/public/offline-document-store";
import { changeDocument, listDocuments, original, uploadDocument, type TripDocument } from "./api";
import * as fields from "./document-fields";
import { DocumentsPanel } from "./trip-documents";
import { useDocuments } from "./use-documents";

vi.mock("@/public/offline-document-store", () => ({
  documentIndex: async () => ({ copies: [] }), reconcileDocuments: vi.fn(), removeDocuments: vi.fn(),
}));
vi.mock("./api", () => ({ changeDocument: vi.fn(), listDocuments: vi.fn(), original: vi.fn(), uploadDocument: vi.fn() }));

const item: TripDocument = {
  id: "one", name: "boarding.png", content_type: "image/png", size: 1,
  activity_id: null, shared: true, is_owner: false, version: 1,
};
const vault = { viewer_id: "viewer", membership_id: "membership", documents: [item], activities: [], terminal: false };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

it("skips unchanged rows and activity dates while typing and remounts only returning rows", async () => {
  const icon = vi.spyOn(fields, "FileIcon");
  const date = vi.spyOn(dates, "formatDateOnly");
  vi.mocked(listDocuments).mockResolvedValue({
    ...vault, activities: [{ id: "train", title: "Train", date: "2026-12-13" }],
    documents: [item, { ...item, id: "two", name: "booking.png" }],
  });
  render(<DocumentsPanel tripId="trip" />);
  const search = await screen.findByRole("textbox", { name: "Search documents" });
  expect(icon).toHaveBeenCalled();
  expect(date).toHaveBeenCalled();
  icon.mockClear();
  date.mockClear();
  fireEvent.change(search, { target: { value: "bo" } });
  fireEvent.change(search, { target: { value: "boa" } });
  expect(screen.getAllByRole("article")).toHaveLength(1);
  expect(icon).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
  expect(screen.getAllByRole("article")).toHaveLength(2);
  expect(icon).toHaveBeenCalledOnce();
  expect(date).not.toHaveBeenCalled();
});

it("uses the current version and owner actions after a filtered row is refreshed", async () => {
  const listeners = new Set<TripListener>();
  const updated = { ...item, version: 2, is_owner: true, shared: false };
  vi.mocked(listDocuments).mockResolvedValueOnce(vault).mockResolvedValue({ ...vault, documents: [updated] });
  render(<TripInvalidations.Provider value={listeners}><DocumentsPanel tripId="trip" /></TripInvalidations.Provider>);
  const search = await screen.findByRole("textbox", { name: "Search documents" });
  fireEvent.change(search, { target: { value: "board" } });
  expect(screen.queryByRole("button", { name: "Manage boarding.png" })).toBeNull();
  await act(async () => listeners.forEach((listener) => listener("timeline")));
  expect(search).toHaveValue("board");
  expect(screen.getByText("Only you")).toBeVisible();
  fireEvent.keyDown(screen.getByRole("button", { name: "Manage boarding.png" }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Share" }));
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Share with trip" })));
  expect(changeDocument).toHaveBeenCalledWith("trip", updated, "toggle", expect.any(AbortSignal));
});

it("revokes previews on shared changes and discards a late download after teardown", async () => {
  const listeners = new Set<TripListener>();
  const release = vi.fn();
  const create = vi.fn(() => "blob:local");
  vi.stubGlobal("URL", { createObjectURL: create, revokeObjectURL: release });
  vi.mocked(listDocuments).mockResolvedValue(vault);
  const blob = new Blob(["a"], { type: "image/png" });
  vi.mocked(original).mockResolvedValue(blob);
  const view = renderHook(() => useDocuments("trip"), {
    wrapper: ({ children }) => <TripInvalidations.Provider value={listeners}>{children}</TripInvalidations.Provider>,
  });
  await act(async () => {});
  await act(async () => view.result.current.open(item, false));
  expect(view.result.current.preview?.url).toBe("blob:local");
  vi.mocked(listDocuments).mockRejectedValueOnce(new Error("offline"));
  await act(async () => listeners.forEach((listener) => listener("documents")));
  expect(release).toHaveBeenCalledWith("blob:local");
  expect(view.result.current.data).toBeNull();
  expect(view.result.current.preview).toBeNull();
  await act(async () => view.result.current.refresh());
  const download = Promise.withResolvers<Blob>();
  vi.mocked(original).mockReturnValueOnce(download.promise);
  act(() => { void view.result.current.open(item, true); });
  view.unmount();
  expect(vi.mocked(original).mock.lastCall?.[2].aborted).toBe(true);
  await act(async () => download.resolve(blob));
  expect(create).toHaveBeenCalledOnce();
});

it("keeps the offline form through a schedule lookup but removes it on a document access change", async () => {
  const listeners = new Set<TripListener>();
  const refresh = Promise.withResolvers<typeof vault>();
  const access = Promise.withResolvers<typeof vault>();
  vi.mocked(listDocuments).mockResolvedValueOnce(vault).mockReturnValueOnce(refresh.promise).mockReturnValueOnce(access.promise);
  render(<TripInvalidations.Provider value={listeners}><DocumentsPanel tripId="trip" /></TripInvalidations.Provider>);
  fireEvent.click(await screen.findByRole("button", { name: "Save for offline" }));
  const input = screen.getByLabelText("Offline passphrase");
  fireEvent.change(input, { target: { value: "synthetic draft" } });
  await act(async () => listeners.forEach((listener) => listener("timeline")));
  expect(screen.getByRole("button", { name: "Encrypt and save" })).toBeDisabled();
  await act(async () => refresh.resolve(vault));
  expect(screen.getByLabelText("Offline passphrase")).toBe(input);
  expect(input).toHaveValue("synthetic draft");
  expect(input).toHaveFocus();
  await act(async () => listeners.forEach((listener) => listener("documents")));
  expect(screen.queryByLabelText("Offline passphrase")).toBeNull();
  await act(async () => access.resolve({ ...vault, documents: [] }));
  expect(screen.queryByText("boarding.png")).toBeNull();
  expect(original).not.toHaveBeenCalled();
});

it("keeps the selected file but requires a new decision when its activity disappears", async () => {
  const listeners = new Set<TripListener>();
  vi.mocked(listDocuments).mockResolvedValueOnce({
    ...vault, activities: [{ id: "ferry", title: "Ferry", date: "2026-12-13" }],
  }).mockResolvedValue(vault);
  render(<TripInvalidations.Provider value={listeners}><DocumentsPanel tripId="trip" /></TripInvalidations.Provider>);
  fireEvent.change(await screen.findByLabelText("Add a private file"), {
    target: { files: [new File(["a"], "ticket.png", { type: "image/png" })] },
  });
  const linkTo = async (name: RegExp) => {
    fireEvent.keyDown(screen.getByRole("button", { name: "Link to activity" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitemradio", { name }));
  };
  await linkTo(/Ferry/);
  const upload = () => screen.getByRole("button", { name: "Upload ticket.png" });
  expect(upload()).toBeEnabled();
  await act(async () => listeners.forEach((listener) => listener("timeline")));
  expect(upload()).toBeDisabled();
  await linkTo(/No activity/);
  expect(upload()).toBeEnabled();
});

it("drops a changed copy even when the follow-up read fails", async () => {
  vi.stubGlobal("indexedDB", {});
  vi.mocked(changeDocument).mockResolvedValue(undefined);
  vi.mocked(listDocuments).mockResolvedValueOnce(vault).mockRejectedValueOnce(new Error("offline"));
  const view = renderHook(() => useDocuments("trip"));
  await act(async () => {});
  await act(async () => view.result.current.change(item, "remove"));
  expect(removeDocuments).toHaveBeenCalledWith("trip", item.id);
  expect(view.result.current.data).toBeNull();
});

it("distinguishes local cleanup failure from a successful server change", async () => {
  vi.stubGlobal("indexedDB", {});
  vi.mocked(changeDocument).mockResolvedValue(undefined);
  vi.mocked(listDocuments).mockResolvedValueOnce(vault).mockResolvedValue({ ...vault, documents: [] });
  vi.mocked(removeDocuments).mockRejectedValueOnce(new Error("Storage blocked"));
  const view = renderHook(() => useDocuments("trip"));
  await act(async () => {});
  await act(async () => view.result.current.change(item, "remove"));
  expect(view.result.current.error).toContain("Original updated");
  expect(view.result.current.data?.documents).toEqual([]);
});


it("filters authorized file names and keeps activity selection separate from new uploads", async () => {
  vi.mocked(listDocuments).mockResolvedValue({
    ...vault, activities: [{ id: "train", title: "Đà Nẵng", date: "2026-12-13" }],
    documents: [item, { ...item, id: "two", name: "Vé tàu.pdf", activity_id: "train",
      content_type: "application/pdf", is_owner: true, shared: false }],
  });
  render(<DocumentsPanel tripId="trip" />);
  const search = await screen.findByRole("textbox", { name: "Search documents" });
  fireEvent.change(search, { target: { value: "VÉ" } });
  expect(screen.queryByText("boarding.png")).toBeNull();
  expect(screen.getByText("Vé tàu.pdf")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Preview" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
  expect(screen.getByText("boarding.png")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Manage boarding.png" })).toBeNull();
  fireEvent.keyDown(screen.getByRole("button", { name: "Filter by activity" }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitemradio", { name: /Đà Nẵng/ }));
  expect(screen.queryByText("boarding.png")).toBeNull();
  fireEvent.change(screen.getByLabelText("Add a private file"), {
    target: { files: [new File(["a"], "ticket.png", { type: "image/png" })] },
  });
  expect(screen.getByRole("button", { name: "Link to activity" })).toHaveTextContent("No activity");
  expect(original).not.toHaveBeenCalled();
});

it("uploads privately unless the uploader explicitly shares this one file", async () => {
  vi.mocked(listDocuments).mockResolvedValue(vault);
  vi.mocked(uploadDocument).mockResolvedValue(undefined);
  render(<DocumentsPanel tripId="trip" />);
  const choose = async (name: string) => fireEvent.change(await screen.findByLabelText("Add a private file"), {
    target: { files: [new File(["a"], name, { type: "image/png" })] },
  });
  const notice = () => screen.queryByText(/including people who join later/);
  await choose("first.png");
  expect(screen.getByRole("radio", { name: /Only you/ })).toBeChecked();
  expect(notice()).toBeNull();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Upload first.png" })));
  expect(vi.mocked(uploadDocument).mock.lastCall?.slice(0, 4)).toEqual(["trip", expect.any(File), "", false]);

  await choose("second.png");
  expect(screen.getByRole("radio", { name: /Only you/ })).toBeChecked();
  const share = screen.getByRole("radio", { name: /Share with trip/ });
  fireEvent.click(share);
  expect(notice()).toHaveTextContent("cannot recall copies already downloaded");
  expect(share).toHaveAccessibleDescription(/join later/);
  expect(screen.queryByRole("button", { name: "Upload second.png" })).toBeNull();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Upload and share second.png" })));
  expect(vi.mocked(uploadDocument).mock.lastCall?.slice(0, 4)).toEqual(["trip", expect.any(File), "", true]);
  expect(screen.queryByRole("dialog")).toBeNull();

  await choose("third.png");
  expect(screen.getByRole("radio", { name: /Only you/ })).toBeChecked();
  expect(notice()).toBeNull();
});

it("never carries a share choice across cancel, a changed file or a failed attempt", async () => {
  vi.mocked(listDocuments).mockResolvedValue(vault);
  vi.mocked(uploadDocument).mockRejectedValueOnce(new Error("offline"));
  render(<DocumentsPanel tripId="trip" />);
  const choose = async (name: string) => fireEvent.change(await screen.findByLabelText("Add a private file"), {
    target: { files: [new File(["a"], name, { type: "image/png" })] },
  });
  const shareChecked = () => (screen.getByRole("radio", { name: /Share with trip/ }) as HTMLInputElement).checked;
  await choose("pass.png");
  fireEvent.click(screen.getByRole("radio", { name: /Share with trip/ }));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  await choose("pass.png");
  expect(shareChecked()).toBe(false);
  fireEvent.click(screen.getByRole("radio", { name: /Share with trip/ }));
  await choose("other.png");
  expect(screen.getByText("other.png")).toBeVisible();
  expect(shareChecked()).toBe(false);
  fireEvent.click(screen.getByRole("radio", { name: /Share with trip/ }));
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Upload and share other.png" })));
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not confirm the change");
  expect(shareChecked()).toBe(false);
  expect(screen.getByRole("button", { name: "Upload other.png" })).toBeEnabled();
  expect(uploadDocument).toHaveBeenCalledOnce();
});

it("retries privately after a failure even when the follow-up read is batched", async () => {
  vi.mocked(listDocuments).mockResolvedValue(vault);
  vi.mocked(uploadDocument).mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined);
  render(<DocumentsPanel tripId="trip" />);
  fireEvent.change(await screen.findByLabelText("Add a private file"), {
    target: { files: [new File(["a"], "pass.png", { type: "image/png" })] },
  });
  fireEvent.click(screen.getByRole("radio", { name: /Share with trip/ }));
  // One act scope batches the failed write and its refresh into a single render.
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Upload and share pass.png" }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(screen.getByRole("alert")).toHaveTextContent("Could not confirm the change");
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Upload pass.png" })));
  expect(vi.mocked(uploadDocument).mock.calls.map((call) => call[3])).toEqual([true, false]);
});
