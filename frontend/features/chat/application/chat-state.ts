import {
  advanceMessageFloor,
  applyHistoryMessages,
  applyRealtimeFullMessage,
  canApplyConfirmedMessage,
  compactKnownOnlyFloors,
  isSafeChangeSequence,
  type ChatTranscript,
} from "@/features/chat/application/chat-transcript";
import type { ChatMessage, ReactionSummary } from "@/features/chat/domain/types";

export type ChatRoomStatus = "loading" | "ready" | "error" | "kicked";
export type SendLockReason = "subscription" | "terminal";

export type ChatState = ChatTranscript & {
  tripId: string | null;
  status: ChatRoomStatus;
  errorCode: string | null;
  sendLockReason: SendLockReason | null;
  hasMoreOlder: boolean;
  nextOlderCursor: string | null;
  isLoadingOlder: boolean;
  historyRequestGeneration: number;
  isSending: boolean;
  activeAIInteractionId: string | null;
  aiTypingRequestedByUserId: string | null;
};

export type ChatAction =
  | { type: "INIT_START"; tripId: string | null }
  | {
      type: "INIT_SUCCESS";
      messages: ChatMessage[];
      nextCursor: string | null;
    }
  | { type: "INIT_ERROR"; errorCode: string }
  | { type: "LOAD_OLDER_START" }
  | {
      type: "LOAD_OLDER_SUCCESS";
      messages: ChatMessage[];
      nextCursor: string | null;
    }
  | { type: "LOAD_OLDER_ERROR" }
  | { type: "UPSERT_CONFIRMED"; messages: ChatMessage[] }
  | { type: "PATCH_CONFIRMED"; messages: ChatMessage[] }
  | { type: "ADD_PENDING"; message: ChatMessage }
  | { type: "CONFIRM_PENDING"; clientMessageId: string; message: ChatMessage }
  | { type: "FAIL_PENDING"; clientMessageId: string }
  | { type: "CLEAR_FAILED"; clientMessageId: string }
  | { type: "LOCK_SEND_TERMINAL" }
  | { type: "LOCK_SUBSCRIPTION"; errorCode: string }
  | { type: "SUBSCRIPTION_READY" }
  | { type: "SEND_START" }
  | { type: "SEND_END" }
  | { type: "KICKED" }
  | { type: "WS_ERROR"; errorCode: string }
  | { type: "CLEAR_ROOM_ERROR" }
  | {
      type: "UPDATE_REACTIONS";
      messageId: string;
      reactions: ReactionSummary[];
      changeSequence: number;
      updatedAt: string;
    }
  | { type: "HIDE_MESSAGES"; messageIds: string[] }
  | { type: "AI_TYPING_STARTED"; interactionId: string; requestedByUserId: string | null }
  | { type: "AI_TYPING_STOPPED"; interactionId: string }
  | { type: "DROP_PENDING"; clientMessageId: string };

export function initialState(): ChatState {
  return {
    tripId: null,
    status: "loading",
    errorCode: null,
    confirmed: new Map(),
    messageFloors: new Map(),
    pending: new Map(),
    hidden: new Set(),
    failed: new Set(),
    sendLockReason: null,
    hasMoreOlder: false,
    nextOlderCursor: null,
    isLoadingOlder: false,
    historyRequestGeneration: 0,
    activeHistoryRequestGeneration: null,
    isSending: false,
    activeAIInteractionId: null,
    aiTypingRequestedByUserId: null,
  };
}

