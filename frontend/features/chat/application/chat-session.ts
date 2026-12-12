import { isRoomAccessLostError } from "@/features/chat/application/chat-errors";
import { createChatHistory } from "@/features/chat/application/chat-history";
import { createMessageMutations } from "@/features/chat/application/chat-message-mutations";
import { createChatSend } from "@/features/chat/application/chat-send";
import { createChatSubscription } from "@/features/chat/application/chat-subscription";

import type { ChatAction, ChatState, SendLockReason } from "@/features/chat/application/chat-state";

export type ChatRoomContext = {
  tripId: string;
  getState: () => ChatState;
  dispatch: React.Dispatch<ChatAction>;
  isActive: () => boolean;
  markKicked: () => void;
};

export type ChatMutationContext = ChatRoomContext & {
  canMutate: () => boolean;
  canSettle: () => boolean;
  reportError: (errorCode: string) => void;
};

// One instance per effect setup, including a remount of the same trip.
// Old callbacks retain their own locks and cannot release a new session's work.
export function createChatSession(
  tripId: string,
  getState: () => ChatState,
  dispatch: React.Dispatch<ChatAction>,
  isRendered: () => boolean,
) {
  let disposed = false;
  let lock: SendLockReason | null = null;
  const isActive = () => !disposed && isRendered();

  function dispose() {
    disposed = true;
    subscription.retireRecovery();
  }

  function markKicked() {
    dispose();
    subscription.unsubscribe();
    dispatch({ type: "KICKED" });
  }

  function reportError(errorCode: string) {
    if (errorCode === "TRIP_TERMINAL") {
      lock = "terminal";
      dispatch({ type: "LOCK_SEND_TERMINAL" });
    } else if (isRoomAccessLostError(errorCode)) {
      markKicked();
    } else {
      dispatch({ type: "WS_ERROR", errorCode });
    }
  }

  const room: ChatMutationContext = {
    tripId,
    getState,
    dispatch,
    isActive,
    markKicked,
    reportError,
    canMutate: () => isActive() && getState().status === "ready" && lock === null,
    // Subscription rejection blocks new writes but does not cancel earlier HTTP writes.
    canSettle: () => isActive() && lock !== "terminal",
  };
  const history = createChatHistory(room);
  const send = createChatSend(room);
  const messages = createMessageMutations(room);
  const subscription = createChatSubscription(room, {
    ready() {
      if (lock === "terminal") return;
      lock = null;
      dispatch({ type: "SUBSCRIPTION_READY" });
    },
    rejected(errorCode) {
      if (errorCode === "TRIP_TERMINAL" || isRoomAccessLostError(errorCode)) {
        reportError(errorCode);
        return;
      }
      if (lock === "terminal") return;
      lock = "subscription";
      dispatch({ type: "LOCK_SUBSCRIPTION", errorCode });
    },
    reportError,
    observeMessage: send.observeMessage,
    observeDeletion: messages.observeDeletion,
    observeReaction: messages.observeReaction,
  });

  return {
    tripId,
    loadInitial: () => history.loadInitial(subscription.onInitialSnapshot),
    flushRecovery: subscription.flushRecovery,
    subscribe: subscription.subscribe,
    dispose,
    loadOlder: history.loadOlder,
    sendMessage: send.sendMessage,
    retryPending: send.retryPending,
    toggleReaction: messages.toggleReaction,
    deleteMessage: messages.deleteMessage,
    hideMessagesForMe: messages.hideMessagesForMe,
  };
}
