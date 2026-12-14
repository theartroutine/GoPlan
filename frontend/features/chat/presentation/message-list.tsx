"use client";

import {
  Fragment,
  memo,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";

import type {
  ChatMessage,
  DeleteChatMessageMode,
} from "@/features/chat/domain/types";
import { AITypingIndicator } from "@/features/chat/presentation/ai-typing-indicator";
import { MessageBubble } from "@/features/chat/presentation/message-bubble";
import { useMessageWindow } from "@/features/chat/presentation/message-window";
import { Button } from "@/shared/ui/button";
import { Spinner } from "@/shared/ui/spinner";

type Props = {
  tripId?: string;
  timeZone?: string;
  messages: ChatMessage[];
  currentUserId: string;
  captainUserId?: string | null;
  pendingClientIds: Set<string>;
  failedClientIds: Set<string>;
  hasMoreOlder: boolean;
  isLoadingOlder: boolean;
  onLoadOlder: () => void;
  onRetry: (clientMessageId: string) => void;
  onToggleReaction?: (messageId: string, emoji: string) => void;
  onDeleteMessage?: (messageId: string, mode: DeleteChatMessageMode) => void;
  onHideMessagesForMe?: (messageIds: string[]) => void;
  isAITyping?: boolean;
};

const MemoBubble = memo(MessageBubble);
const SCROLL_LOAD_TRIGGER_PX = 200;
const GROUP_GAP_MS = 5 * 60 * 1000;

function senderKey(m: ChatMessage): string {
  return m.sender.id ?? `name:${m.sender.display_name}`;
}

function sameGroup(a: ChatMessage, b: ChatMessage): boolean {
  if (a.sender_kind === "AI" || b.sender_kind === "AI" || senderKey(a) !== senderKey(b)) return false;
  const tA = Date.parse(a.created_at);
  const tB = Date.parse(b.created_at);
  if (Number.isNaN(tA) || Number.isNaN(tB)) return true;
  return Math.abs(tB - tA) <= GROUP_GAP_MS;
}

export function MessageList(props: Props) {
  return <RoomMessages key={props.tripId} {...props} />;
}

function RoomMessages({
  tripId,
  timeZone,
  messages,
  currentUserId,
  captainUserId = null,
  pendingClientIds,
  failedClientIds,
  hasMoreOlder,
  isLoadingOlder,
  onLoadOlder,
  onRetry,
  onToggleReaction,
  onDeleteMessage,
  onHideMessagesForMe,
  isAITyping = false,
}: Props) {
  const dayFormat = useMemo(() => new Intl.DateTimeFormat("en-GB", {
    timeZone, dateStyle: "medium",
  }), [timeZone]);
  function dayOf(message: ChatMessage) {
    const timestamp = Date.parse(message.created_at);
    return Number.isFinite(timestamp) ? dayFormat.format(timestamp) : "";
  }
  const { scroller, list, rows, offsets, start, end, focusRow, pinDraft, showRow, cancelResume } =
    useMessageWindow(messages, { hasMoreOlder, isLoadingOlder, onLoadOlder });
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [activeMessageId, setActiveMessageId] = useState<string | null>(null);
  const [openReactionPickerMessageId, setOpenReactionPickerMessageId] =
    useState<string | null>(null);
  // Only auto-load older when the user has actually interacted with the
  // scroller. Keeps the initial render (which can have scrollTop ≈ 0 if there
  // are few messages) from triggering a load immediately on mount.
  const userInteractedRef = useRef(false);
  const isSelectionMode = selectedIds.size > 0;

  const activateMessage = useCallback((messageId: string) => {
    setActiveMessageId(messageId);
    setOpenReactionPickerMessageId((current) =>
      current === null || current === messageId ? current : null,
    );
  }, []);

  const deactivateMessage = useCallback((messageId: string) => {
    setActiveMessageId((current) => (current === messageId ? null : current));
    setOpenReactionPickerMessageId((current) =>
      current === messageId ? null : current,
    );
  }, []);

  const clearActiveMessage = useCallback(() => {
    setActiveMessageId(null);
    setOpenReactionPickerMessageId(null);
  }, []);

  const clearActiveMessageFromBlankSpace = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      const target = event.target;
      if (!(target instanceof Element)) {
        clearActiveMessage();
        return;
      }

      if (target.closest("[data-chat-message-hover-surface]") !== null) {
        return;
      }

      if (target.closest('[data-chat-message-active="true"]') !== null) {
        return;
      }

      clearActiveMessage();
    },
    [clearActiveMessage],
  );

  const setReactionPickerOpen = useCallback(
    (messageId: string, open: boolean) => {
      if (open) {
        setActiveMessageId(messageId);
        setOpenReactionPickerMessageId(messageId);
        return;
      }

      setOpenReactionPickerMessageId((current) =>
        current === messageId ? null : current,
      );
    },
    [],
  );

  // Selection mode replaces the focused action with a checkbox, and vice versa.
  const selectionRow = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!selectionRow.current) return;
    const target = isSelectionMode ? "[data-message-select]" : "[data-chat-message-hover-region]";
    selectionRow.current.querySelector<HTMLElement>(target)?.focus();
    if (!isSelectionMode) selectionRow.current = null;
  }, [isSelectionMode]);

  const toggleSelected = useCallback((messageId: string) => {
    if (document.activeElement?.matches(":focus-visible")) {
      selectionRow.current = document.activeElement.closest("[data-message-id]");
    }
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(messageId)) {
        next.delete(messageId);
      } else {
        next.add(messageId);
      }
      return next;
    });
  }, []);

  const clearSelection = () => setSelectedIds(new Set());

  const hideSelectedForMe = () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    onHideMessagesForMe?.(ids);
    clearSelection();
  };

  const markInput = () => {
    cancelResume();
    userInteractedRef.current = true;
  };

  const loadEarlier = () => {
    userInteractedRef.current = false;
    if (hasMoreOlder && !isLoadingOlder) onLoadOlder();
  };

  function gap(from: number, to: number) {
    if (from >= to) return null;
    return <div aria-hidden="true" style={{ height: offsets[to] - offsets[from] }} />;
  }

  // Keep keyboard paging outside the moving spacers so Tab cannot unmount its target.
  function pageButton(earlier: boolean) {
    return (
      <div className={`sticky z-20 h-0 shrink-0 ${earlier ? "top-0" : "bottom-0"}`}>
        <button
          type="button"
          className={`sr-only focus:not-sr-only focus:absolute focus:bg-background ${earlier ? "top-0" : "bottom-0"}`}
          onClick={() => showRow(earlier ? start - 1 : end)}
        >
          {earlier ? "Show previous messages" : "Show next messages"}
        </button>
      </div>
    );
  }

  return (
    <div
      ref={scroller}
      role="region"
      aria-label="Chat history"
      tabIndex={0}
      onPointerDownCapture={cancelResume}
      onKeyDownCapture={cancelResume}
      onWheel={markInput}
      onTouchMove={markInput}
      onKeyDown={(event) => {
        if (["ArrowUp", "Home", "PageUp"].includes(event.key) || (event.shiftKey && event.key === " ")) {
          markInput();
        }
        // Measuring newly mounted rows interrupts native smooth Home/End scrolling.
        if (event.target === event.currentTarget && (event.key === "Home" || event.key === "End")) {
          event.preventDefault();
          event.currentTarget.scrollTop = event.key === "Home" ? 0 : event.currentTarget.scrollHeight;
        }
      }}
      onScroll={(event) => {
        if (userInteractedRef.current && event.currentTarget.scrollTop < SCROLL_LOAD_TRIGGER_PX) {
          loadEarlier();
        }
      }}
      onMouseMove={clearActiveMessageFromBlankSpace}
      onMouseLeave={clearActiveMessage}
      className={`flex flex-1 min-h-0 flex-col overflow-y-auto [overflow-anchor:none] px-3 py-3 sm:px-4 ${isSelectionMode ? "scroll-pt-16" : ""}`}
    >
      {hasMoreOlder && (
        <div className="relative flex shrink-0 items-center justify-center py-1.5">
          <button
            type="button"
            disabled={isLoadingOlder}
            onClick={() => {
              scroller.current?.focus({ preventScroll: true });
              loadEarlier();
            }}
            className="rounded-full border border-border bg-background px-3 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:invisible"
          >
            Load earlier
          </button>
          {isLoadingOlder && <Spinner className="absolute" />}
        </div>
      )}
      {isSelectionMode && (
        <div className="sticky top-0 z-10 mb-2 flex items-center justify-between gap-2 border-b border-border bg-background/95 px-1 py-2 backdrop-blur">
          <span className="text-xs font-medium text-foreground">
            {selectedIds.size} selected
          </span>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={clearSelection}
            >
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              onClick={hideSelectedForMe}
              disabled={!onHideMessagesForMe}
            >
              Thu hồi với bạn
            </Button>
          </div>
        </div>
      )}
      {start > 0 && pageButton(true)}
      {messages.length === 0 ? (
        <div className="flex flex-1 items-center justify-center py-12 text-center text-sm text-muted-foreground">
          No messages yet. Say hello to your trip mates.
        </div>
      ) : (
        <div ref={list} role="list" aria-label="Messages" className="shrink-0">
          {rows.map((idx, position) => {
            const message = messages[idx];
            const cid = message.client_message_id;
            const isPending = cid !== null && pendingClientIds.has(cid);
            const isFailed = cid !== null && failedClientIds.has(cid);
            const isOwn = message.sender.id === currentUserId;
            const isCaptainSender =
              message.sender.id !== null && message.sender.id === captainUserId;
            const prev = idx > 0 ? messages[idx - 1] : null;
            const next =
              idx < messages.length - 1 ? messages[idx + 1] : null;
            const day = dayOf(message);
            const startsDay = !prev || dayOf(prev) !== day;
            const continuesPrev = prev !== null && !startsDay && sameGroup(prev, message);
            const continuesNext = next !== null && sameGroup(message, next) && dayOf(next) === day;
            return (
              <Fragment key={message.id}>
                {gap(position === 0 ? 0 : rows[position - 1] + 1, idx)}
                <div
                  role="listitem"
                  aria-posinset={idx + 1}
                  aria-setsize={messages.length}
                  tabIndex={-1}
                  data-chat-row={message.id}
                  className="flow-root"
                  onFocusCapture={(event) => focusRow(message.id, event.target)}
                  onClickCapture={message.action_drafts.length ? () => pinDraft(message.id) : undefined}
                  onChangeCapture={message.action_drafts.length ? () => pinDraft(message.id) : undefined}
                >
                  {startsDay && day && (
                    <div className="mt-3 flex items-center gap-3 text-[0.8125rem] font-medium text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">
                      <time dateTime={message.created_at}>{day}</time>
                    </div>
                  )}
                  <MemoBubble
                    timeZone={timeZone}
                    tripId={tripId ?? message.trip_id}
                    message={message}
                    isOwn={isOwn}
                    isPending={isPending}
                    isFailed={isFailed}
                    isCaptainSender={isCaptainSender}
                    showSenderName={!continuesPrev && !isOwn}
                    showAvatar={!continuesNext && !isOwn}
                    showMeta={!continuesNext}
                    isGroupContinuation={continuesPrev}
                    currentUserId={currentUserId}
                    isSelected={selectedIds.has(message.id)}
                    isSelectionMode={isSelectionMode}
                    isHovered={activeMessageId === message.id}
                    isReactionPickerOpen={openReactionPickerMessageId === message.id}
                    onRetry={isFailed && cid ? () => onRetry(cid) : undefined}
                    onHoverStart={activateMessage}
                    onHoverEnd={deactivateMessage}
                    onToggleReaction={onToggleReaction}
                    onReactionPickerOpenChange={setReactionPickerOpen}
                    onDeleteMessage={onDeleteMessage}
                    onToggleSelected={onHideMessagesForMe ? toggleSelected : undefined}
                  />
                </div>
              </Fragment>
            );
          })}
          {gap(rows[rows.length - 1] + 1, messages.length)}
        </div>
      )}
      {end < messages.length && pageButton(false)}
      {isAITyping && <AITypingIndicator />}
    </div>
  );
}
