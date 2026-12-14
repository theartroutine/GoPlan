"use client";

import { createContext, useContext, useRef, useState, type ReactNode, type RefObject } from "react";

import type { ChatMessage } from "@/features/chat/domain/types";

export type ReadingPosition = {
  id: string;
  within: number;
  inset?: number;
  createdAt: string;
};

function useComposerState() {
  const [hasMention, setHasMention] = useState(false);
  const [draft, setDraft] = useState("");
  const [localSending, setLocalSending] = useState(false);
  const [retryId, setRetryId] = useState<string | null>(null);
  return { hasMention, setHasMention, draft, setDraft, localSending, setLocalSending, retryId, setRetryId };
}

type FailedSends = Map<string, { message: ChatMessage; retrying: boolean }>;
const Outbox = createContext<ReturnType<typeof useFailedSends> | null>(null);

function useFailedSends() {
  return useState<FailedSends>(() => new Map());
}

export function useChatOutbox() {
  const local = useFailedSends();
  return useContext(Outbox) ?? local;
}

const Draft = createContext<ReturnType<typeof useComposerState> | null>(null);
const Position = createContext<RefObject<ReadingPosition | null> | null>(null);

// The authorized trip layout owns this lifetime. Never retain a transcript or
// resume a composer in another account, trip or membership role.
export function TripChatContinuityProvider({ children }: { children: ReactNode }) {
  const outbox = useFailedSends();
  const composer = useComposerState();
  const position = useRef<ReadingPosition | null>(null);
  return (
    <Position.Provider value={position}>
      <Outbox.Provider value={outbox}>
        <Draft.Provider value={composer}>{children}</Draft.Provider>
      </Outbox.Provider>
    </Position.Provider>
  );
}

export function useChatDraft() {
  const local = useComposerState();
  return useContext(Draft) ?? local;
}

export function useChatReadingPosition() {
  return useContext(Position);
}
