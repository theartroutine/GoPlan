import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import type { ChatMessage } from "@/features/chat/domain/types";
import { bffListChatHistory } from "@/features/chat/infrastructure/chat-api";
import { ChatRoom } from "./chat-room";
import { TripChatContinuityProvider } from "./trip-chat-continuity";

const work = vi.hoisted(() => ({ transcripts: 0, bubbles: 0 }));

vi.mock("@/features/realtime/application/ws-context", () => ({ useWebSocket: () => ({ status: "connected" }) }));
vi.mock("@/features/chat/infrastructure/chat-ws-bridge", () => ({ joinChatRoom: () => ({ leave: vi.fn() }) }));
vi.mock("@/features/chat/infrastructure/chat-api", () => ({ bffListChatHistory: vi.fn() }));
vi.mock("@/features/chat/application/chat-transcript", async (original) => {
  const actual = await original<typeof import("@/features/chat/application/chat-transcript")>();
  return {
    ...actual,
    selectVisibleMessages: (...args: Parameters<typeof actual.selectVisibleMessages>) => {
      work.transcripts += 1;
      return actual.selectVisibleMessages(...args);
    },
  };
});
vi.mock("./message-bubble", async (original) => {
  const { MessageBubble } = await original<typeof import("./message-bubble")>();
  return {
    MessageBubble: (props: Parameters<typeof MessageBubble>[0]) => {
      work.bubbles += 1;
      return <MessageBubble {...props} />;
    },
  };
});

const user = { id: "me", display_name: "Me", identify_tag: null, avatar_url: null };
const tripId = "11111111-1111-4111-8111-111111111111";

function message(index: number): ChatMessage {
  const at = new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString();
  return {
    id: `m-${index}`, trip_id: tripId, sender: user, sender_kind: "USER", ai_status: null,
    content: `Stop ${index}`, client_message_id: null, created_at: at, updated_at: at, change_sequence: index,
    is_deleted_for_everyone: false, deleted_for_everyone_at: null, deleted_for_everyone_by_id: null,
    can_delete_for_everyone: false, delete_for_everyone_until: null, reactions: [], action_drafts: [],
  };
}

it.each([30, 1_000])("typing leaves a settled history of %i messages alone", async (total) => {
  vi.mocked(bffListChatHistory).mockResolvedValue({
    results: Array.from({ length: total }, (_, index) => message(total - index)),
    next_cursor: null,
  });
  render(
    <TripChatContinuityProvider>
      <ChatRoom tripId={tripId} currentUser={user} isTerminal={false} />
    </TripChatContinuityProvider>,
  );
  await screen.findByText(`Stop ${total}`);
  const input = screen.getByLabelText("Message");
  expect(work.bubbles).toBeGreaterThan(0);

  work.transcripts = 0;
  work.bubbles = 0;
  const draft = "Meet by the lake 7am";
  for (let end = 1; end <= draft.length; end++) {
    fireEvent.change(input, { target: { value: draft.slice(0, end) } });
  }

  expect(input).toHaveValue(draft);
  expect(work).toEqual({ transcripts: 0, bubbles: 0 });
});
