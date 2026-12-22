import { StrictMode } from "react";
import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { wsManager } from "@/features/realtime/infrastructure/ws-manager";
import { WebSocketProvider } from "./ws-context";

const auth = vi.hoisted(() => ({ status: "idle", user: null as { id: string } | null }));
vi.mock("@/features/auth/application/auth-context", () => ({ useAuth: () => ({ ...auth }) }));

function view(status: string, id?: string) {
  auth.status = status;
  auth.user = id ? { id } : null;
  return <StrictMode><WebSocketProvider>{null}</WebSocketProvider></StrictMode>;
}

let connect: ReturnType<typeof vi.spyOn>;
let disconnect: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.useFakeTimers();
  connect = vi.spyOn(wsManager, "connect").mockImplementation(() => {});
  disconnect = vi.spyOn(wsManager, "disconnect").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("connects as soon as the session is confirmed", async () => {
  const { rerender } = render(view("loading"));
  await act(async () => {});
  expect(connect).not.toHaveBeenCalled();
  rerender(view("authenticated", "alice"));
  await act(async () => {});
  expect(connect).toHaveBeenCalledOnce();
});

it("asks for one connection when Strict Mode replays an authenticated mount", async () => {
  render(view("authenticated", "alice"));
  await act(async () => {});
  expect(connect).toHaveBeenCalledOnce();
});

it("drops the old account before connecting the next one", async () => {
  const { rerender } = render(view("authenticated", "alice"));
  await act(async () => {});
  disconnect.mockClear();
  rerender(view("authenticated", "bob"));
  await act(async () => {});
  expect(connect).toHaveBeenCalledTimes(2);
  expect(disconnect).toHaveBeenCalledOnce();
  expect(disconnect.mock.invocationCallOrder[0]).toBeLessThan(connect.mock.invocationCallOrder[1]);
});

it("disconnects at sign-out and never connects for a session that ended first", async () => {
  const { rerender } = render(view("authenticated", "alice"));
  rerender(view("unauthenticated"));
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(connect).not.toHaveBeenCalled();
  expect(disconnect).toHaveBeenCalled();
});
