import type { ChatMessage, ReactionSummary } from "@/features/chat/domain/types";

type UnknownReactionSnapshot = {
  reactions: ReactionSummary[];
  changeSequence: number;
  updatedAt: string;
};
type MessageSequenceFloor = {
  changeSequence: number;
  tombstoned: boolean;
  /** History request already in flight when this known-only update arrived. */
  observedHistoryRequestGeneration?: number;
  reactionSnapshot?: UnknownReactionSnapshot;
  /** Full changed-sync row, held until history proves the message is in view. */
  fullSnapshot?: ChatMessage;
};

export type ChatTranscript = {
  /** id → message, source of truth for confirmed (server-acknowledged) messages. */
  confirmed: Map<string, ChatMessage>;
  /** Highest known sequence/tombstone state, including unloaded known-only patches. */
  messageFloors: Map<string, MessageSequenceFloor>;
  /** client_message_id → optimistic ChatMessage, replaced once confirmed. */
  pending: Map<string, ChatMessage>;
  /** Server ids hidden in this session through "remove for me". */
  hidden: Set<string>;
  failed: Set<string>;
  activeHistoryRequestGeneration: number | null;
};

export function isSafeChangeSequence(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

export function canApplyConfirmedMessage(
  existing: ChatMessage | undefined,
  incoming: ChatMessage,
  floor: MessageSequenceFloor | undefined,
): boolean {
  if (!isSafeChangeSequence(incoming.change_sequence)) return false;
  if (floor !== undefined) {
    if (incoming.change_sequence < floor.changeSequence) return false;
    if (floor.tombstoned && !incoming.is_deleted_for_everyone) return false;
  }
  if (existing === undefined) return true;
  if (incoming.change_sequence < existing.change_sequence) return false;
  // A global-delete tombstone is irreversible. A later stale/full payload must
  // never resurrect its content, actions, or reactions.
  if (existing.is_deleted_for_everyone && !incoming.is_deleted_for_everyone) {
    return false;
  }
  return true;
}

export function advanceMessageFloor(
  floors: Map<string, MessageSequenceFloor>,
  message: ChatMessage,
  observedHistoryRequestGeneration?: number,
  fullSnapshot?: ChatMessage,
): boolean {
  if (!isSafeChangeSequence(message.change_sequence)) return false;
  const existing = floors.get(message.id);
  if (existing?.tombstoned && !message.is_deleted_for_everyone) return false;
  if (existing === undefined || message.change_sequence > existing.changeSequence) {
    floors.set(message.id, {
      changeSequence: message.change_sequence,
      tombstoned: Boolean(existing?.tombstoned || message.is_deleted_for_everyone),
      ...(observedHistoryRequestGeneration !== undefined
        ? { observedHistoryRequestGeneration }
        : {}),
      ...(fullSnapshot !== undefined ? { fullSnapshot } : {}),
    });
    return true;
  }
  if (
    message.change_sequence === existing.changeSequence &&
    message.is_deleted_for_everyone &&
    !existing.tombstoned
  ) {
    floors.set(message.id, {
      changeSequence: existing.changeSequence,
      tombstoned: true,
      ...(observedHistoryRequestGeneration !== undefined
        ? { observedHistoryRequestGeneration }
        : existing.observedHistoryRequestGeneration !== undefined
          ? {
              observedHistoryRequestGeneration:
                existing.observedHistoryRequestGeneration,
            }
          : {}),
      ...(fullSnapshot !== undefined ? { fullSnapshot } : {}),
    });
    return true;
  }
  return false;
}

function withoutReactionSnapshot(
  floor: MessageSequenceFloor | undefined,
): MessageSequenceFloor | undefined {
  if (floor === undefined || floor.reactionSnapshot === undefined) return floor;
  if (!floor.tombstoned) return undefined;
  return {
    changeSequence: floor.changeSequence,
    tombstoned: true,
    ...(floor.observedHistoryRequestGeneration !== undefined
      ? {
          observedHistoryRequestGeneration:
            floor.observedHistoryRequestGeneration,
        }
      : {}),
    ...(floor.fullSnapshot !== undefined
      ? { fullSnapshot: floor.fullSnapshot }
      : {}),
  };
}

function withReactionSnapshot(
  message: ChatMessage,
  snapshot: UnknownReactionSnapshot,
): ChatMessage {
  return {
    ...message,
    reactions: snapshot.reactions,
    change_sequence: snapshot.changeSequence,
    updated_at: snapshot.updatedAt,
  };
}

export function compactKnownOnlyFloors(
  messageFloors: Map<string, MessageSequenceFloor>,
  settledHistoryRequestGeneration: number | null,
): void {
  if (settledHistoryRequestGeneration === null) return;
  for (const [messageId, floor] of messageFloors) {
    const observedGeneration = floor.observedHistoryRequestGeneration;
    if (
      observedGeneration !== undefined &&
      observedGeneration <= settledHistoryRequestGeneration
    ) {
      messageFloors.delete(messageId);
    }
  }
}

export function applyHistoryMessages(
  state: ChatTranscript,
  messages: ChatMessage[],
): {
  confirmed: Map<string, ChatMessage>;
  messageFloors: Map<string, MessageSequenceFloor>;
} {
  const confirmed = new Map(state.confirmed);
  const messageFloors = new Map(state.messageFloors);
  const activeRequestGeneration = state.activeHistoryRequestGeneration;

  for (const message of messages) {
    if (state.hidden.has(message.id)) continue;
    const floor = messageFloors.get(message.id);
    const snapshot = floor?.reactionSnapshot;
    const arrivedDuringThisRequest =
      activeRequestGeneration !== null &&
      floor?.observedHistoryRequestGeneration === activeRequestGeneration;
    const candidate =
      floor?.fullSnapshot !== undefined &&
      message.change_sequence <= floor.fullSnapshot.change_sequence
        ? floor.fullSnapshot
        : arrivedDuringThisRequest &&
            snapshot !== undefined &&
            message.change_sequence < snapshot.changeSequence
          ? withReactionSnapshot(message, snapshot)
          : message;
    const blockingFloor =
      floor?.tombstoned ||
      floor?.fullSnapshot !== undefined ||
      arrivedDuringThisRequest
        ? withoutReactionSnapshot(floor)
        : undefined;

    if (
      canApplyConfirmedMessage(
        confirmed.get(candidate.id),
        candidate,
        blockingFloor,
      )
    ) {
      confirmed.set(candidate.id, candidate);
      messageFloors.delete(candidate.id);
    }
  }

  // Once the pre-patch history request settles, any known-only update that it
  // did not materialize has served its purpose. Future pages start after the
  // update and are authoritative, so retaining the floor would only leak state.
  compactKnownOnlyFloors(messageFloors, activeRequestGeneration);

  return { confirmed, messageFloors };
}

export function applyRealtimeFullMessage(
  existing: ChatMessage | undefined,
  incoming: ChatMessage,
  floor: MessageSequenceFloor | undefined,
): ChatMessage | null {
  const snapshot = floor?.reactionSnapshot;
  const candidate =
    floor?.fullSnapshot !== undefined &&
    incoming.change_sequence <= floor.fullSnapshot.change_sequence
      ? floor.fullSnapshot
      : snapshot !== undefined &&
          !floor?.tombstoned &&
          incoming.change_sequence < snapshot.changeSequence
        ? withReactionSnapshot(incoming, snapshot)
        : incoming;
  return canApplyConfirmedMessage(existing, candidate, withoutReactionSnapshot(floor))
    ? candidate
    : null;
}

export function compareMessages(a: ChatMessage, b: ChatMessage): number {
  if (a.created_at !== b.created_at) {
    return a.created_at < b.created_at ? -1 : 1;
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function selectVisibleMessages(state: ChatTranscript): ChatMessage[] {
  const all: ChatMessage[] = [];
  for (const m of state.confirmed.values()) {
    if (!state.hidden.has(m.id)) all.push(m);
  }
  for (const m of state.pending.values()) {
    if (state.hidden.has(m.id)) continue;
    // Hide pending whose confirmed twin has already arrived.
    const cid = m.client_message_id;
    if (cid) {
      let confirmedTwinExists = false;
      for (const c of state.confirmed.values()) {
        if (c.client_message_id === cid) {
          confirmedTwinExists = true;
          break;
        }
      }
      if (confirmedTwinExists) continue;
    }
    all.push(m);
  }
  all.sort(compareMessages);
  return all;
}
