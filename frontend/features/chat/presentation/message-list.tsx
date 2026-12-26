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
  type PointerEvent as ReactPointerEvent,
} from "react";

import type { HideMessagesOutcome } from "@/features/chat/application/chat-message-mutations";
import type {
  ChatMessage,
  DeleteChatMessageMode,
} from "@/features/chat/domain/types";
import { AITypingIndicator } from "@/features/chat/presentation/ai-typing-indicator";
import { MessageBubble } from "@/features/chat/presentation/message-bubble";
import { useMessageWindow } from "@/features/chat/presentation/message-window";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/shared/ui/alert-dialog";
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
  onDeleteMessage?: (messageId: string, mode: DeleteChatMessageMode) => Promise<unknown> | void;
  onHideMessagesForMe?: (messageIds: string[]) => Promise<HideMessagesOutcome>;
  isAITyping?: boolean;
};

function formatBulkHideError(
  outcome: Exclude<HideMessagesOutcome, { status: "ok" }>,
): string {
  if (outcome.status === "partial") {
    const hiddenCount = outcome.hiddenIds.length;
    const failedCount = outcome.failedIds.length;
    const hiddenLabel =
      hiddenCount === 1 ? "1 message was" : `${hiddenCount} messages were`;
    const failedLabel =
      failedCount === 1 ? "1 could not" : `${failedCount} could not`;
    return `${hiddenLabel} hidden for you, but ${failedLabel} be hidden. Your remaining selection is kept so you can retry.`;
  }
  if (outcome.status === "blocked") {
    return "Could not hide the selected messages right now. Your selection is kept.";
  }
  if (outcome.errorCode === "TRIP_TERMINAL") {
    return "This trip is closed. Messages can no longer be hidden.";
  }
  if (
    outcome.errorCode === "THROTTLED" ||
    outcome.errorCode === "CHAT_ACTION_THROTTLED"
  ) {
    return "Too many requests. Your selection is kept so you can try again shortly.";
  }
  return "Could not hide the selected messages. Your selection is kept so you can try again.";
}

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
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [bulkHideDialogOpen, setBulkHideDialogOpen] = useState(false);
  const [isHidingSelected, setIsHidingSelected] = useState(false);
  const [bulkHideError, setBulkHideError] = useState<string | null>(null);
  const [activeMessageId, setActiveMessageId] = useState<string | null>(null);
  const [openReactionPickerMessageId, setOpenReactionPickerMessageId] =
    useState<string | null>(null);
  // Only auto-load older when the user has actually interacted with the
  // scroller. Keeps the initial render (which can have scrollTop ≈ 0 if there
  // are few messages) from triggering a load immediately on mount.
  const userInteractedRef = useRef(false);
  const activatedByTouchRef = useRef(false);
  const bulkHideSubmittingRef = useRef(false);
  const bulkHideTriggerRef = useRef<HTMLButtonElement | null>(null);
  const hadBulkDialogOpenRef = useRef(false);
  const messagesRef = useRef(messages);
  const focusAfterSingleHideRef = useRef<{
    removedId: string;
    fallbackId: string | null;
  } | null>(null);
  const canBulkHide = onHideMessagesForMe !== undefined;
  const [prevCanBulkHide, setPrevCanBulkHide] = useState(canBulkHide);
  if (prevCanBulkHide !== canBulkHide) {
    setPrevCanBulkHide(canBulkHide);
    if (!canBulkHide) {
      setBulkHideDialogOpen(false);
      setBulkHideError(null);
    }
  }
  const selectableMessageIds = useMemo(() => {
    const ids = new Set<string>();
    for (const message of messages) {
      const cid = message.client_message_id;
      const isPending = cid !== null && pendingClientIds.has(cid);
      const isFailed = cid !== null && failedClientIds.has(cid);
      if (!isPending && !isFailed) {
        ids.add(message.id);
      }
    }
    return ids;
  }, [messages, pendingClientIds, failedClientIds]);
  // Keep the bubble callback stable while exposing only committed eligibility to clicks.
  const selectableMessageIdsRef = useRef(selectableMessageIds);
  useLayoutEffect(() => {
    selectableMessageIdsRef.current = selectableMessageIds;
  }, [selectableMessageIds]);

  const activeSelectedIds = useMemo(() => {
    const next = new Set<string>();
    for (const id of selectedIds) {
      if (selectableMessageIds.has(id)) {
        next.add(id);
      }
    }
    return next;
  }, [selectedIds, selectableMessageIds]);
  const selectedCount = activeSelectedIds.size;
  const [prevSelectedCount, setPrevSelectedCount] = useState(selectedCount);
  if (prevSelectedCount !== selectedCount) {
    setPrevSelectedCount(selectedCount);
    if (selectedCount === 0 && bulkHideDialogOpen) {
      setBulkHideDialogOpen(false);
      setBulkHideError(null);
    }
  }
  const isSelectionMode = canBulkHide && selectedCount > 0;
  const isBulkHideDialogOpen =
    canBulkHide && bulkHideDialogOpen && selectedCount > 0;

  const activateMessage = useCallback((messageId: string) => {
    activatedByTouchRef.current = false;
    setActiveMessageId(messageId);
    setOpenReactionPickerMessageId((current) =>
      current === null || current === messageId ? current : null,
    );
  }, []);

  const activateMessageFromTouch = useCallback((messageId: string) => {
    activatedByTouchRef.current = true;
    setActiveMessageId(messageId);
    setOpenReactionPickerMessageId((current) =>
      current === null || current === messageId ? current : null,
    );
  }, []);

  const deactivateMessage = useCallback((messageId: string) => {
    if (activatedByTouchRef.current) return;
    setActiveMessageId((current) => (current === messageId ? null : current));
    setOpenReactionPickerMessageId((current) =>
      current === messageId ? null : current,
    );
  }, []);

  const clearActiveMessage = useCallback(() => {
    activatedByTouchRef.current = false;
    setActiveMessageId(null);
    setOpenReactionPickerMessageId(null);
  }, []);

  const clearActiveMessageFromBlankSpace = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      if (activatedByTouchRef.current) return;
      const target = event.target;
      if (!(target instanceof Element)) {
        clearActiveMessage();
        return;
      }

      if (
        target.closest("[data-chat-message-hover-surface]") !== null ||
        target.closest("[data-chat-message-action-trigger]") !== null
      ) {
        return;
      }

      if (target.closest('[data-chat-message-active="true"]') !== null) {
        return;
      }

      clearActiveMessage();
    },
    [clearActiveMessage],
  );

  const dismissTouchActionsOnBlankPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!activatedByTouchRef.current) return;
      const target = event.target;
      if (!(target instanceof Element) || !event.currentTarget.contains(target)) {
        return;
      }
      if (
        target.closest('[data-chat-message-active="true"]') !== null ||
        target.closest("[data-chat-message-action-trigger]") !== null
      ) {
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

  const restoreListFocus = useCallback(() => {
    const scrollerEl = scroller.current;
    if (!scrollerEl) return;
    if (
      document.activeElement instanceof HTMLElement &&
      document.activeElement !== scrollerEl &&
      scrollerEl.contains(document.activeElement)
    ) {
      return;
    }
    scrollerEl.focus({ preventScroll: true });
  }, [scroller]);

  useLayoutEffect(() => {
    const wasOpen = hadBulkDialogOpenRef.current;
    hadBulkDialogOpenRef.current = isBulkHideDialogOpen;
    if (
      wasOpen &&
      !isBulkHideDialogOpen &&
      (document.activeElement === null ||
        document.activeElement === document.body)
    ) {
      scroller.current?.focus({ preventScroll: true });
    }
  }, [isBulkHideDialogOpen, scroller]);

  useLayoutEffect(() => {
    messagesRef.current = messages;
    const pendingFocus = focusAfterSingleHideRef.current;
    if (!pendingFocus) return;
    if (messages.some((item) => item.id === pendingFocus.removedId)) return;
    focusAfterSingleHideRef.current = null;
    if (pendingFocus.fallbackId && scroller.current) {
      const regions = scroller.current.querySelectorAll<HTMLElement>(
        "[data-chat-message-hover-region]",
      );
      for (const region of regions) {
        if (
          region.getAttribute("data-chat-message-hover-region") ===
          pendingFocus.fallbackId
        ) {
          region.focus();
          return;
        }
      }
    }
    scroller.current?.focus({ preventScroll: true });
  }, [messages, scroller]);

  const handleDeleteMessage = useCallback(
    async (messageId: string, mode: DeleteChatMessageMode) => {
      if (!onDeleteMessage) return;
      if (mode === "for_me") {
        const currentMessages = messagesRef.current;
        const index = currentMessages.findIndex((item) => item.id === messageId);
        const neighbor =
          index >= 0
            ? (currentMessages[index + 1] ?? currentMessages[index - 1] ?? null)
            : null;
        focusAfterSingleHideRef.current = {
          removedId: messageId,
          fallbackId: neighbor?.id ?? null,
        };
      } else {
        focusAfterSingleHideRef.current = null;
      }
      try {
        await onDeleteMessage(messageId, mode);
      } finally {
        if (mode === "for_me") {
          setTimeout(() => {
            if (focusAfterSingleHideRef.current?.removedId === messageId) {
              focusAfterSingleHideRef.current = null;
            }
          }, 0);
        }
      }
    },
    [onDeleteMessage],
  );

  // Selection mode replaces the focused action with a checkbox, and vice versa.
  const selectionRow = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!selectionRow.current) return;
    if (!selectionRow.current.isConnected) {
      if (!isSelectionMode) {
        selectionRow.current = null;
        scroller.current?.focus({ preventScroll: true });
      }
      return;
    }
    const target = isSelectionMode ? "[data-message-select]" : "[data-chat-message-hover-region]";
    selectionRow.current.querySelector<HTMLElement>(target)?.focus();
    if (!isSelectionMode) selectionRow.current = null;
  }, [isSelectionMode, scroller]);

  const toggleSelected = useCallback((messageId: string) => {
    if (bulkHideSubmittingRef.current) return;
    if (document.activeElement?.matches(":focus-visible")) {
      selectionRow.current = document.activeElement.closest("[data-message-id]");
    }
    activatedByTouchRef.current = false;
    setActiveMessageId(null);
    setOpenReactionPickerMessageId(null);
    setBulkHideError(null);
    const selectableIds = selectableMessageIdsRef.current;
    setSelectedIds((prev) => {
      const next = new Set<string>();
      for (const id of prev) {
        if (selectableIds.has(id)) {
          next.add(id);
        }
      }
      if (next.has(messageId)) {
        next.delete(messageId);
      } else if (selectableIds.has(messageId)) {
        next.add(messageId);
      }
      return next;
    });
  }, []);

  const clearSelection = () => {
    if (bulkHideSubmittingRef.current) return;
    setBulkHideDialogOpen(false);
    setBulkHideError(null);
    setSelectedIds(new Set());
  };

  const openBulkHideDialog = () => {
    if (bulkHideSubmittingRef.current || selectedCount === 0 || !onHideMessagesForMe) {
      return;
    }
    setBulkHideError(null);
    setBulkHideDialogOpen(true);
  };

  const handleBulkHideDialogOpenChange = (open: boolean) => {
    if (!open && bulkHideSubmittingRef.current) return;
    setBulkHideDialogOpen(open);
    if (!open) {
      setBulkHideError(null);
    }
  };

  const confirmHideSelectedForMe = async () => {
    if (bulkHideSubmittingRef.current || !onHideMessagesForMe) return;
    const ids = Array.from(activeSelectedIds);
    if (ids.length === 0) return;

    bulkHideSubmittingRef.current = true;
    setIsHidingSelected(true);
    setBulkHideError(null);
    try {
      const outcome = await onHideMessagesForMe(ids);
      const hiddenSet = new Set(outcome.hiddenIds);
      const remainingIds = ids.filter((id) => !hiddenSet.has(id));

      setSelectedIds((prev) => {
        const next = new Set<string>();
        for (const id of prev) {
          if (!hiddenSet.has(id) && selectableMessageIds.has(id)) {
            next.add(id);
          }
        }
        return next;
      });

      if (outcome.status === "ok" || remainingIds.length === 0) {
        setBulkHideDialogOpen(false);
        setBulkHideError(null);
      } else {
        setBulkHideError(formatBulkHideError(outcome));
      }
    } catch {
      setBulkHideError(
        "Could not hide the selected messages. Your selection is kept so you can try again.",
      );
    } finally {
      bulkHideSubmittingRef.current = false;
      setIsHidingSelected(false);
    }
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
      onPointerDownCapture={(event) => {
        cancelResume();
        dismissTouchActionsOnBlankPointerDown(event);
      }}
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
      onMouseLeave={() => {
        if (!activatedByTouchRef.current) clearActiveMessage();
      }}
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
        <div
          role="region"
          aria-label="Selected message actions"
          className="sticky top-0 z-10 mb-2 flex items-center justify-between gap-2 border-b border-border bg-background/95 px-1 py-2 backdrop-blur"
        >
          <span className="text-xs font-medium text-foreground">
            {selectedCount} selected
          </span>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="any-pointer-coarse:min-h-11"
              onClick={clearSelection}
              disabled={isHidingSelected}
            >
              Cancel
            </Button>
            <Button
              ref={bulkHideTriggerRef}
              type="button"
              size="sm"
              variant="destructive"
              className="any-pointer-coarse:min-h-11"
              onClick={openBulkHideDialog}
              disabled={!canBulkHide || isHidingSelected}
            >
              Hide for me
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
                    isSelected={activeSelectedIds.has(message.id)}
                    isSelectionMode={isSelectionMode}
                    isSelectionDisabled={isHidingSelected}
                    isHovered={activeMessageId === message.id}
                    isReactionPickerOpen={openReactionPickerMessageId === message.id}
                    onRetry={isFailed && cid ? () => onRetry(cid) : undefined}
                    onHoverStart={activateMessage}
                    onTouchActionsOpen={activateMessageFromTouch}
                    onHoverEnd={deactivateMessage}
                    onToggleReaction={onToggleReaction}
                    onReactionPickerOpenChange={setReactionPickerOpen}
                    onDeleteMessage={onDeleteMessage ? handleDeleteMessage : undefined}
                    onToggleSelected={onHideMessagesForMe ? toggleSelected : undefined}
                    onRestoreListFocus={restoreListFocus}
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
      <AlertDialog
        open={isBulkHideDialogOpen}
        onOpenChange={handleBulkHideDialogOpenChange}
      >
        <AlertDialogContent
          className="wrap-anywhere sm:max-w-md"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (bulkHideTriggerRef.current?.isConnected) {
              bulkHideTriggerRef.current.focus();
              if (document.activeElement === bulkHideTriggerRef.current) return;
            }
            if (selectionRow.current?.isConnected) {
              const region = selectionRow.current.querySelector<HTMLElement>(
                "[data-chat-message-hover-region]",
              );
              selectionRow.current = null;
              if (region) {
                region.focus();
                if (document.activeElement === region) return;
              }
            } else {
              selectionRow.current = null;
            }
            scroller.current?.focus({ preventScroll: true });
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>
              {selectedCount === 1
                ? "Hide 1 message for me?"
                : `Hide ${selectedCount} messages for me?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {selectedCount === 1
                ? "This removes 1 selected message from your chat history only. Other trip members will still see it."
                : `This removes ${selectedCount} selected messages from your chat history only. Other trip members will still see them.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {bulkHideError && (
            <p role="alert" className="text-sm text-destructive">
              {bulkHideError}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel className="min-h-11" disabled={isHidingSelected}>
              Cancel
            </AlertDialogCancel>
            <Button
              type="button"
              variant="destructive"
              className="min-h-11"
              disabled={isHidingSelected || selectedCount === 0 || !canBulkHide}
              onClick={() => {
                void confirmHideSelectedForMe();
              }}
            >
              {isHidingSelected
                ? "Hiding…"
                : selectedCount === 1
                  ? "Hide 1 message"
                  : `Hide ${selectedCount} messages`}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
