"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef } from "react";

import { createChatSession } from "@/features/chat/application/chat-session";
import { chatReducer, initialState } from "@/features/chat/application/chat-state";
import { selectVisibleMessages } from "@/features/chat/application/chat-transcript";
import { canonicalizeChatTripId } from "@/features/chat/domain/trip-id";

import type { HideMessagesOutcome } from "@/features/chat/application/chat-message-mutations";
import type { ChatViewer, SendOutcome } from "@/features/chat/application/chat-send";
import type { ChatRoomStatus, SendLockReason } from "@/features/chat/application/chat-state";
import type { ChatMessage, DeleteChatMessageMode } from "@/features/chat/domain/types";

export type { HideMessagesOutcome } from "@/features/chat/application/chat-message-mutations";
export type { ChatRoomStatus } from "@/features/chat/application/chat-state";

export type UseTripChatResult = {
  status: ChatRoomStatus;
  errorCode: string | null;
  /** Messages in ascending order by (created_at, id). Includes optimistic. */
  messages: ChatMessage[];
  /** Set of client_message_ids that haven't been confirmed by server yet. */
  pendingClientIds: Set<string>;
  /** Set of client_message_ids whose POST resolved with an error. */
  failedClientIds: Set<string>;
  sendLockReason: SendLockReason | null;
  hasMoreOlder: boolean;
  isLoadingOlder: boolean;
  isSending: boolean;
  isAITyping: boolean;
  loadOlder: () => Promise<void>;
  sendMessage: (content: string, clientMessageId?: string) => Promise<SendOutcome>;
  retryPending: (clientMessageId: string) => Promise<SendOutcome>;
  toggleReaction: (messageId: string, emoji: string) => Promise<void>;
  deleteMessage: (messageId: string, mode: DeleteChatMessageMode) => Promise<void>;
  hideMessagesForMe: (messageIds: string[]) => Promise<HideMessagesOutcome>;
};

export function useTripChat(rawTripId: string, currentUser: ChatViewer): UseTripChatResult {
  const tripId = canonicalizeChatTripId(rawTripId);
  const [state, dispatch] = useReducer(chatReducer, undefined, initialState);
  const stateRef = useRef(state);
  const tripIdRef = useRef(tripId);
  const sessionRef = useRef<ReturnType<typeof createChatSession> | null>(null);

  useLayoutEffect(() => {
    stateRef.current = state;
    tripIdRef.current = tripId;
  }, [state, tripId]);

  // TripProvider remounts the chat tree on account changes. Within a mount,
  // switch ownership before joining the bridge, which may subscribe synchronously.
  useEffect(() => {
    stateRef.current = initialState();
    dispatch({ type: "INIT_START", tripId });
    if (tripId === null) {
      dispatch({ type: "INIT_ERROR", errorCode: "INVALID_TRIP_ID" });
      return;
    }

    const session = createChatSession(
      tripId,
      () => stateRef.current,
      dispatch,
      () => tripIdRef.current === tripId,
    );
    sessionRef.current = session;
    session.loadInitial();
    return () => {
      sessionRef.current = null;
      session.dispose();
    };
  }, [tripId]);

  useEffect(() => {
    sessionRef.current?.flushRecovery();
  }, [state.status]);

  useEffect(() => {
    if (tripId !== null) return sessionRef.current?.subscribe();
  }, [tripId]);

  const getSession = useCallback(() => {
    const session = sessionRef.current;
    return session?.tripId === tripId ? session : null;
  }, [tripId]);

  const { id, display_name, identify_tag, avatar_url } = currentUser;
  const viewer = useMemo(
    () => ({ id, display_name, identify_tag, avatar_url }),
    [id, display_name, identify_tag, avatar_url],
  );
  const loadOlder = useCallback(async () => getSession()?.loadOlder(), [getSession]);
  const sendMessage = useCallback(
    async (content: string, clientMessageId?: string): Promise<SendOutcome> => {
      const trimmed = content.trim();
      if (!trimmed || tripId === null) return "failed";
      return getSession()?.sendMessage(viewer, trimmed, clientMessageId) ?? "blocked";
    },
    [getSession, tripId, viewer],
  );
  const retryPending = useCallback(
    async (clientMessageId: string): Promise<SendOutcome> =>
      getSession()?.retryPending(viewer, clientMessageId) ?? "failed",
    [getSession, viewer],
  );
  const toggleReaction = useCallback(
    async (messageId: string, emoji: string) => getSession()?.toggleReaction(id, messageId, emoji),
    [getSession, id],
  );
  const deleteMessage = useCallback(
    async (messageId: string, mode: DeleteChatMessageMode) => getSession()?.deleteMessage(messageId, mode),
    [getSession],
  );
  const hideMessagesForMe = useCallback(
    async (messageIds: string[]): Promise<HideMessagesOutcome> =>
      getSession()?.hideMessagesForMe(messageIds) ?? {
        status: "blocked",
        hiddenIds: [],
        failedIds: Array.from(new Set(messageIds)),
      },
    [getSession],
  );

  const isRenderedResourceActive = state.tripId === tripId;
  return {
    status: isRenderedResourceActive ? state.status : "loading",
    errorCode: isRenderedResourceActive ? state.errorCode : null,
    messages: isRenderedResourceActive ? selectVisibleMessages(state) : [],
    pendingClientIds: isRenderedResourceActive
      ? new Set(state.pending.keys())
      : new Set<string>(),
    failedClientIds: isRenderedResourceActive
      ? new Set(state.failed)
      : new Set<string>(),
    sendLockReason: isRenderedResourceActive ? state.sendLockReason : null,
    hasMoreOlder: isRenderedResourceActive ? state.hasMoreOlder : false,
    isLoadingOlder: isRenderedResourceActive ? state.isLoadingOlder : false,
    isSending: isRenderedResourceActive ? state.isSending : false,
    isAITyping:
      isRenderedResourceActive && state.activeAIInteractionId !== null,
    loadOlder,
    sendMessage,
    retryPending,
    toggleReaction,
    deleteMessage,
    hideMessagesForMe,
  };
}
