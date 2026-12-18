"use client";

import { useEffect, useState } from "react";

import { useTripAccessLost } from "@/features/trips/presentation/trip-previews";
import { ListReadError } from "@/shared/ui/list-read-state";
import { Spinner } from "@/shared/ui/spinner";

import { newChatMessageId } from "@/features/chat/application/chat-send";
import { compareMessages } from "@/features/chat/application/chat-transcript";
import { useTripChat } from "@/features/chat/application/use-trip-chat";
import { useChatOutbox } from "@/features/chat/presentation/trip-chat-continuity";
import { ConnectionBanner } from "@/features/chat/presentation/connection-banner";
import { MessageList } from "@/features/chat/presentation/message-list";
import { RichComposer } from "@/features/chat/presentation/rich-composer";
import { useWebSocket } from "@/features/realtime/application/ws-context";

type Props = {
  tripId: string;
  timeZone?: string;
  isTerminal: boolean;
  captainUserId?: string | null;
  currentUser: {
    id: string;
    display_name: string;
    identify_tag: string | null;
    avatar_url: string | null;
  };
};

function getChatWarning(errorCode: string | null): string | null {
  if (
    errorCode === "GAP_FILL_FAILED" ||
    errorCode === "GAP_FILL_INCOMPLETE" ||
    errorCode === "CHANGE_SYNC_FAILED" ||
    errorCode === "CHANGE_SYNC_INCOMPLETE"
  ) {
    return "Some chat updates may be missing. Reconnecting will retry recovery.";
  }
  if (errorCode === "SERVER_ERROR" || errorCode === "INVALID_PAYLOAD") {
    return "Realtime updates are unavailable.";
  }
  if (errorCode === "MESSAGE_DELETE_WINDOW_EXPIRED") {
    return "This message can no longer be removed for everyone.";
  }
  if (errorCode === "MESSAGE_DELETE_FORBIDDEN") {
    return "You can only remove your own message.";
  }
  if (errorCode === "MESSAGE_DELETED") {
    return "This message has already been removed.";
  }
  if (errorCode === "TRIP_TERMINAL") {
    return "This trip is closed. Chat changes are disabled.";
  }
  if (errorCode === "AI_BUSY") {
    return "GoPlanAI is still replying. Your prompt is kept; try again shortly.";
  }
  if (errorCode === "INVALID_AI_PROMPT") {
    return "What would you like to ask GoPlanAI?";
  }
  if (errorCode === "THROTTLED") {
    return "You are sending GoPlanAI too quickly. Your prompt is kept; try again shortly.";
  }
  if (errorCode === "CHAT_ACTION_THROTTLED") {
    return "Too many chat actions. Please wait a moment and try again.";
  }
  if (
    errorCode === "REACTION_DUPLICATE" ||
    errorCode === "REACTION_NOT_FOUND" ||
    errorCode === "INVALID_EMOJI"
  ) {
    return "Could not update reaction. Please try again.";
  }
  if (
    errorCode === "DELETE_FAILED" ||
    errorCode === "REACTION_FAILED" ||
    errorCode === "INVALID_MESSAGE_IDS" ||
    errorCode === "BAD_REQUEST"
  ) {
    return "Could not update chat. Please try again.";
  }
  return null;
}

export function ChatRoom(props: Props) {
  const [attempt, setAttempt] = useState(0);
  return <RoomSession key={attempt} {...props} retry={() => setAttempt(attempt + 1)} />;
}

