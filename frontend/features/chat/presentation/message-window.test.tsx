import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ChatMessage } from "@/features/chat/domain/types";
import { MessageList } from "@/features/chat/presentation/message-list";
import { messageOffsets, rowAt } from "@/features/chat/presentation/message-window";
import { TripChatContinuityProvider } from "./trip-chat-continuity";

const CURRENT_USER_ID = "user-self";

function makeMessage(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: "m-1",
    trip_id: "trip-1",
    sender: {
      id: CURRENT_USER_ID,
      display_name: "Me",
      identify_tag: null,
      avatar_url: null,
    },
    sender_kind: "USER",
    ai_status: null,
    content: "hello",
    client_message_id: null,
    created_at: "2026-05-08T10:00:00Z",
    updated_at: "2026-05-08T10:00:00Z",
    change_sequence: 1,
    is_deleted_for_everyone: false,
    deleted_for_everyone_at: null,
    deleted_for_everyone_by_id: null,
    delete_for_everyone_until: "2026-05-08T10:05:00Z",
    can_delete_for_everyone: true,
    reactions: [],
    action_drafts: [],
    ...overrides,
  };
}

function history(length: number) {
  return Array.from({ length }, (_, i) => makeMessage({ id: String(i), content: `Stop ${i}` }));
}

function props() {
  return {
    messages: history(250),
    currentUserId: CURRENT_USER_ID,
    pendingClientIds: new Set<string>(),
    failedClientIds: new Set<string>(),
    hasMoreOlder: true,
    isLoadingOlder: false,
    onLoadOlder: vi.fn(),
    onRetry: vi.fn(),
    onHideMessagesForMe: vi.fn(),
  };
}

