import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { FriendSearchContent } from "./friend-search-content";

const api = vi.hoisted(() => ({ bffSearchUser: vi.fn() }));
vi.mock("@/features/friends/infrastructure/friends-api", () => api);

afterEach(() => { vi.useRealTimers(); });

it("submitting before the debounce expires does not replay a throttled search", async () => {
  vi.useFakeTimers();
  api.bffSearchUser.mockRejectedValue({ response: { status: 429, data: { detail: "internal" } } });
  render(<FriendSearchContent />);
  const field = screen.getByRole("textbox");
  fireEvent.change(field, { target: { value: "sam#TAG" } });
  fireEvent.keyDown(field, { key: "Enter" });
  await act(async () => vi.advanceTimersByTimeAsync(500));
  expect(api.bffSearchUser).toHaveBeenCalledOnce();
  expect(screen.getByRole("alert")).not.toHaveTextContent("internal");
  expect(field).toHaveValue("sam#TAG");
});