export function chatReducer(state: ChatState, action: ChatAction): ChatState {
  if (state.status === "kicked" && action.type !== "INIT_START" && action.type !== "KICKED") {
    return state;
  }
  switch (action.type) {
    case "INIT_START":
      return {
        ...initialState(),
        tripId: action.tripId,
        historyRequestGeneration: state.historyRequestGeneration + 1,
        activeHistoryRequestGeneration: state.historyRequestGeneration + 1,
      };

    case "INIT_SUCCESS": {
      const { confirmed, messageFloors } = applyHistoryMessages(
        state,
        action.messages,
      );
      const pending = new Map(state.pending);
      const failed = new Set(state.failed);
      for (const m of action.messages) {
        if (state.hidden.has(m.id)) continue;
        if (m.client_message_id) {
          pending.delete(m.client_message_id);
          failed.delete(m.client_message_id);
        }
      }
      return {
        ...state,
        status: "ready",
        errorCode: null,
        confirmed,
        messageFloors,
        pending,
        failed,
        nextOlderCursor: action.nextCursor,
        hasMoreOlder: action.nextCursor !== null,
        activeHistoryRequestGeneration: null,
      };
    }

    case "INIT_ERROR": {
      const messageFloors = new Map(state.messageFloors);
      compactKnownOnlyFloors(
        messageFloors,
        state.activeHistoryRequestGeneration,
      );
      return {
        ...state,
        status: "error",
        errorCode: action.errorCode,
        messageFloors,
        activeHistoryRequestGeneration: null,
      };
    }

    case "LOAD_OLDER_START":
      return {
        ...state,
        isLoadingOlder: true,
        historyRequestGeneration: state.historyRequestGeneration + 1,
        activeHistoryRequestGeneration: state.historyRequestGeneration + 1,
      };

    case "LOAD_OLDER_SUCCESS": {
      const { confirmed, messageFloors } = applyHistoryMessages(
        state,
        action.messages,
      );
      return {
        ...state,
        confirmed,
        messageFloors,
        nextOlderCursor: action.nextCursor,
        hasMoreOlder: action.nextCursor !== null,
        isLoadingOlder: false,
        activeHistoryRequestGeneration: null,
      };
    }

    case "LOAD_OLDER_ERROR": {
      const messageFloors = new Map(state.messageFloors);
      compactKnownOnlyFloors(
        messageFloors,
        state.activeHistoryRequestGeneration,
      );
      return {
        ...state,
        messageFloors,
        isLoadingOlder: false,
        activeHistoryRequestGeneration: null,
      };
    }

    case "UPSERT_CONFIRMED": {
      const confirmed = new Map(state.confirmed);
      const messageFloors = new Map(state.messageFloors);
      const pending = new Map(state.pending);
      const failed = new Set(state.failed);
      let changed = false;
      let didReceiveAICompletion = false;
      for (const m of action.messages) {
        if (state.hidden.has(m.id)) continue;
        const candidate = applyRealtimeFullMessage(
          confirmed.get(m.id),
          m,
          messageFloors.get(m.id),
        );
        if (candidate === null) continue;
        confirmed.set(candidate.id, candidate);
        messageFloors.delete(m.id);
        changed = true;
        didReceiveAICompletion ||= isAICompletionMessage(candidate);
        if (candidate.client_message_id) {
          pending.delete(candidate.client_message_id);
          failed.delete(candidate.client_message_id);
        }
      }
      if (!changed) return state;
      return {
        ...state,
        confirmed,
        messageFloors,
        pending,
        failed,
        errorCode: null,
        ...(didReceiveAICompletion ? clearedAIInteractionState() : {}),
      };
    }

    case "PATCH_CONFIRMED": {
      const confirmed = new Map(state.confirmed);
      const messageFloors = new Map(state.messageFloors);
      const pending = new Map(state.pending);
      const failed = new Set(state.failed);
      let changed = false;
      let didReceiveAICompletion = false;
      for (const m of action.messages) {
        if (state.hidden.has(m.id)) continue;
        if (!confirmed.has(m.id)) {
          const activeHistoryRequestGeneration =
            state.activeHistoryRequestGeneration;
          if (activeHistoryRequestGeneration !== null) {
            const didAdvance = advanceMessageFloor(
              messageFloors,
              m,
              activeHistoryRequestGeneration,
              m,
            );
            changed = didAdvance || changed;
          }
          continue;
        }
        if (
          !canApplyConfirmedMessage(
            confirmed.get(m.id),
            m,
            state.messageFloors.get(m.id),
          )
        ) {
          continue;
        }
        confirmed.set(m.id, m);
        messageFloors.delete(m.id);
        changed = true;
        didReceiveAICompletion ||= isAICompletionMessage(m);
        if (m.client_message_id) {
          pending.delete(m.client_message_id);
          failed.delete(m.client_message_id);
        }
      }
      if (!changed) return state;
      return {
        ...state,
        confirmed,
        messageFloors,
        pending,
        failed,
        errorCode: null,
        ...(didReceiveAICompletion ? clearedAIInteractionState() : {}),
      };
    }

    case "ADD_PENDING": {
      const pending = new Map(state.pending);
      const failed = new Set(state.failed);
      const cid = action.message.client_message_id;
      if (cid) {
        pending.set(cid, action.message);
        failed.delete(cid);
      }
      return { ...state, pending, failed };
    }

    case "CONFIRM_PENDING": {
      const confirmed = new Map(state.confirmed);
      const messageFloors = new Map(state.messageFloors);
      const pending = new Map(state.pending);
      const failed = new Set(state.failed);
      if (
        canApplyConfirmedMessage(
          confirmed.get(action.message.id),
          action.message,
          messageFloors.get(action.message.id),
        )
      ) {
        confirmed.set(action.message.id, action.message);
        messageFloors.delete(action.message.id);
      }
      pending.delete(action.clientMessageId);
      failed.delete(action.clientMessageId);
      return { ...state, confirmed, messageFloors, pending, failed };
    }

    case "FAIL_PENDING": {
      const failed = new Set(state.failed);
      failed.add(action.clientMessageId);
      return { ...state, failed };
    }

    case "CLEAR_FAILED": {
      const failed = new Set(state.failed);
      failed.delete(action.clientMessageId);
      return { ...state, failed };
    }

    case "LOCK_SEND_TERMINAL": {
      return {
        ...state,
        pending: new Map(),
        failed: new Set(),
        sendLockReason: "terminal",
        errorCode: "TRIP_TERMINAL",
        isSending: false,
        ...clearedAIInteractionState(),
      };
    }

    case "LOCK_SUBSCRIPTION":
      if (state.sendLockReason === "terminal") return state;
      return {
        ...state,
        sendLockReason: "subscription",
        errorCode: action.errorCode,
      };

    case "SUBSCRIPTION_READY":
      if (state.sendLockReason === "terminal") return state;
      return {
        ...state,
        sendLockReason: null,
        errorCode: null,
      };

    case "SEND_START":
      return { ...state, isSending: true };

    case "SEND_END":
      return { ...state, isSending: false };

    case "KICKED":
      return { ...initialState(), tripId: state.tripId, status: "kicked" };

    case "WS_ERROR":
      // Surface the latest error code without tearing the room down. The WS
      // layer keeps the socket; the room may be transiently unreachable.
      return { ...state, errorCode: action.errorCode };

    case "CLEAR_ROOM_ERROR":
      return { ...state, errorCode: null };

    case "UPDATE_REACTIONS": {
      const existing = state.confirmed.get(action.messageId);
      const existingFloor = state.messageFloors.get(action.messageId);
      if (
        !isSafeChangeSequence(action.changeSequence) ||
        (existingFloor !== undefined &&
          (existingFloor.tombstoned ||
            action.changeSequence < existingFloor.changeSequence)) ||
        existing?.is_deleted_for_everyone ||
        (existing !== undefined &&
          action.changeSequence < existing.change_sequence)
      ) {
        return state;
      }
      const messageFloors = new Map(state.messageFloors);
      if (!existing) {
        const activeHistoryRequestGeneration =
          state.activeHistoryRequestGeneration;
        if (activeHistoryRequestGeneration === null) return state;
        const previousSnapshot = existingFloor?.reactionSnapshot;
        if (
          existingFloor !== undefined &&
          (existingFloor.tombstoned ||
            action.changeSequence < existingFloor.changeSequence ||
            (action.changeSequence === existingFloor.changeSequence &&
              previousSnapshot === undefined))
        ) {
          return state;
        }
        messageFloors.set(action.messageId, {
          changeSequence: action.changeSequence,
          tombstoned: false,
          observedHistoryRequestGeneration: activeHistoryRequestGeneration,
          reactionSnapshot: {
            reactions: action.reactions,
            changeSequence: action.changeSequence,
            updatedAt: action.updatedAt,
          },
        });
        return { ...state, messageFloors };
      }
      messageFloors.delete(action.messageId);
      const confirmed = new Map(state.confirmed);
      confirmed.set(action.messageId, {
        ...existing,
        reactions: action.reactions,
        change_sequence: action.changeSequence,
        updated_at: action.updatedAt,
      });
      return { ...state, confirmed, messageFloors, errorCode: null };
    }

    case "HIDE_MESSAGES": {
      const confirmed = new Map(state.confirmed);
      const messageFloors = new Map(state.messageFloors);
      const pending = new Map(state.pending);
      const hidden = new Set(state.hidden);
      for (const messageId of action.messageIds) {
        hidden.add(messageId);
        confirmed.delete(messageId);
        messageFloors.delete(messageId);
        pending.delete(messageId);
      }
      return {
        ...state,
        confirmed,
        messageFloors,
        pending,
        hidden,
        errorCode: null,
      };
    }

    case "AI_TYPING_STARTED":
      return {
        ...state,
        activeAIInteractionId: action.interactionId,
        aiTypingRequestedByUserId: action.requestedByUserId,
      };

    case "AI_TYPING_STOPPED":
      if (state.activeAIInteractionId !== action.interactionId) return state;
      return { ...state, activeAIInteractionId: null, aiTypingRequestedByUserId: null };

    case "DROP_PENDING": {
      const pending = new Map(state.pending);
      const failed = new Set(state.failed);
      pending.delete(action.clientMessageId);
      failed.delete(action.clientMessageId);
      return { ...state, pending, failed };
    }

    default:
      return state;
  }
}

function isAICompletionMessage(message: ChatMessage): boolean {
  return (
    message.sender_kind === "AI" &&
    (message.ai_status === "SUCCESS" || message.ai_status === "ERROR")
  );
}

function clearedAIInteractionState() {
  return {
    activeAIInteractionId: null,
    aiTypingRequestedByUserId: null,
  };
}