describe("long chat history", () => {
  it("opens on the latest page without mounting or requesting all earlier rows", () => {
    const room = props();
    render(<MessageList {...room} />);
    expect(screen.getByText("Stop 249")).toBeInTheDocument();
    expect(screen.getAllByTestId("chat-message").length).toBeLessThan(80);
    expect(screen.queryByText("Stop 0")).toBeNull();
    expect(room.onLoadOlder).not.toHaveBeenCalled();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([false, true])("reloads earlier pages to resume a bubble unless the reader moves (scroll: %s)", (moves) => {
    const room = props();
    const messages = history(60);
    const trip = (page: ChatMessage[] | null, scope = "one") => (
      <TripChatContinuityProvider key={scope}>
        {page && <MessageList {...room} messages={page} />}
      </TripChatContinuityProvider>
    );
    function measure() {
      const region = screen.getByRole("region");
      Object.defineProperties(region, { clientHeight: { value: 400 }, scrollHeight: { value: 4800 } });
      vi.spyOn(screen.getByRole("list"), "getBoundingClientRect")
        .mockImplementation(() => new DOMRect(0, -region.scrollTop));
      return region;
    }
    const view = render(trip(messages));
    fireEvent.scroll(measure(), { target: { scrollTop: 804 } });
    view.rerender(trip(null));
    view.rerender(trip(messages.slice(30)));
    expect(screen.queryByText("Stop 10")).toBeNull();
    expect(room.onLoadOlder).toHaveBeenCalledOnce();
    const current = measure();
    if (moves) {
      fireEvent.wheel(current);
      fireEvent.scroll(current, { target: { scrollTop: 405 } });
    }
    view.rerender(trip([makeMessage({ id: "earlier" }), ...messages]));
    // Either the saved bubble or the new reading position, shifted by the prepended rows.
    expect(current.scrollTop).toBe(moves ? 405 + 31 * 80 : 804 + 80);
    expect(room.onLoadOlder).toHaveBeenCalledOnce();
    view.rerender(trip(messages.slice(45), "two"));
    expect(room.onLoadOlder).toHaveBeenCalledOnce();
  });

  it("continues following the latest message on return without loading earlier pages", () => {
    const room = props();
    const trip = (page: ChatMessage[] | null) => (
      <TripChatContinuityProvider>
        {page && <MessageList {...room} messages={page} />}
      </TripChatContinuityProvider>
    );
    const view = render(trip(history(30)));
    const region = screen.getByRole("region");
    Object.defineProperties(region, { clientHeight: { value: 400 }, scrollHeight: { value: 2400 } });
    fireEvent.scroll(region, { target: { scrollTop: 2000 } });
    view.rerender(trip(null));
    view.rerender(trip(history(60).slice(30)));
    expect(screen.getByText("Stop 59")).toBeVisible();
    expect(room.onLoadOlder).not.toHaveBeenCalled();
  });

  it("looks up variable heights at exact boundaries and clamps outside the transcript", () => {
    const { offsets, indexes } = messageOffsets(history(3), new Map([["0", 31.5], ["2", 400]]));
    expect(offsets).toEqual([0, 31.5, 111.5, 511.5]);
    expect(indexes.get("2")).toBe(2);
    expect([-5, 31, 31.5, 110, 111.5, 600].map(y => rowAt(offsets, y))).toEqual([0, 0, 1, 1, 2, 2]);
  });

  it("exposes adjacent rows to assistive navigation, including in read-only rooms", () => {
    render(<MessageList {...props()} onHideMessagesForMe={undefined} />);
    const first = Number(screen.getAllByRole("listitem")[0].getAttribute("aria-posinset"));
    fireEvent.click(screen.getByRole("button", { name: "Show previous messages" }));
    expect(document.activeElement).toHaveAttribute("aria-posinset", String(first - 1));
    expect(document.activeElement).toHaveAttribute("aria-setsize", "250");
    fireEvent.click(screen.getByRole("button", { name: "Show next messages" }));
    expect(document.activeElement).toHaveAttribute("role", "listitem");
  });

  it("keeps keyboard focus and selection across a jump, then clears both on trip switch", () => {
    const room = props();
    const { rerender } = render(<MessageList {...room} tripId="first" />);
    const region = screen.getByRole("region");
    Object.defineProperties(region, { clientHeight: { value: 400 }, scrollHeight: { value: 20000 } });
    const last = screen.getAllByRole("group").at(-1);
    act(() => last?.focus());
    const select = screen.getByRole("button", { name: "Select message" });
    act(() => select.focus());
    fireEvent.click(select);
    const selected = screen.getByRole("button", { pressed: true });
    fireEvent.scroll(region, { target: { scrollTop: 0 } });
    expect(screen.getByText("Stop 0")).toBeInTheDocument();
    expect(selected).toHaveFocus();
    expect(screen.queryByText("Stop 120")).toBeNull();
    expect(room.onLoadOlder).not.toHaveBeenCalled();
    fireEvent.wheel(region);
    fireEvent.scroll(region);
    fireEvent.scroll(region);
    expect(room.onLoadOlder).toHaveBeenCalledOnce();
    rerender(<MessageList {...room} tripId="second" />);
    expect(selected).not.toBeInTheDocument();
    expect(screen.queryByText("1 selected")).toBeNull();
    expect(screen.queryByText("Stop 0")).toBeNull();
  });

  it("jumps directly to the ends without taking over nested keyboard controls", () => {
    render(<MessageList {...props()} />);
    const region = screen.getByRole("region");
    Object.defineProperty(region, "scrollHeight", { value: 20000 });
    expect(fireEvent.keyDown(region, { key: "End" })).toBe(false);
    expect(region.scrollTop).toBe(20000);
    expect(fireEvent.keyDown(screen.getAllByRole("group")[0], { key: "Home" })).toBe(true);
    expect(region.scrollTop).toBe(20000);
    expect(fireEvent.keyDown(region, { key: "Home" })).toBe(false);
    expect(region.scrollTop).toBe(0);
  });

  it("follows changes at the bottom without snapping back on unrelated hover renders", () => {
    const room = props();
    const { rerender } = render(<MessageList {...room} />);
    const region = screen.getByRole("region");
    const list = screen.getByRole("list");
    let height = 20000;
    Object.defineProperties(region, {
      clientHeight: { value: 400 },
      scrollHeight: { get: () => height },
    });
    vi.spyOn(list, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, -region.scrollTop));
    fireEvent.scroll(region, { target: { scrollTop: 19540 } });
    fireEvent.mouseEnter(screen.getByText("Stop 249"));
    expect(region.scrollTop).toBe(19540);
    height += 50;
    rerender(<MessageList {...room} isAITyping />);
    expect(region.scrollTop).toBe(height);
    height += 80;
    rerender(<MessageList {...room} messages={history(251)} />);
    expect(region.scrollTop).toBe(height);
  });

  it("accounts for a tighter sender group when the first bubble gains a predecessor", () => {
    const room = props();
    const messages = history(10);
    const { rerender } = render(<MessageList {...room} messages={messages} />);
    const region = screen.getByRole("region");
    const list = screen.getByRole("list");
    Object.defineProperties(region, { clientHeight: { value: 400 }, scrollHeight: { value: 800 } });
    vi.spyOn(list, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, -region.scrollTop));
    const first = screen.getAllByRole("group")[0];
    const top = vi.spyOn(first, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 12));
    fireEvent.scroll(region, { target: { scrollTop: 0 } });
    top.mockReturnValue(new DOMRect(0, 2));
    rerender(<MessageList {...room} messages={[makeMessage({ id: "older" }), ...messages]} />);
    expect(region.scrollTop).toBe(70);
  });

  it("anchors a reader through a concurrent append, prepend and late resize, ignoring stale observers", () => {
    let resize = () => {};
    const disconnect = vi.fn();
    const Original = globalThis.ResizeObserver;
    class TestObserver extends Original {
      constructor(callback: ResizeObserverCallback) {
        super(callback);
        resize = () => callback([], this);
      }
      disconnect = disconnect;
    }
    globalThis.ResizeObserver = TestObserver;
    try {
      const room = props();
      const { rerender, unmount } = render(<MessageList {...room} />);
      const region = screen.getByRole("region");
      const list = screen.getByRole("list");
      Object.defineProperties(region, { clientHeight: { value: 400 }, scrollHeight: { value: 20000 } });
      vi.spyOn(list, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, -region.scrollTop));
      fireEvent.scroll(region, { target: { scrollTop: 8004 } });
      const old = resize;
      const messages = [makeMessage({ id: "older" }), ...history(251)];
      rerender(<MessageList {...room} messages={messages} isAITyping />);
      expect(region.scrollTop).toBe(8084);
      const above = screen.getByText("Stop 99").closest('[role="listitem"]');
      if (!above) throw new Error("Missing overscan row");
      vi.spyOn(above, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 140));
      act(() => resize());
      expect(region.scrollTop).toBe(8144);
      act(() => old());
      expect(region.scrollTop).toBe(8144);
      const final = resize;
      disconnect.mockClear();
      unmount();
      expect(disconnect).toHaveBeenCalledOnce();
      act(() => final());
    } finally {
      globalThis.ResizeObserver = Original;
    }
  });
});
