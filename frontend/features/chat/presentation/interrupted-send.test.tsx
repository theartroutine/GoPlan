import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

import type { ChatMessage, SendChatMessageInput } from "@/features/chat/domain/types";
import { bffListChatHistory, bffSendChatMessage } from "@/features/chat/infrastructure/chat-api";
import { ChatRoom } from "./chat-room";
import { TripChatContinuityProvider } from "./trip-chat-continuity";

const leave = vi.fn();
vi.mock("@/features/realtime/application/ws-context", () => ({ useWebSocket: () => ({ status: "connected" }) }));
vi.mock("@/features/chat/infrastructure/chat-ws-bridge", () => ({ joinChatRoom: () => ({ leave }) }));
vi.mock("@/features/chat/infrastructure/chat-api", () => ({
  bffListChatHistory: vi.fn(),
  bffSendChatMessage: vi.fn(),
}));

const user = { id: "me", display_name: "Me", identify_tag: null, avatar_url: null };
const tripId = "11111111-1111-4111-8111-111111111111";
const trip = (chat: boolean) => (
  <TripChatContinuityProvider>
    {chat && <ChatRoom tripId={tripId} currentUser={user} isTerminal={false} />}
  </TripChatContinuityProvider>
);

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(bffListChatHistory).mockResolvedValue({ results: [], next_cursor: null });
});

function confirmed(request: SendChatMessageInput): ChatMessage {
  const now = "2026-12-14T10:00:00Z";
  return {
    ...request, id: "confirmed", trip_id: tripId, sender: user, sender_kind: "USER",
    ai_status: null, created_at: now, updated_at: now, change_sequence: 1,
    is_deleted_for_everyone: false, deleted_for_everyone_at: null, deleted_for_everyone_by_id: null,
    can_delete_for_everyone: false, delete_for_everyone_until: null, reactions: [], action_drafts: [],
  };
}

async function startSend() {
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof bffSendChatMessage>>>();
  vi.mocked(bffSendChatMessage).mockReturnValueOnce(pending.promise);
  const view = render(trip(true));
  const input = await screen.findByLabelText("Message");
  fireEvent.change(input, { target: { value: "@GoPlanAI Hội An" } });
  fireEvent.keyDown(input, { key: "Enter" });
  const [, request] = vi.mocked(bffSendChatMessage).mock.calls[0];
  return { view, pending, request };
}

it("keeps the normal retry bubble on a mounted failure", async () => {
  const { pending } = await startSend();
  await act(async () => pending.reject(new Error("offline")));
  expect(screen.getByRole("button", { name: /Failed.*retry/i })).toBeVisible();
  expect(screen.getByLabelText("Message")).toHaveValue("");
});

it("restores an interrupted prompt and retries only on request using the original id", async () => {
  const { view, pending, request } = await startSend();
  view.rerender(trip(false));
  expect(leave).toHaveBeenCalledOnce();
  await act(async () => pending.reject(new Error("offline")));
  view.rerender(trip(true));
  const input = await screen.findByLabelText("Message");
  expect(input).toHaveValue("Hội An");
  expect(screen.getByText("@GoPlanAI")).toBeVisible();
  expect(screen.getByRole("alert")).toHaveTextContent(/could not confirm/i);
  expect(bffSendChatMessage).toHaveBeenCalledOnce();
  vi.mocked(bffSendChatMessage).mockRejectedValueOnce(new Error("offline"));
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(input).toBeEnabled());
  expect(bffSendChatMessage).toHaveBeenNthCalledWith(2, tripId, request);
  expect(screen.getByRole("button", { name: /Failed.*retry/i })).toBeVisible();
});

it.each([200, 201] as const)("clears the draft after a late HTTP %i without a second send", async (status) => {
  const { view, pending, request } = await startSend();
  view.rerender(trip(false));
  await act(async () => pending.resolve({ status, message: confirmed(request) }));
  view.rerender(trip(true));
  expect(await screen.findByLabelText("Message")).toHaveValue("");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(bffSendChatMessage).toHaveBeenCalledOnce();
});

it("accepts a confirmation in the new session after a lost response", async () => {
  const { view, pending, request } = await startSend();
  view.rerender(trip(false));
  vi.mocked(bffListChatHistory).mockResolvedValue({ results: [confirmed(request)], next_cursor: null });
  view.rerender(trip(true));
  const input = await screen.findByLabelText("Message");
  expect(input).toBeDisabled();
  await act(async () => pending.reject(new Error("timeout")));
  expect(input).toHaveValue("");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(bffSendChatMessage).toHaveBeenCalledOnce();
});

it("sends an edited prompt with a new id", async () => {
  const { view, pending, request } = await startSend();
  view.rerender(trip(false));
  await act(async () => pending.reject(new Error("offline")));
  view.rerender(trip(true));
  const input = await screen.findByLabelText("Message");
  fireEvent.change(input, { target: { value: "Đà Lạt" } });
  expect(screen.queryByRole("alert")).toBeNull();
  vi.mocked(bffSendChatMessage).mockRejectedValueOnce(new Error("offline"));
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(input).toBeEnabled());
  expect(bffSendChatMessage).toHaveBeenNthCalledWith(2, tripId, {
    content: "@GoPlanAI Đà Lạt", client_message_id: expect.not.stringMatching(request.client_message_id),
  });
});

it("keeps a failed retry across a lookup without replacing a newer draft", async () => {
  const { view, pending, request } = await startSend();
  await act(async () => pending.reject(new Error("offline")));
  const retry = Promise.withResolvers<Awaited<ReturnType<typeof bffSendChatMessage>>>();
  vi.mocked(bffSendChatMessage).mockReturnValueOnce(retry.promise);
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Hẹn lúc mấy giờ?" } });
  fireEvent.click(screen.getByRole("button", { name: /Failed.*retry/i }));
  view.rerender(trip(false));
  view.rerender(trip(true));
  expect(await screen.findByText("Sending…")).toBeVisible();
  expect(screen.queryByRole("button", { name: /Failed.*retry/i })).toBeNull();
  expect(bffSendChatMessage).toHaveBeenCalledTimes(2);
  await act(async () => retry.reject(new Error("offline")));
  expect(await screen.findByLabelText("Message")).toHaveValue("Hẹn lúc mấy giờ?");
  expect(screen.getByRole("listitem")).toHaveTextContent("Hội An");
  expect(screen.queryByText(/No messages yet/)).toBeNull();
  vi.mocked(bffSendChatMessage).mockResolvedValueOnce({ status: 201, message: confirmed(request) });
  fireEvent.click(screen.getByRole("button", { name: /Failed.*retry/i }));
  await waitFor(() => expect(bffSendChatMessage).toHaveBeenNthCalledWith(3, tripId, request));
  expect(screen.getByLabelText("Message")).toHaveValue("Hẹn lúc mấy giờ?");
});
