import { extractErrorCode } from "@/features/chat/application/chat-errors";
import { canApplyConfirmedMessage } from "@/features/chat/application/chat-transcript";
import {
  bffAddReaction,
  bffDeleteChatMessage,
  bffHideChatMessagesForMe,
  bffRemoveReaction,
} from "@/features/chat/infrastructure/chat-api";

import type { ChatMutationContext } from "@/features/chat/application/chat-session";
import type {
  ChatMessage,
  DeleteChatMessageMode,
  WsChatReactionUpdate,
} from "@/features/chat/domain/types";

function reactionProofMatchesIntent(
  proof: WsChatReactionUpdate,
  currentUserId: string,
  requestedEmoji: string,
  wasRemoving: boolean,
): boolean {
  const currentReaction = proof.reactions.find((reaction) =>
    reaction.reacted_by_ids.includes(currentUserId),
  );
  return wasRemoving
    ? currentReaction === undefined
    : currentReaction?.emoji === requestedEmoji;
}

export function createMessageMutations(room: ChatMutationContext) {
  const { tripId, dispatch, getState, canMutate, canSettle, reportError } = room;
  // Each key owns one in-flight request. A value records proof from the socket
  // that can settle the operation if its HTTP response fails.
  const reactions = new Map<string, WsChatReactionUpdate | undefined>();
  const deletions = new Map<string, ChatMessage | undefined>();
  let hiding = false;

  function observeDeletion(message: ChatMessage) {
    if (!deletions.has(message.id)) return;
    const state = getState();
    if (
      canApplyConfirmedMessage(
        state.confirmed.get(message.id),
        message,
        state.messageFloors.get(message.id),
      )
    ) {
      deletions.set(message.id, message);
    }
  }

  function observeReaction(event: WsChatReactionUpdate) {
    const id = event.message_id;
    if (!reactions.has(id)) return;
    const state = getState();
    const message = state.confirmed.get(id);
    const floor = state.messageFloors.get(id);
    const previous = reactions.get(id);
    if (
      message &&
      !message.is_deleted_for_everyone &&
      !floor?.tombstoned &&
      event.change_sequence >= message.change_sequence &&
      (floor === undefined || event.change_sequence >= floor.changeSequence) &&
      (previous === undefined || event.change_sequence > previous.change_sequence)
    ) {
      reactions.set(id, event);
    }
  }

  async function toggleReaction(viewerId: string, messageId: string, emoji: string) {
    if (!canMutate() || reactions.has(messageId)) return;
    const message = getState().confirmed.get(messageId);
    if (!message || message.is_deleted_for_everyone) return;
    reactions.set(messageId, undefined);

    // Each user has at most one reaction per message. Find their current one.
    // If they clicked the same emoji → toggle it off. Otherwise → add/replace.
    const currentReaction = message.reactions.find((r) =>
      r.reacted_by_ids.includes(viewerId),
    );
    const isSameEmoji = currentReaction?.emoji === emoji;

    try {
      const result = isSameEmoji
        ? await bffRemoveReaction(tripId, messageId, emoji)
        : await bffAddReaction(tripId, messageId, emoji);
      if (!canSettle()) return;
      dispatch({
        type: "UPDATE_REACTIONS",
        messageId,
        reactions: result.reactions,
        changeSequence: result.change_sequence,
        updatedAt: result.updated_at,
      });
    } catch (error) {
      if (!canSettle()) return;
      const proof = reactions.get(messageId);
      if (
        proof !== undefined &&
        proof.change_sequence > message.change_sequence &&
        reactionProofMatchesIntent(proof, viewerId, emoji, isSameEmoji)
      ) {
        dispatch({ type: "CLEAR_ROOM_ERROR" });
        return;
      }
      const errorCode = extractErrorCode(error, "REACTION_FAILED");
      if (errorCode === "MESSAGE_NOT_FOUND") {
        // The trip is still accessible; only this row is stale, for example
        // after "Remove for me" in another tab. Drop it and keep the room.
        dispatch({ type: "HIDE_MESSAGES", messageIds: [messageId] });
        return;
      }
      reportError(errorCode);
    } finally {
      reactions.delete(messageId);
    }
  }

  async function deleteMessage(messageId: string, mode: DeleteChatMessageMode) {
    if (!canMutate() || deletions.has(messageId)) return;
    const startingSequence =
      getState().confirmed.get(messageId)?.change_sequence ?? -1;
    deletions.set(messageId, undefined);
    try {
      const result = await bffDeleteChatMessage(tripId, messageId, mode);
      if (!canSettle()) return;
      if (result.mode === "for_me") {
        dispatch({ type: "HIDE_MESSAGES", messageIds: result.hidden_message_ids });
        return;
      }
      dispatch({ type: "UPSERT_CONFIRMED", messages: [result.message] });
    } catch (error) {
      if (!canSettle()) return;
      const proof = deletions.get(messageId);
      if (
        mode === "for_everyone" &&
        proof?.is_deleted_for_everyone &&
        proof.change_sequence > startingSequence
      ) {
        dispatch({ type: "CLEAR_ROOM_ERROR" });
        return;
      }
      const errorCode = extractErrorCode(error, "DELETE_FAILED");
      reportError(errorCode);
    } finally {
      deletions.delete(messageId);
    }
  }

  async function hideMessagesForMe(messageIds: string[]) {
    if (!messageIds.length || !canMutate() || hiding) return;
    hiding = true;
    try {
      const result = await bffHideChatMessagesForMe(tripId, messageIds);
      if (!canSettle()) return;
      dispatch({ type: "HIDE_MESSAGES", messageIds: result.hidden_message_ids });
    } catch (error) {
      if (!canSettle()) return;
      const errorCode = extractErrorCode(error, "DELETE_FAILED");
      reportError(errorCode);
    } finally {
      hiding = false;
    }
  }

  return { toggleReaction, deleteMessage, hideMessagesForMe, observeDeletion, observeReaction };
}