function RoomSession({
  tripId,
  timeZone,
  isTerminal,
  captainUserId = null,
  currentUser,
  retry,
}: Props & { retry: () => void }) {
  const { status: wsStatus } = useWebSocket();
  const chat = useTripChat(tripId, currentUser);
  const [outbox, setOutbox] = useChatOutbox();
  // Keep only failed optimistic messages. The room owns optimistic bubbles until navigation.
  useEffect(() => {
    if (chat.status !== "ready" || (!chat.failedClientIds.size && !outbox.size)) return;
    const next = new Map(outbox);
    for (const message of chat.messages) {
      const id = message.client_message_id;
      if (!id || message.sender.id !== currentUser.id) continue;
      if (chat.failedClientIds.has(id) && !next.has(id)) next.set(id, { message, retrying: false });
      else if (!chat.pendingClientIds.has(id)) next.delete(id);
    }
    if (next.size !== outbox.size || [...next.keys()].some(id => !outbox.has(id))) {
      setOutbox(next);
    }
  }, [chat.status, chat.messages, chat.failedClientIds, chat.pendingClientIds, currentUser.id, outbox, setOutbox]);

  async function retrySend(id: string) {
    const failed = outbox.get(id);
    if (!failed || failed.retrying) return;
    setOutbox(previous => new Map(previous).set(id, { ...failed, retrying: true }));
    const result = chat.pendingClientIds.has(id)
      ? await chat.retryPending(id)
      : await chat.sendMessage(failed.message.content, id);
    setOutbox(previous => {
      // A realtime confirmation may already have removed this entry.
      if (!previous.has(id)) return previous;
      const next = new Map(previous);
      if (result === "ok" || result === "duplicate") next.delete(id);
      else next.set(id, failed);
      return next;
    });
  }

  const loseAccess = useTripAccessLost();
  useEffect(() => {
    if (chat.status === "kicked" || chat.errorCode === "TRIP_NOT_FOUND") loseAccess?.();
  }, [chat.status, chat.errorCode, loseAccess]);

  const isChatClosed = isTerminal || chat.sendLockReason !== null;
  const chatWarning =
    chat.sendLockReason === "subscription"
      ? "Realtime chat is unavailable. Chat is read-only until reconnect."
      : getChatWarning(chat.errorCode);

  if (chat.status === "loading") {
    return (
      <div className="flex flex-1 items-center justify-center">
        <Spinner />
      </div>
    );
  }

  if (chat.status === "error") {
    return (
      <div className="flex flex-1 items-center justify-center p-6 text-center">
        {chat.errorCode === "TRIP_NOT_FOUND" || chat.errorCode === "FORBIDDEN" || chat.errorCode === "INVALID_TRIP_ID" ? (
          <p role="alert" className="text-sm text-destructive">This trip is not available.</p>
        ) : (
          <ListReadError
            failure={chat.errorCode === "THROTTLED" ? "throttled" : "temporary"}
            message="Could not load chat."
            retry={retry}
          />
        )}
      </div>
    );
  }

  if (chat.status === "kicked") {
    return (
      <div className="flex flex-1 items-center justify-center p-6 text-center">
        <p className="text-sm text-muted-foreground">
          You are no longer a member of this trip. Chat history is no longer
          available.
        </p>
      </div>
    );
  }

  // A fresh room has no optimistic rows. Prefer any live or confirmed twin.
  const recovered = Array.from(outbox).filter(([id, { message }]) =>
    !isChatClosed && message.trip_id === tripId && message.sender.id === currentUser.id &&
    !chat.messages.some(m => m.client_message_id === id && m.sender.id === currentUser.id),
  );
  const recoveredIds = recovered.map(([id]) => id);
  const failedIds = recovered.filter(([, entry]) => !entry.retrying).map(([id]) => id);

  return (
    <div className="flex flex-1 min-h-0 flex-col">
      <ConnectionBanner status={wsStatus} />
      {chatWarning && (
        <div
          role="status"
          aria-live="polite"
          className="border-b border-amber-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-100"
        >
          {chatWarning}
        </div>
      )}
      <MessageList
        timeZone={timeZone}
        tripId={tripId}
        messages={recovered.length
          ? [...chat.messages, ...recovered.map(([, entry]) => entry.message)].sort(compareMessages)
          : chat.messages}
        currentUserId={currentUser.id}
        captainUserId={captainUserId}
        pendingClientIds={new Set([...chat.pendingClientIds, ...recoveredIds])}
        failedClientIds={new Set([...chat.failedClientIds, ...failedIds])}
        hasMoreOlder={chat.hasMoreOlder}
        isLoadingOlder={chat.isLoadingOlder}
        onLoadOlder={chat.loadOlder}
        onRetry={retrySend}
        onToggleReaction={isChatClosed ? undefined : chat.toggleReaction}
        onDeleteMessage={isChatClosed ? undefined : chat.deleteMessage}
        onHideMessagesForMe={isChatClosed ? undefined : chat.hideMessagesForMe}
        isAITyping={chat.isAITyping}
      />
      {isChatClosed ? (
        <div className="border-t border-border bg-muted/40 px-3 py-3 text-center text-xs text-muted-foreground">
          {chat.sendLockReason === "subscription"
            ? "Realtime connection required — chat changes are temporarily disabled."
            : "This trip is closed — sending new messages is disabled."}
        </div>
      ) : (
        <RichComposer
          disabled={false}
          isSending={chat.isSending}
          isConfirmed={(id) => !chat.pendingClientIds.has(id) && chat.messages.some(
            (message) => message.client_message_id === id && message.sender.id === currentUser.id,
          )}
          onSend={async (content, id = newChatMessageId()) => {
            const result = await chat.sendMessage(content, id);
            return result === "unconfirmed" ? { unconfirmed: id } : result;
          }}
        />
      )}
    </div>
  );
}
