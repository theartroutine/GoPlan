import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { FriendUser } from "@/features/friends/domain/types";

import { FriendSearchContent } from "./friend-search-content";

const api = vi.hoisted(() => ({ bffSearchUser: vi.fn(), bffSendRequest: vi.fn() }));
vi.mock("@/features/friends/infrastructure/friends-api", () => api);

const HINT = /3 to 24 letters/;

function user(tag: string): FriendUser {
  return { id: tag, display_name: `User ${tag}`, identify_tag: tag, avatar_url: null };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

function setup() {
  render(<FriendSearchContent />);
  return screen.getByRole("textbox", { name: "Friend tag" });
}

async function type(field: HTMLElement, value: string, wait = 0) {
  fireEvent.change(field, { target: { value } });
  if (wait) await act(async () => vi.advanceTimersByTimeAsync(wait));
}

beforeEach(() => {
  vi.useFakeTimers();
  api.bffSearchUser.mockReset();
  api.bffSendRequest.mockReset();
});

afterEach(() => { vi.useRealTimers(); });

describe("incomplete tags", () => {
  it("never auto-searches or shows an error while a tag is being typed", async () => {
    const field = setup();
    for (const partial of ["mi", "min", "minh", "minh#", "minh#AB", "minh#ABC12", "minh#ABC1234"]) {
      await type(field, partial, 500);
    }
    expect(api.bffSearchUser).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(field).not.toHaveAttribute("aria-invalid", "true");
  });

  it("shows format guidance on Enter without calling the API", async () => {
    const field = setup();
    await type(field, "minh#AB");
    fireEvent.keyDown(field, { key: "Enter" });
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(api.bffSearchUser).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(HINT);
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(field).toHaveAccessibleDescription(HINT);
  });

  it("shows format guidance from the Search button and clears it on the next edit", async () => {
    const field = setup();
    await type(field, "mi");
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(api.bffSearchUser).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(HINT);

    await type(field, "min", 500);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(api.bffSearchUser).not.toHaveBeenCalled();
  });

  it("keeps Search disabled for an empty field", () => {
    const field = setup();
    expect(screen.getByRole("button", { name: "Search" })).toBeDisabled();
    fireEvent.change(field, { target: { value: "   " } });
    expect(screen.getByRole("button", { name: "Search" })).toBeDisabled();
  });
});

describe("valid tags", () => {
  it("auto-searches once with the normalized tag after the debounce", async () => {
    api.bffSearchUser.mockResolvedValue({ user: user("minh#ABC123") });
    const field = setup();
    await type(field, " Minh#abc123 ", 299);
    expect(api.bffSearchUser).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(api.bffSearchUser).toHaveBeenCalledOnce();
    expect(api.bffSearchUser).toHaveBeenCalledWith("minh#ABC123", expect.any(AbortSignal));
    expect(screen.getByRole("group", { name: "User minh#ABC123" })).toBeInTheDocument();
  });

  it("searches a pasted tag once", async () => {
    api.bffSearchUser.mockResolvedValue({ user: null });
    const field = setup();
    await type(field, "\tsam # tag123\n", 500);
    expect(api.bffSearchUser).toHaveBeenCalledExactlyOnceWith("sam#TAG123", expect.any(AbortSignal));
    expect(screen.getByRole("status")).toHaveTextContent("No user found");
  });

  it("does not search again when only whitespace or case changes", async () => {
    api.bffSearchUser.mockResolvedValue({ user: user("minh#ABC123") });
    const field = setup();
    await type(field, "minh#ABC123", 500);
    await type(field, "minh#abc123 ", 500);
    expect(screen.getByRole("button", { name: "Search" })).toBeDisabled();
    fireEvent.keyDown(field, { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(api.bffSearchUser).toHaveBeenCalledOnce();
    expect(screen.getByRole("group", { name: "User minh#ABC123" })).toBeInTheDocument();
  });

  it("only searches the tag that settles during quick edits", async () => {
    api.bffSearchUser.mockResolvedValue({ user: user("minh#ABC124") });
    const field = setup();
    await type(field, "minh#ABC123", 100);
    await type(field, "minh#ABC12", 100);
    await type(field, "minh#ABC124", 500);
    expect(api.bffSearchUser).toHaveBeenCalledExactlyOnceWith("minh#ABC124", expect.any(AbortSignal));
  });

  it("drops a late result after the tag changes", async () => {
    const first = deferred<{ user: FriendUser | null }>();
    api.bffSearchUser
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce({ user: user("sam#TAG456") });
    const field = setup();
    await type(field, "minh#ABC123", 300);
    const firstSignal = api.bffSearchUser.mock.calls[0][1] as AbortSignal;

    await type(field, "sam#TAG456", 300);
    expect(firstSignal.aborted).toBe(true);
    await act(async () => { first.resolve({ user: user("minh#ABC123") }); });

    expect(api.bffSearchUser).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("group", { name: "User sam#TAG456" })).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "User minh#ABC123" })).not.toBeInTheDocument();
  });

  it("does not start a second request for the tag already in flight", async () => {
    const pending = deferred<{ user: FriendUser | null }>();
    api.bffSearchUser.mockReturnValue(pending.promise);
    const field = setup();
    await type(field, "minh#ABC123", 300);
    fireEvent.keyDown(field, { key: "Enter" });
    await type(field, "minh#ABC123 ", 500);
    expect(api.bffSearchUser).toHaveBeenCalledOnce();
    await act(async () => { pending.resolve({ user: null }); });
    expect(screen.getByRole("status")).toHaveTextContent("No user found");
  });
});

describe("failures", () => {
  it("submitting before the debounce expires does not replay a throttled search", async () => {
    api.bffSearchUser.mockRejectedValue({ response: { status: 429, data: { detail: "internal" } } });
    const field = setup();
    await type(field, "sam#TAG123");
    fireEvent.keyDown(field, { key: "Enter" });
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(api.bffSearchUser).toHaveBeenCalledOnce();
    expect(screen.getByRole("alert")).toHaveTextContent("Too many searches");
    expect(screen.getByRole("alert")).not.toHaveTextContent("internal");
    expect(field).toHaveValue("sam#TAG123");
  });

  it("shows a retryable network error and only retries on request", async () => {
    api.bffSearchUser
      .mockRejectedValueOnce(new Error("Network Error"))
      .mockResolvedValueOnce({ user: user("sam#TAG123") });
    const field = setup();
    await type(field, "sam#TAG123", 500);
    expect(screen.getByRole("alert")).toHaveTextContent("Search failed. Please try again.");
    expect(field).not.toHaveAttribute("aria-invalid", "true");

    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(api.bffSearchUser).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(api.bffSearchUser).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("group", { name: "User sam#TAG123" })).toBeInTheDocument();
  });
});
