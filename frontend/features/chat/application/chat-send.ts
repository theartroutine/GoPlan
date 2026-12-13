import { extractErrorCode, isRoomAccessLostError } from "@/features/chat/application/chat-errors";
import { canApplyConfirmedMessage } from "@/features/chat/application/chat-transcript";
import { bffSendChatMessage } from "@/features/chat/infrastructure/chat-api";

import type { ChatMutationContext } from "@/features/chat/application/chat-session";
import type { ChatMessage, ChatSender } from "@/features/chat/domain/types";

export type ChatViewer = ChatSender & { id: string };
export type SendOutcome = "ok" | "duplicate" | "failed" | "blocked" | "unconfirmed";

function makeOptimisticId(clientMessageId: string): string {
  return `optimistic:${clientMessageId}`;
}

export function newChatMessageId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  // Fallback for environments without WebCrypto.
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function createChatSend(room: ChatMutationContext) {
  const { tripId, dispatch, getState, canMutate, canSettle, reportError } = room;
  let active: { clientMessageId: string; confirmed: boolean } | null = null;

  function observeMessage(message: ChatMessage) {
    if (!active || !message.client_message_id || message.client_message_id !== active.clientMessageId) {
      return;
    }
    const state = getState();
    if (
      canApplyConfirmedMessage(
        state.confirmed.get(message.id),
        message,
        state.messageFloors.get(message.id),
      )
    ) {
      active.confirmed = true;
    }
  }

  async function performSend(
    currentUser: ChatViewer,
    content: string,
    clientMessageId: string,
    isRetry: boolean,
  ): Promise<SendOutcome> {
    if (!canMutate() || active) return "blocked";
    const request = { clientMessageId, confirmed: false };
    active = request;

    if (!isRetry) {
      const now = new Date().toISOString();
      const optimistic: ChatMessage = {
        id: makeOptimisticId(clientMessageId),
        trip_id: tripId,
        sender: {
          id: currentUser.id,
          display_name: currentUser.display_name,
          identify_tag: currentUser.identify_tag,
          avatar_url: currentUser.avatar_url,
        },
        sender_kind: "USER",
        ai_status: null,
        content,
        client_message_id: clientMessageId,
        created_at: now,
        updated_at: now,
        change_sequence: 0,
        is_deleted_for_everyone: false,
        deleted_for_everyone_at: null,
        deleted_for_everyone_by_id: null,
        delete_for_everyone_until: null,
        can_delete_for_everyone: false,
        reactions: [],
        action_drafts: [],
      };
      dispatch({ type: "ADD_PENDING", message: optimistic });
    } else {
      dispatch({ type: "CLEAR_FAILED", clientMessageId });
    }

    dispatch({ type: "SEND_START" });
    try {
      const result = await bffSendChatMessage(tripId, {
        content,
        client_message_id: clientMessageId,
      });
      if (canSettle()) {
        dispatch({
          type: "CONFIRM_PENDING",
          clientMessageId,
          message: result.message,
        });
      }
      return result.status === 200 ? "duplicate" : "ok";
    } catch (error) {
      if (request.confirmed) {
        if (canSettle()) dispatch({ type: "CLEAR_FAILED", clientMessageId });
        return "ok";
      }
      const errorCode = extractErrorCode(error, "SEND_FAILED");
      // A retired room cannot display the failed optimistic bubble. Let the
      // scoped composer keep the draft without dispatching into a new room.
      if (!canSettle()) {
        return errorCode === "TRIP_TERMINAL" || isRoomAccessLostError(errorCode)
          ? "failed" : "unconfirmed";
      }
      if (errorCode === "TRIP_TERMINAL") {
        reportError(errorCode);
        return "failed";
      }
      if (
        errorCode === "AI_BUSY" ||
        errorCode === "INVALID_AI_PROMPT" ||
        errorCode === "THROTTLED"
      ) {
        dispatch({
          type: isRetry ? "FAIL_PENDING" : "DROP_PENDING",
          clientMessageId,
        });
        dispatch({ type: "WS_ERROR", errorCode });
        return isRetry ? "failed" : "blocked";
      }
      dispatch({ type: "FAIL_PENDING", clientMessageId });
      // Surface a coarse error code on the room, or close it if access is gone.
      reportError(errorCode);
      return "failed";
    } finally {
      active = null;
      if (canSettle()) dispatch({ type: "SEND_END" });
    }
  }

  function sendMessage(user: ChatViewer, content: string, clientMessageId = newChatMessageId()) {
    return performSend(user, content, clientMessageId, false);
  }

  function retryPending(user: ChatViewer, clientMessageId: string): Promise<SendOutcome> {
    const optimistic = getState().pending.get(clientMessageId);
    if (!optimistic) return Promise.resolve("failed");
    return performSend(user, optimistic.content, clientMessageId, true);
  }

  return { sendMessage, retryPending, observeMessage };
}
