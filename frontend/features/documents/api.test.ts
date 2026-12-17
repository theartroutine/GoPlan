import { afterEach, expect, it, vi } from "vitest";
import { bff } from "@/shared/http/bff-client";
import { uploadDocument } from "./api";

vi.mock("@/shared/http/bff-client", () => ({ bff: { post: vi.fn() } }));

afterEach(() => { vi.resetAllMocks(); });

it("only adds the multipart share field after an explicit opt-in", async () => {
  const file = new File(["a"], "ticket.png", { type: "image/png" });
  const signal = new AbortController().signal;
  await uploadDocument("trip", file, "", false, signal);
  await uploadDocument("trip", file, "ferry", true, signal);
  const [[privatePath, privateBody], [, sharedBody]] = vi.mocked(bff.post).mock.calls;
  expect(privatePath).toBe("/api/trips/trip/documents");
  expect(privateBody).toBeInstanceOf(FormData);
  expect([...(privateBody as FormData).keys()]).toEqual(["file"]);
  expect(Object.fromEntries((sharedBody as FormData).entries())).toEqual({
    file: expect.any(File), activity_id: "ferry", shared: "true",
  });
});
