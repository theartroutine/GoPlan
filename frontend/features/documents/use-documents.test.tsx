import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TripInvalidations, type TripListener } from "@/features/trips/presentation/trip-invalidation";
import { listDocuments, original, type TripDocument } from "./api";
import { TripDocuments } from "./trip-documents";
import { useDocuments } from "./use-documents";

vi.mock("./api", () => ({ listDocuments: vi.fn(), original: vi.fn() }));

const item: TripDocument = {
  id: "one", name: "boarding.png", content_type: "image/png", size: 1,
  activity_id: null, shared: true, is_owner: false, version: 1,
};
const vault = { documents: [item], activities: [], terminal: false };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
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

it("keeps the selected file but requires a new decision when its activity disappears", async () => {
  const listeners = new Set<TripListener>();
  vi.mocked(listDocuments).mockResolvedValueOnce({
    ...vault, activities: [{ id: "ferry", title: "Ferry", date: "2026-12-13" }],
  }).mockResolvedValue(vault);
  render(<TripInvalidations.Provider value={listeners}><TripDocuments tripId="trip" /></TripInvalidations.Provider>);
  fireEvent.click(screen.getByRole("button", { name: /^Documents/ }));
  fireEvent.change(await screen.findByLabelText("Activity"), { target: { value: "ferry" } });
  fireEvent.change(screen.getByLabelText("Add a private file"), {
    target: { files: [new File(["a"], "ticket.png", { type: "image/png" })] },
  });
  const upload = () => screen.getByRole("button", { name: "Upload ticket.png" });
  expect(upload()).toBeEnabled();
  await act(async () => listeners.forEach((listener) => listener("timeline")));
  expect(upload()).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Activity"), { target: { value: "" } });
  expect(upload()).toBeEnabled();
});
