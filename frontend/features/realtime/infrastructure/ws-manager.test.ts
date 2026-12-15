import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { WsMessage } from "@/features/realtime/domain/types";
import { bffRefreshWsTicket, bffWsTicket } from "@/features/realtime/infrastructure/realtime-api";
import {
  WebSocketManager,
  resolveWebSocketBaseUrl,
} from "@/features/realtime/infrastructure/ws-manager";

vi.mock("@/features/realtime/infrastructure/realtime-api", () => ({
  bffWsTicket: vi.fn(),
  bffRefreshWsTicket: vi.fn(),
}));

type WebSocketManagerEmitter = {
  emit: (type: string, data: WsMessage) => void;
};

type WebSocketManagerInternals = {
  ws: WebSocket | null;
  closeSocketForUnload: () => void;
};

describe("WebSocketManager", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("upgrades non-local ws URLs on secure pages", () => {
    expect(resolveWebSocketBaseUrl("ws://api.example.com", "https:")).toBe(
      "wss://api.example.com",
    );
  });

  it("allows local ws URLs for development", () => {
    expect(resolveWebSocketBaseUrl("ws://localhost:8000", "https:")).toBe(
      "ws://localhost:8000",
    );
  });

  it("keeps message listeners registered after disconnect", () => {
    const manager = new WebSocketManager();
    const testManager = manager as unknown as WebSocketManagerEmitter;
    const listener = vi.fn();
    const message: WsMessage = { type: "notification", event: "read_all" };

    const unsubscribe = manager.on("notification", listener);

    manager.disconnect();
    testManager.emit("notification", message);

    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(message);

    unsubscribe();
    testManager.emit("notification", message);

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it.each(["null", "42", '"primitive"', "[]"])(
    "ignores parsed JSON without a string message type: %s",
    async (payload) => {
      class FakeWebSocket {
        static readonly CONNECTING = 0;
        static readonly OPEN = 1;
        static readonly CLOSING = 2;
        static readonly CLOSED = 3;
        static instances: FakeWebSocket[] = [];

        readyState = FakeWebSocket.CONNECTING;
        onopen: ((event: Event) => void) | null = null;
        onmessage: ((event: MessageEvent) => void) | null = null;
        onclose: ((event: CloseEvent) => void) | null = null;
        onerror: ((event: Event) => void) | null = null;
        send = vi.fn();
        close = vi.fn();

        constructor() {
          FakeWebSocket.instances.push(this);
        }
      }
      vi.stubGlobal("WebSocket", FakeWebSocket);
      vi.mocked(bffWsTicket).mockResolvedValueOnce({ ticket: "ticket" });
      const manager = new WebSocketManager();
      const listener = vi.fn();
      manager.on("chat.message", listener);

      manager.connect();
      await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
      const socket = FakeWebSocket.instances[0];

      expect(() => {
        socket.onmessage?.({ data: payload } as MessageEvent);
      }).not.toThrow();
      expect(listener).not.toHaveBeenCalled();

      manager.disconnect();
      vi.unstubAllGlobals();
    },
  );

  it("ignores a late expired-ticket failure after switching accounts", async () => {
    const sockets: FakeSocket[] = [];
    class FakeSocket {
      static CONNECTING = 0;
      static OPEN = 1;
      readyState = 1;
      onopen: (() => void) | null = null;
      onclose: ((event: { code: number }) => void) | null = null;
      close = vi.fn();
      send = vi.fn();
      constructor() { sockets.push(this); }
    }
    vi.stubGlobal("WebSocket", FakeSocket);
    const refresh = Promise.withResolvers<{ ticket: string }>();
    vi.mocked(bffWsTicket).mockResolvedValueOnce({ ticket: "first" }).mockResolvedValueOnce({ ticket: "second" });
    vi.mocked(bffRefreshWsTicket).mockReturnValueOnce(refresh.promise);
    const manager = new WebSocketManager();
    manager.connect();
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0].onclose?.({ code: 4002 });
    manager.disconnect();
    manager.connect();
    await vi.waitFor(() => expect(sockets).toHaveLength(2));
    sockets[1].onopen?.();
    refresh.reject({ isAxiosError: true, response: { status: 403 } });
    await Promise.resolve();
    expect(manager.getStatus()).toBe("connected");
    expect(manager.send({ type: "trip.subscribe", trip_id: "new" })).toBe(true);
    manager.disconnect();
  });

  describe("throttled ticket fetch", () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.spyOn(Math, "random").mockReturnValue(0);
      vi.mocked(bffWsTicket).mockReset();
    });

    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    function throttleError(retryAfterSeconds?: string) {
      return {
        isAxiosError: true,
        response: {
          status: 429,
          headers: retryAfterSeconds
            ? { "retry-after": retryAfterSeconds }
            : {},
        },
      };
    }

    it("waits for Retry-After before retrying and does not burn reconnect attempts", async () => {
      const manager = new WebSocketManager();
      vi.mocked(bffWsTicket).mockRejectedValue(throttleError("42"));

      manager.connect();
      await vi.advanceTimersByTimeAsync(0);

      expect(bffWsTicket).toHaveBeenCalledTimes(1);
      expect(manager.getStatus()).toBe("reconnecting");

      await vi.advanceTimersByTimeAsync(41_000);
      expect(bffWsTicket).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(1_000);
      expect(bffWsTicket).toHaveBeenCalledTimes(2);

      const internals = manager as unknown as { reconnectAttempt: number };
      expect(internals.reconnectAttempt).toBe(0);
      manager.disconnect();
    });

    it("falls back to a default delay when 429 carries no Retry-After", async () => {
      const manager = new WebSocketManager();
      vi.mocked(bffWsTicket).mockRejectedValue(throttleError());

      manager.connect();
      await vi.advanceTimersByTimeAsync(0);
      expect(bffWsTicket).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(29_000);
      expect(bffWsTicket).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(1_000);
      expect(bffWsTicket).toHaveBeenCalledTimes(2);
      manager.disconnect();
    });
  });

  describe("long outages", () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.spyOn(Math, "random").mockReturnValue(0);
      vi.mocked(bffWsTicket).mockReset();
    });

    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    it("keeps retrying at the backoff cap and retries at once when the browser comes online", async () => {
      const manager = new WebSocketManager();
      vi.mocked(bffWsTicket).mockRejectedValue(new Error("Network Error"));

      manager.connect();
      await vi.advanceTimersByTimeAsync(0);
      // 1 + 2 + 4 + 8 + 16 s, then the 30 s cap: well past the old 10-attempt limit.
      await vi.advanceTimersByTimeAsync(31_000 + 30_000 * 6);
      expect(bffWsTicket).toHaveBeenCalledTimes(12);
      expect(manager.getStatus()).toBe("reconnecting");

      await vi.advanceTimersByTimeAsync(29_000);
      expect(bffWsTicket).toHaveBeenCalledTimes(12);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(bffWsTicket).toHaveBeenCalledTimes(13);

      window.dispatchEvent(new Event("online"));
      await vi.advanceTimersByTimeAsync(0);
      expect(bffWsTicket).toHaveBeenCalledTimes(14);
      expect(manager.getStatus()).toBe("reconnecting");
      // The resume reset the backoff, so the next retry is 1 s away again.
      await vi.advanceTimersByTimeAsync(1_000);
      expect(bffWsTicket).toHaveBeenCalledTimes(15);
      manager.disconnect();
    });

    it("reports the immediate retry after a dropped socket as a recovery", async () => {
      const sockets: { onopen: (() => void) | null; onclose: ((event: { code: number }) => void) | null }[] = [];
      class FakeSocket {
        static CONNECTING = 0;
        static OPEN = 1;
        readyState = 0;
        onopen: (() => void) | null = null;
        onclose: ((event: { code: number }) => void) | null = null;
        close = vi.fn();
        send = vi.fn();
        constructor() { sockets.push(this); }
      }
      vi.stubGlobal("WebSocket", FakeSocket);
      vi.mocked(bffWsTicket).mockResolvedValue({ ticket: "ticket" });
      const manager = new WebSocketManager();
      const statuses: string[] = [];
      manager.onStatusChange((status) => statuses.push(status));

      manager.connect();
      await vi.advanceTimersByTimeAsync(0);
      sockets[0].onopen?.();
      sockets[0].onclose?.({ code: 1006 });
      await vi.advanceTimersByTimeAsync(0);
      sockets[1].onopen?.();
      expect(statuses).toEqual(["connecting", "connected", "reconnecting", "connected"]);
      manager.disconnect();
    });

    it("retries when the tab becomes visible but not while hidden", async () => {
      const manager = new WebSocketManager();
      vi.mocked(bffWsTicket).mockRejectedValue(new Error("Network Error"));
      const visibility = vi.spyOn(document, "visibilityState", "get");

      manager.connect();
      await vi.advanceTimersByTimeAsync(31_000);
      expect(bffWsTicket).toHaveBeenCalledTimes(6);

      visibility.mockReturnValue("hidden");
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(0);
      expect(bffWsTicket).toHaveBeenCalledTimes(6);

      visibility.mockReturnValue("visible");
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(0);
      expect(bffWsTicket).toHaveBeenCalledTimes(7);
      manager.disconnect();
    });

    it("stays disconnected after a hard auth failure or an explicit disconnect", async () => {
      const manager = new WebSocketManager();
      vi.mocked(bffWsTicket).mockRejectedValue({ isAxiosError: true, response: { status: 403 } });

      manager.connect();
      await vi.advanceTimersByTimeAsync(0);
      expect(manager.getStatus()).toBe("disconnected");
      window.dispatchEvent(new Event("online"));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(bffWsTicket).toHaveBeenCalledOnce();

      vi.mocked(bffWsTicket).mockRejectedValue(new Error("Network Error"));
      manager.connect();
      await vi.advanceTimersByTimeAsync(0);
      manager.disconnect();
      window.dispatchEvent(new Event("online"));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(bffWsTicket).toHaveBeenCalledTimes(2);
      expect(manager.getStatus()).toBe("disconnected");
    });

    it("does not let a resume signal cut a Retry-After wait short", async () => {
      const manager = new WebSocketManager();
      vi.mocked(bffWsTicket).mockRejectedValue({
        isAxiosError: true,
        response: { status: 429, headers: { "retry-after": "60" } },
      });

      manager.connect();
      await vi.advanceTimersByTimeAsync(0);
      window.dispatchEvent(new Event("online"));
      await vi.advanceTimersByTimeAsync(59_000);
      expect(bffWsTicket).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(bffWsTicket).toHaveBeenCalledTimes(2);
      manager.disconnect();
    });
  });

  it("uses a browser-allowed close code during page unload", () => {
    const manager = new WebSocketManager() as unknown as WebSocketManagerInternals;
    const close = vi.fn();

    manager.ws = {
      readyState: WebSocket.OPEN,
      close,
      onopen: vi.fn(),
      onmessage: vi.fn(),
      onclose: vi.fn(),
      onerror: vi.fn(),
    } as unknown as WebSocket;

    manager.closeSocketForUnload();

    expect(close).toHaveBeenCalledWith(1000, "Page unloading");
  });
});
