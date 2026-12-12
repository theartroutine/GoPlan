import { extractErrorCode, isRoomAccessLostError } from "@/features/chat/application/chat-errors";
import { HISTORY_PAGE_SIZE } from "@/features/chat/application/chat-history";
import { compareMessages, isSafeChangeSequence } from "@/features/chat/application/chat-transcript";
import {
  bffGapFillChatMessages,
  bffListChatHistory,
  bffSyncChangedChatMessages,
} from "@/features/chat/infrastructure/chat-api";

import type { ChatState, ChatAction } from "@/features/chat/application/chat-state";
import type { ChatMessage } from "@/features/chat/domain/types";

const GAP_FILL_PAGE_SIZE = 100;
const GAP_FILL_MAX_PAGES = 50; // hard upper bound to avoid infinite loops
const RECOVERY_REQUEST_MAX_ATTEMPTS = 2;
const RECOVERY_RETRY_DELAY_MS = 50;

type ChangedSyncCursor = { changeSequence: number; id: string };
export type RecoveryFloor = {
  gapSinceId: string | null;
  changedCursor: ChangedSyncCursor | null;
};

function latestChangedCursorFromMessages(
  messages: Iterable<ChatMessage>,
): ChangedSyncCursor | null {
  let latest: ChangedSyncCursor | null = null;
  for (const message of messages) {
    if (!isSafeChangeSequence(message.change_sequence)) continue;
    if (
      latest === null ||
      message.change_sequence > latest.changeSequence ||
      (message.change_sequence === latest.changeSequence && message.id > latest.id)
    ) {
      latest = { changeSequence: message.change_sequence, id: message.id };
    }
  }
  return latest;
}

export function recoveryFloorFromMessages(messages: Iterable<ChatMessage>): RecoveryFloor {
  const materialized = [...messages];
  let latestMessage: ChatMessage | null = null;
  for (const message of materialized) {
    if (latestMessage === null || compareMessages(message, latestMessage) > 0) {
      latestMessage = message;
    }
  }
  return {
    gapSinceId: latestMessage?.id ?? null,
    changedCursor: latestChangedCursorFromMessages(materialized),
  };
}

export function recoveryFloorFromState(state: ChatState): RecoveryFloor {
  const floor = recoveryFloorFromMessages(state.confirmed.values());
  let changedCursor = floor.changedCursor;
  for (const [id, sequenceFloor] of state.messageFloors) {
    if (
      changedCursor === null ||
      sequenceFloor.changeSequence > changedCursor.changeSequence ||
      (sequenceFloor.changeSequence === changedCursor.changeSequence &&
        id > changedCursor.id)
    ) {
      changedCursor = { changeSequence: sequenceFloor.changeSequence, id };
    }
  }
  return { ...floor, changedCursor };
}

type RecoveryRequestResult<T> =
  | { status: "ok"; value: T }
  | { status: "stale" }
  | { status: "error"; error: unknown };

async function retryRecoveryRequest<T>(
  request: () => Promise<T>,
  shouldApply: () => boolean,
): Promise<RecoveryRequestResult<T>> {
  for (let attempt = 0; attempt < RECOVERY_REQUEST_MAX_ATTEMPTS; attempt += 1) {
    if (!shouldApply()) return { status: "stale" };
    try {
      const value = await request();
      return shouldApply() ? { status: "ok", value } : { status: "stale" };
    } catch (error) {
      if (!shouldApply()) return { status: "stale" };
      const errorCode = extractErrorCode(error, "RECOVERY_FAILED");
      if (
        isRoomAccessLostError(errorCode) ||
        attempt + 1 >= RECOVERY_REQUEST_MAX_ATTEMPTS
      ) {
        return { status: "error", error };
      }
      await new Promise<void>((resolve) => {
        setTimeout(resolve, RECOVERY_RETRY_DELAY_MS);
      });
    }
  }
  return { status: "stale" };
}

function surfaceRecoveryError(
  error: unknown,
  fallback: string,
  shouldApply: () => boolean,
  dispatch: React.Dispatch<ChatAction>,
  markKicked: () => void,
): void {
  if (!shouldApply()) return;
  const errorCode = extractErrorCode(error, fallback);
  if (isRoomAccessLostError(errorCode)) {
    markKicked();
    return;
  }
  dispatch({ type: "WS_ERROR", errorCode });
}

