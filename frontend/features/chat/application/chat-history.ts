import { extractErrorCode, isRoomAccessLostError } from "@/features/chat/application/chat-errors";
import { bffListChatHistory } from "@/features/chat/infrastructure/chat-api";

import type { ChatRoomContext } from "@/features/chat/application/chat-session";
import type { ChatMessage } from "@/features/chat/domain/types";

export const HISTORY_PAGE_SIZE = 30;

export function createChatHistory({ tripId, getState, isActive, dispatch, markKicked }: ChatRoomContext) {
  let loadingOlder = false;

  function loadInitial(onSnapshot: (messages: ChatMessage[]) => void) {
    bffListChatHistory(tripId, { limit: HISTORY_PAGE_SIZE })
      .then((res) => {
        if (!isActive()) return;
        onSnapshot(res.results);
        dispatch({
          type: "INIT_SUCCESS",
          messages: res.results,
          nextCursor: res.next_cursor,
        });
      })
      .catch((error: unknown) => {
        if (!isActive()) return;
        dispatch({
          type: "INIT_ERROR",
          errorCode: extractErrorCode(error, "INIT_FAILED"),
        });
      });
  }

  async function loadOlder() {
    const current = getState();
    if (
      !isActive() ||
      current.status !== "ready" ||
      loadingOlder ||
      !current.hasMoreOlder ||
      current.isLoadingOlder ||
      !current.nextOlderCursor
    ) {
      return;
    }
    loadingOlder = true;
    dispatch({ type: "LOAD_OLDER_START" });
    try {
      const res = await bffListChatHistory(tripId, {
        cursor: current.nextOlderCursor,
        limit: HISTORY_PAGE_SIZE,
      });
      if (!isActive()) return;
      dispatch({
        type: "LOAD_OLDER_SUCCESS",
        messages: res.results,
        nextCursor: res.next_cursor,
      });
    } catch (error) {
      if (!isActive()) return;
      const errorCode = extractErrorCode(error, "LOAD_OLDER_FAILED");
      if (isRoomAccessLostError(errorCode)) {
        markKicked();
      } else {
        dispatch({ type: "LOAD_OLDER_ERROR" });
      }
    } finally {
      loadingOlder = false;
    }
  }

  return { loadInitial, loadOlder };
}
