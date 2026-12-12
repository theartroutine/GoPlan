import {
  recoveryFloorFromMessages,
  recoveryFloorFromState,
  runPostSubscribeCatchUp,
  type RecoveryFloor,
} from "@/features/chat/application/chat-recovery";
import { joinChatRoom } from "@/features/chat/infrastructure/chat-ws-bridge";

import type { ChatRoomContext } from "@/features/chat/application/chat-session";
import type { ChatMessage, WsChatReactionUpdate } from "@/features/chat/domain/types";

type SubscriptionEvents = {
  ready: () => void;
  rejected: (errorCode: string) => void;
  reportError: (errorCode: string) => void;
  observeMessage: (message: ChatMessage) => void;
  observeDeletion: (message: ChatMessage) => void;
  observeReaction: (event: WsChatReactionUpdate) => void;
};

type Attempt = {
  floor: RecoveryFloor | undefined;
  acked: boolean;
};

export function createChatSubscription(room: ChatRoomContext, events: SubscriptionEvents) {
  const { tripId, getState, dispatch, isActive, markKicked } = room;
  let attempt: Attempt | null = null;
  let pending: RecoveryFloor | null = null;
  let active: AbortController | null = null;
  let leave: (() => void) | null = null;

  function retireRecovery() {
    pending = null;
    const controller = active;
    active = null;
    controller?.abort();
  }

  function flushRecovery() {
    if (!pending || active || !isActive() || getState().status !== "ready") return;
    const floor = pending;
    pending = null;
    const controller = new AbortController();
    active = controller;
    const shouldApply = () => isActive() && !controller.signal.aborted;
    void runPostSubscribeCatchUp(
      tripId,
      dispatch,
      floor,
      shouldApply,
      markKicked,
      controller.signal,
    ).finally(() => {
      if (active !== controller) return;
      active = null;
      flushRecovery();
    });
  }

  // The ACK and initial history can arrive in either order. Anchor recovery
  // to the snapshot, even if live messages advance the transcript meanwhile.
  function queueRecovery() {
    if (!attempt?.acked || !attempt.floor) return;
    pending = attempt.floor;
    flushRecovery();
  }

  function onInitialSnapshot(messages: ChatMessage[]) {
    if (!attempt || attempt.floor) return;
    attempt.floor = recoveryFloorFromMessages(messages);
    queueRecovery();
  }

  function subscribe() {
    const handle = joinChatRoom(tripId, {
      onSubscribeAttempt() {
        if (!isActive()) return;
        retireRecovery();
        const state = getState();
        attempt = {
          floor: state.status === "ready" ? recoveryFloorFromState(state) : undefined,
          acked: false,
        };
      },
      onSubscribed() {
        if (!isActive() || !attempt) return;
        attempt.acked = true;
        events.ready();
        queueRecovery();
      },
      onUnsubscribed() {
        if (!isActive()) return;
        retireRecovery();
        if (attempt) attempt.acked = false;
        events.rejected("CHAT_UNSUBSCRIBED");
      },
      onKicked() {
        if (isActive()) markKicked();
      },
      onError(event) {
        if (!isActive()) return;
        if (attempt?.acked) events.reportError(event.error_code);
        else events.rejected(event.error_code);
      },
      onMessage({ message }) {
        if (!isActive()) return;
        events.observeMessage(message);
        dispatch({ type: "UPSERT_CONFIRMED", messages: [message] });
      },
      onMessageDeleted({ message }) {
        if (!isActive()) return;
        events.observeDeletion(message);
        dispatch({ type: "PATCH_CONFIRMED", messages: [message] });
      },
      onReactionUpdate(event) {
        if (!isActive()) return;
        events.observeReaction(event);
        dispatch({
          type: "UPDATE_REACTIONS",
          messageId: event.message_id,
          reactions: event.reactions,
          changeSequence: event.change_sequence,
          updatedAt: event.updated_at,
        });
      },
      onAITypingStarted(event) {
        if (!isActive()) return;
        dispatch({
          type: "AI_TYPING_STARTED",
          interactionId: event.interaction_id,
          requestedByUserId: event.requested_by_user_id,
        });
      },
      onAITypingStopped(event) {
        if (!isActive()) return;
        dispatch({ type: "AI_TYPING_STOPPED", interactionId: event.interaction_id });
      },
    });
    leave = handle.leave;
    return unsubscribe;
  }

  function unsubscribe() {
    leave?.();
    leave = null;
  }

  return { onInitialSnapshot, flushRecovery, subscribe, retireRecovery, unsubscribe };
}