export async function runPostSubscribeCatchUp(
  tripId: string,
  dispatch: React.Dispatch<ChatAction>,
  floor: RecoveryFloor,
  shouldApply: () => boolean,
  markKicked: () => void,
  signal: AbortSignal,
): Promise<void> {
  const gapResult = await runGapFill(
    tripId,
    floor.gapSinceId,
    dispatch,
    shouldApply,
    markKicked,
    signal,
  );
  if (!gapResult.completed || !shouldApply()) return;
  const syncCursor = floor.changedCursor ?? gapResult.fallbackCursor;
  if (syncCursor !== null) {
    await runChangedSync(
      tripId,
      syncCursor.changeSequence,
      syncCursor.id,
      dispatch,
      shouldApply,
      markKicked,
      signal,
    );
  }
}

async function runGapFill(
  tripId: string,
  initialSinceId: string | null,
  dispatch: React.Dispatch<ChatAction>,
  shouldApply: () => boolean,
  markKicked: () => void,
  signal: AbortSignal,
): Promise<{ completed: boolean; fallbackCursor: ChangedSyncCursor | null }> {
  if (initialSinceId === null) {
    const requestResult = await retryRecoveryRequest(
      () => bffListChatHistory(tripId, { limit: HISTORY_PAGE_SIZE }, signal),
      shouldApply,
    );
    if (requestResult.status === "error") {
      surfaceRecoveryError(
        requestResult.error,
        "GAP_FILL_FAILED",
        shouldApply,
        dispatch,
        markKicked,
      );
      return { completed: false, fallbackCursor: null };
    }
    if (requestResult.status === "stale") {
      return { completed: false, fallbackCursor: null };
    }
    dispatch({
      type: "INIT_SUCCESS",
      messages: requestResult.value.results,
      nextCursor: requestResult.value.next_cursor,
    });
    return {
      completed: true,
      fallbackCursor: latestChangedCursorFromMessages(requestResult.value.results),
    };
  }

  let since = initialSinceId;
  for (let page = 0; page < GAP_FILL_MAX_PAGES; page += 1) {
    const requestResult = await retryRecoveryRequest(
      () =>
        bffGapFillChatMessages(tripId, {
          since,
          limit: GAP_FILL_PAGE_SIZE,
        }, signal),
      shouldApply,
    );
    if (requestResult.status === "error") {
      surfaceRecoveryError(
        requestResult.error,
        "GAP_FILL_FAILED",
        shouldApply,
        dispatch,
        markKicked,
      );
      return { completed: false, fallbackCursor: null };
    }
    if (requestResult.status === "stale") {
      return { completed: false, fallbackCursor: null };
    }
    const res = requestResult.value;
    if (res.results.length === 0) {
      if (res.has_more) {
        dispatch({ type: "WS_ERROR", errorCode: "GAP_FILL_INCOMPLETE" });
        return { completed: false, fallbackCursor: null };
      }
      return { completed: true, fallbackCursor: null };
    }
    dispatch({ type: "UPSERT_CONFIRMED", messages: res.results });
    if (!res.has_more) return { completed: true, fallbackCursor: null };
    since = res.results[res.results.length - 1].id;
  }
  if (shouldApply()) {
    dispatch({ type: "WS_ERROR", errorCode: "GAP_FILL_INCOMPLETE" });
  }
  return { completed: false, fallbackCursor: null };
}

async function runChangedSync(
  tripId: string,
  changedSince: number,
  initialChangedSinceId: string | undefined,
  dispatch: React.Dispatch<ChatAction>,
  shouldApply: () => boolean,
  markKicked: () => void,
  signal: AbortSignal,
): Promise<void> {
  let changedSinceCursor = changedSince;
  let changedSinceId = initialChangedSinceId;
  for (let page = 0; page < GAP_FILL_MAX_PAGES; page += 1) {
    const options = {
      changed_since: changedSinceCursor,
      limit: GAP_FILL_PAGE_SIZE,
      ...(changedSinceId ? { changed_since_id: changedSinceId } : {}),
    };
    const requestResult = await retryRecoveryRequest(
      () => bffSyncChangedChatMessages(tripId, options, signal),
      shouldApply,
    );
    if (requestResult.status === "error") {
      surfaceRecoveryError(
        requestResult.error,
        "CHANGE_SYNC_FAILED",
        shouldApply,
        dispatch,
        markKicked,
      );
      return;
    }
    if (requestResult.status === "stale") return;
    const res = requestResult.value;
    if (res.results.length === 0) {
      if (res.has_more) {
        dispatch({ type: "WS_ERROR", errorCode: "CHANGE_SYNC_INCOMPLETE" });
      }
      return;
    }
    dispatch({ type: "PATCH_CONFIRMED", messages: res.results });
    if (!res.has_more) return;
    const last = res.results[res.results.length - 1];
    changedSinceCursor = last.change_sequence;
    changedSinceId = last.id;
  }
  if (shouldApply()) {
    dispatch({ type: "WS_ERROR", errorCode: "CHANGE_SYNC_INCOMPLETE" });
  }
}
