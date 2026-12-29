"use client";

import { CheckCircle2, Circle, CircleDashed, Ellipsis, Trash2 } from "lucide-react";
import { type FocusEvent, useCallback, useEffect, useRef, useState } from "react";

import type {
  ChatMessage,
  DeleteChatMessageMode,
} from "@/features/chat/domain/types";
import { AIMentionToken } from "@/features/chat/presentation/ai-mention-token";
import { isOpen } from "@/features/chat/presentation/ai-action-card/review";
import { AIActionCard } from "@/features/chat/presentation/ai-action-card";
import { AiMessageContent } from "@/features/chat/presentation/ai-message-content";
import { UserAvatar } from "@/shared/ui/user-avatar";
import { EmojiPicker } from "@/features/chat/presentation/emoji-picker-popover";
import { ReactionBar } from "@/features/chat/presentation/reaction-bar";
import { Button } from "@/shared/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";

type Props = {
  tripId?: string;
  timeZone?: string;
  message: ChatMessage;
  isOwn: boolean;
  isPending: boolean;
  isFailed: boolean;
  isCaptainSender: boolean;
  /** Show sender name above bubble (first message in a group from this sender). */
  showSenderName: boolean;
  /** Show avatar slot (last message in a group from a non-own sender). */
  showAvatar: boolean;
  /** Show timestamp meta line (last in group OR pending/failed states). */
  showMeta: boolean;
  /** Tighten top spacing when this bubble continues a group. */
  isGroupContinuation: boolean;
  currentUserId: string | null;
  isSelected?: boolean;
  isSelectionMode?: boolean;
  isSelectionDisabled?: boolean;
  isHovered: boolean;
  isReactionPickerOpen: boolean;
  onRetry?: () => void;
  onHoverStart: (messageId: string) => void;
  onTouchActionsOpen?: (messageId: string) => void;
  onHoverEnd: (messageId: string) => void;
  onToggleReaction?: (messageId: string, emoji: string) => void;
  onReactionPickerOpenChange: (messageId: string, open: boolean) => void;
  onDeleteMessage?: (messageId: string, mode: DeleteChatMessageMode) => Promise<unknown> | void;
  onToggleSelected?: (messageId: string) => void;
  onRestoreListFocus?: () => void;
};

const timeOptions: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit" };
let lastTripClock: { timeZone: string; formatter: Intl.DateTimeFormat } | undefined;

function formatTime(iso: string, timeZone?: string): string {
  try {
    const date = new Date(iso);
    // The device zone can change, and toLocaleTimeString preserves the invalid date label.
    if (timeZone === undefined || Number.isNaN(date.getTime())) {
      return date.toLocaleTimeString("en-GB", { ...timeOptions, timeZone });
    }

    if (lastTripClock?.timeZone !== timeZone) {
      lastTripClock = {
        timeZone,
        formatter: new Intl.DateTimeFormat("en-GB", { ...timeOptions, timeZone }),
      };
    }
    return lastTripClock.formatter.format(date);
  } catch {
    return "";
  }
}

function senderLabel(message: ChatMessage): string {
  if (message.sender_kind === "AI") return "GoPlanAI";
  if (message.sender.display_name) return message.sender.display_name;
  return "Deleted user";
}

function AIReply({ message, tripId }: { message: ChatMessage; tripId: string }) {
  const [resolved, setResolved] = useState<Set<string>>(() => new Set());
  const drafts = message.action_drafts;
  const finished = drafts.length > 0 && drafts.every(draft => !isOpen(draft) || resolved.has(draft.id));
  const reply = <AiMessageContent content={message.content} />;
  return (
    <>
      {finished ? (
        <details>
          <summary className="cursor-pointer py-2 text-sm font-medium">Original reply</summary>
          {reply}
        </details>
      ) : reply}
      {drafts.length > 0 && (
        <div className="mt-2 space-y-2">
          {drafts.map(draft => (
            <AIActionCard
              key={draft.id}
              tripId={tripId}
              draft={draft}
              onDraftChanged={next => {
                if (!isOpen(next)) setResolved(ids => new Set(ids).add(next.id));
              }}
            />
          ))}
        </div>
      )}
    </>
  );
}

function renderMessageContent(message: ChatMessage, isOwn: boolean, tripId: string) {
  if (message.sender_kind === "AI") {
    return <AIReply message={message} tripId={tripId} />;
  }
  if (message.content.startsWith("@GoPlanAI ")) {
    return (
      <p className="whitespace-pre-wrap">
        <AIMentionToken tone={isOwn ? "inverse" : "default"} />{" "}
        {message.content.slice("@GoPlanAI ".length)}
      </p>
    );
  }
  return <p className="whitespace-pre-wrap">{message.content}</p>;
}

const LONG_PRESS_MS = 400;
const MAX_TIMEOUT_MS = 2_147_483_647;

function parseDeleteForEveryoneUntil(message: ChatMessage): number | null {
  if (!message.delete_for_everyone_until) return null;
  const parsed = Date.parse(message.delete_for_everyone_until);
  return Number.isFinite(parsed) ? parsed : null;
}

function canDeleteForEveryone(
  message: ChatMessage,
  isOwn: boolean,
  nowMs: number,
): boolean {
  if (
    !isOwn ||
    message.sender_kind !== "USER" ||
    message.is_deleted_for_everyone ||
    !message.can_delete_for_everyone
  ) {
    return false;
  }
  const deadlineMs = parseDeleteForEveryoneUntil(message);
  return deadlineMs === null || nowMs <= deadlineMs;
}

export function MessageBubble({
  tripId,
  timeZone,
  message,
  isOwn,
  isPending,
  isFailed,
  isCaptainSender,
  showSenderName,
  showAvatar,
  showMeta,
  isGroupContinuation,
  currentUserId,
  isSelected = false,
  isSelectionMode = false,
  isSelectionDisabled = false,
  isHovered,
  isReactionPickerOpen,
  onRetry,
  onHoverStart,
  onTouchActionsOpen,
  onHoverEnd,
  onToggleReaction,
  onReactionPickerOpenChange,
  onDeleteMessage,
  onToggleSelected,
  onRestoreListFocus,
}: Props) {
  const effectiveTripId = tripId ?? message.trip_id;
  const [keyboardActive, setKeyboardActive] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deleteMode, setDeleteMode] = useState<DeleteChatMessageMode>("for_me");
  const [isSubmittingDelete, setIsSubmittingDelete] = useState(false);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const submittingDeleteRef = useRef(false);
  const hadDeleteDialogOpenRef = useRef(false);
  const groupRef = useRef<HTMLDivElement | null>(null);
  const trashBtnRef = useRef<HTMLButtonElement | null>(null);
  const longPressRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const time = formatTime(message.created_at, timeZone);
  const isDeletedForEveryone = message.is_deleted_for_everyone;
  const isAIActionMessage =
    message.sender_kind === "AI" && message.action_drafts.length > 0;
  const canReact =
    !isDeletedForEveryone && !isPending && !isFailed && onToggleReaction !== undefined;
  const canRemove = !isPending && !isFailed && onDeleteMessage !== undefined;
  const canSelect = !isPending && !isFailed && onToggleSelected !== undefined;
  const deleteDeadlineMs = parseDeleteForEveryoneUntil(message);
  const canRemoveForEveryone = canDeleteForEveryone(message, isOwn, nowMs);
  const [prevCanRemove, setPrevCanRemove] = useState(canRemove);
  if (prevCanRemove !== canRemove) {
    setPrevCanRemove(canRemove);
    if (!canRemove) {
      setDeleteDialogOpen(false);
    }
  }

  // Find the emoji the current user has already reacted with (if any).
  const currentUserEmoji: string | null =
    currentUserId !== null
      ? (message.reactions.find((r) =>
          r.reacted_by_ids.includes(currentUserId),
        )?.emoji ?? null)
      : null;

  const clearLongPress = useCallback(() => {
    if (longPressRef.current !== null) {
      clearTimeout(longPressRef.current);
      longPressRef.current = null;
    }
  }, []);

  useEffect(() => clearLongPress, [clearLongPress]);

  useEffect(() => {
    const wasOpen = hadDeleteDialogOpenRef.current;
    hadDeleteDialogOpenRef.current = canRemove && deleteDialogOpen;
    if (
      wasOpen &&
      !canRemove &&
      (document.activeElement === null ||
        document.activeElement === document.body)
    ) {
      onRestoreListFocus?.();
    }
  }, [canRemove, deleteDialogOpen, onRestoreListFocus]);

  const actionsVisible = isHovered || keyboardActive || deleteDialogOpen;

  useEffect(() => {
    if (
      !actionsVisible ||
      !isOwn ||
      message.sender_kind !== "USER" ||
      isDeletedForEveryone ||
      !message.can_delete_for_everyone ||
      deleteDeadlineMs === null
    ) {
      return;
    }
    if (nowMs > deleteDeadlineMs) return;
    const delay = Math.max(
      0,
      Math.min(deleteDeadlineMs - Date.now() + 1, MAX_TIMEOUT_MS),
    );
    const timer = setTimeout(() => {
      setNowMs(Date.now());
    }, delay);
    return () => clearTimeout(timer);
  }, [
    actionsVisible,
    deleteDeadlineMs,
    isDeletedForEveryone,
    isOwn,
    message.can_delete_for_everyone,
    message.sender_kind,
    nowMs,
  ]);

  const activateMessage = () => {
    if (deleteDeadlineMs !== null) setNowMs(Date.now());
    onHoverStart(message.id);
  };
  const openTouchActions = () => {
    if (deleteDeadlineMs !== null) setNowMs(Date.now());
    (onTouchActionsOpen ?? onHoverStart)(message.id);
  };

  // When mouse leaves the message row, hide trigger and close picker.
  // The picker panel is a DOM descendant of this container, so moving the mouse
  // from the bubble to the picker (positioned above) does NOT trigger onMouseLeave.
  const handleMouseLeave = () => {
    onHoverEnd(message.id);
  };

  // Long-press on mobile opens picker directly (no hover available on touch).
  const handleTouchStart = () => {
    if (!canReact) return;
    clearLongPress();
    longPressRef.current = setTimeout(() => {
      longPressRef.current = null;
      onReactionPickerOpenChange(message.id, true);
    }, LONG_PRESS_MS);
  };

  const handleTouchEnd = () => clearLongPress();

  const handleReactionSelect = (emoji: string) => {
    onReactionPickerOpenChange(message.id, false);
    onToggleReaction?.(message.id, emoji);
  };

  const handleReactionPickerOpenChange = (open: boolean) => {
    onReactionPickerOpenChange(message.id, open);
  };

  const isDeleteModeUnavailable =
    deleteMode === "for_everyone" && !canRemoveForEveryone;

  const openDeleteDialog = () => {
    if (deleteDeadlineMs !== null) setNowMs(Date.now());
    setDeleteMode("for_me");
    setDeleteDialogOpen(true);
  };

  const handleDeleteDialogOpenChange = (open: boolean) => {
    if (!open && submittingDeleteRef.current) return;
    setDeleteDialogOpen(open);
  };

  const handleConfirmDelete = async () => {
    if (submittingDeleteRef.current || !onDeleteMessage) return;
    const currentNow = Date.now();
    if (
      deleteMode === "for_everyone" &&
      !canDeleteForEveryone(message, isOwn, currentNow)
    ) {
      setNowMs(currentNow);
      return;
    }
    submittingDeleteRef.current = true;
    setIsSubmittingDelete(true);
    try {
      await onDeleteMessage(message.id, deleteMode);
    } catch {
      // Mutation errors are surfaced by the chat room; keep the dialog closable.
    } finally {
      submittingDeleteRef.current = false;
      setIsSubmittingDelete(false);
      setDeleteDialogOpen(false);
    }
  };

  const removeActionLabel = canRemoveForEveryone
    ? "Remove message"
    : "Hide message for me";

  const selectTriggerBtn = canSelect ? (
    <button
      type="button"
      onClick={() => {
        if (keyboardActive) {
          setKeyboardActive(false);
          onHoverEnd(message.id);
        }
        onToggleSelected?.(message.id);
      }}
      aria-label="Select message"
      title="Select message"
      className="flex size-7 any-pointer-coarse:size-10 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
    >
      <CircleDashed size={14} />
    </button>
  ) : null;

  const trashBtn = canRemove ? (
    <button
      ref={trashBtnRef}
      type="button"
      onClick={openDeleteDialog}
      aria-label={removeActionLabel}
      title={removeActionLabel}
      className="flex size-7 any-pointer-coarse:size-10 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-destructive"
    >
      <Trash2 size={15} />
    </button>
  ) : null;

  // Hover action controls (hidden in selection mode).
  // Own: [Select][Trash] so reading right-to-left from bubble → Emoji, Trash, Select.
  // Other: [Trash][Select] so reading left-to-right from bubble → Emoji, Trash, Select.
  const actionControlsEl =
    (canRemove || canSelect) && !isSelectionMode && actionsVisible ? (
      <div className="flex shrink-0 items-center gap-0.5">
        {isOwn ? (
          <>
            {selectTriggerBtn}
            {trashBtn}
          </>
        ) : (
          <>
            {trashBtn}
            {selectTriggerBtn}
          </>
        )}
      </div>
    ) : null;

  // Circular checkbox shown at edge of the row in selection mode.
  const edgeCheckboxEl = canSelect && isSelectionMode ? (
    <button
      type="button"
      onClick={() => onToggleSelected?.(message.id)}
      disabled={isSelectionDisabled}
      aria-label="Select message"
      data-message-select=""
      aria-pressed={isSelected}
      className={`flex size-7 any-pointer-coarse:size-10 shrink-0 items-center justify-center rounded-full transition-colors disabled:pointer-events-none disabled:opacity-50 ${
        isSelected ? "text-primary" : "text-muted-foreground hover:text-foreground"
      } ${isOwn ? "" : "self-center"}`}
    >
      {isSelected ? <CheckCircle2 size={18} /> : <Circle size={18} />}
    </button>
  ) : null;

  const bubbleSurfaceProps = {
    "data-chat-message-hover-surface": "true" as const,
    onMouseEnter: activateMessage,
    onTouchStart: handleTouchStart,
    onTouchEnd: handleTouchEnd,
    onTouchCancel: handleTouchEnd,
  };

  const bubbleEl = (
    isDeletedForEveryone ? (
      <div
        {...bubbleSurfaceProps}
        className="min-w-0 rounded-2xl border border-dashed border-foreground/60 px-3 py-1.5 text-xs italic text-muted-foreground"
      >
        This message was deleted
      </div>
    ) : (
      <div
        {...bubbleSurfaceProps}
        className={`min-w-0 max-w-full wrap-anywhere text-[0.9375rem] leading-relaxed ${isAIActionMessage ? "w-full" : "rounded-2xl px-3 py-2"} ${
          isOwn
            ? `bg-primary text-primary-foreground${isPending ? " opacity-70" : ""}`
            : isAIActionMessage ? "text-foreground" : "bg-muted text-foreground"
        }`}
      >
        {renderMessageContent(message, isOwn, effectiveTripId)}
      </div>
    )
  );

  const emojiPickerEl = canReact && (isHovered || (keyboardActive && !isSelectionMode) || isReactionPickerOpen) ? (
    <EmojiPicker
      showTrigger
      isOwn={isOwn}
      currentUserEmoji={currentUserEmoji}
      open={isReactionPickerOpen}
      onOpenChange={handleReactionPickerOpenChange}
      onSelect={handleReactionSelect}
    />
  ) : null;

  // On touch, expose the same actions without requiring a long press or hover.
  const touchTrigger = !isSelectionMode && (canRemove || canSelect || canReact) ? (
    <button
      type="button"
      aria-label="Message actions"
      data-chat-message-action-trigger="true"
      onClick={openTouchActions}
      className={`hidden size-9 shrink-0 items-center justify-center rounded-full text-muted-foreground any-pointer-coarse:flex ${
        isAIActionMessage ? "self-start" : isOwn ? "absolute right-full" : "absolute left-full"
      }`}
    >
      <Ellipsis size={16} />
    </button>
  ) : null;

  // Hover overlay floats outside the bubble's flex flow so the bubble keeps
  // its full max width when hover icons appear. Inner pr/pl padding bridges
  // the visual gap to the bubble so moving the cursor across it stays within
  // the wrapper (descendant rule of `mouseleave`), preserving hover continuity.
  const hoverOverlayEl =
    actionControlsEl !== null || emojiPickerEl !== null ? (
      <div
        className={keyboardActive ? "flex items-center gap-1.5 py-1" : `absolute top-0 bottom-0 flex items-center gap-1.5 max-sm:static any-pointer-coarse:static ${
          isOwn ? "right-full pr-1.5" : "left-full pl-1.5"
        }`}
      >
        {isOwn ? (
          <>
            {actionControlsEl}
            {emojiPickerEl}
          </>
        ) : (
          <>
            {emojiPickerEl}
            {actionControlsEl}
          </>
        )}
      </div>
    ) : touchTrigger;

  // onMouseLeave on the outer row acts as a safety-net: clears hover state when the
  // cursor exits the row entirely (e.g. fast mouse movement, programmatic scroll).
  const commonRowProps = {
    "data-testid": "chat-message" as const,
    "data-message-id": message.id,
    onMouseLeave: handleMouseLeave,
  };

  // The wrapper owns leave behavior so users can move from the bubble to the
  // revealed icons. Enter behavior lives on the visible bubble surface only;
  // hidden icon slots must not activate hover.
  const bubbleInteractionProps = {
    ref: groupRef,
    role: "group",
    "aria-label": `Message from ${senderLabel(message)} at ${time}`,
    tabIndex: !isSelectionMode && (canReact || canSelect || canRemove) ? 0 : undefined,
    onFocus: (event: FocusEvent<HTMLDivElement>) => {
      if (event.target.matches(":focus-visible")) {
        if (deleteDeadlineMs !== null) setNowMs(Date.now());
        setKeyboardActive(true);
      }
    },
    onBlur: (event: FocusEvent<HTMLDivElement>) => {
      if (!event.currentTarget.contains(event.relatedTarget) && !deleteDialogOpen) {
        setKeyboardActive(false);
        if (keyboardActive) onHoverEnd(message.id);
      }
    },
    "data-chat-message-hover-region": message.id,
    "data-chat-message-active":
      isHovered || isReactionPickerOpen ? "true" : undefined,
    onMouseLeave: handleMouseLeave,
  };

  const confirmDeleteLabel =
    deleteMode === "for_everyone"
      ? isSubmittingDelete
        ? "Deleting…"
        : "Delete for everyone"
      : isSubmittingDelete
        ? "Hiding…"
        : "Hide for me";

  const deleteDialogEl = canRemove ? (
    <Dialog open={deleteDialogOpen} onOpenChange={handleDeleteDialogOpenChange}>
      <DialogContent
        showCloseButton={!isSubmittingDelete}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (trashBtnRef.current?.isConnected) {
            trashBtnRef.current.focus();
            if (document.activeElement === trashBtnRef.current) return;
          }
          if (groupRef.current?.isConnected) {
            groupRef.current.focus();
            if (document.activeElement === groupRef.current) return;
          }
          onRestoreListFocus?.();
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {canRemoveForEveryone || isDeleteModeUnavailable
              ? "Remove message?"
              : "Hide message for me?"}
          </DialogTitle>
          <DialogDescription>
            {canRemoveForEveryone
              ? "Choose whether to hide this message only for you or delete it for everyone in this trip."
              : "This removes the message from your chat history only. Other trip members can still see it."}
          </DialogDescription>
        </DialogHeader>
        {isDeleteModeUnavailable && (
          <p role="alert" className="text-sm text-destructive">
            {isDeletedForEveryone
              ? "This message has already been deleted for everyone. Select Hide for me below or cancel."
              : "The window to delete this message for everyone has ended. Select Hide for me below or cancel."}
          </p>
        )}
        {(canRemoveForEveryone || isDeleteModeUnavailable) && (
          <fieldset className="grid gap-2" disabled={isSubmittingDelete}>
            <legend className="sr-only">Message removal scope</legend>
            <label className="flex cursor-pointer items-start gap-3 rounded-md border border-border p-3 text-sm">
              <input
                type="radio"
                name={`delete-mode-${message.id}`}
                value="for_me"
                checked={deleteMode === "for_me"}
                onChange={() => setDeleteMode("for_me")}
                className="mt-1"
              />
              <span>
                <span className="block font-medium">Hide for me</span>
                <span className="block text-xs text-muted-foreground">
                  Removes this message from your chat history only. Other trip members can still see it.
                </span>
              </span>
            </label>
            {canRemoveForEveryone && (
              <label className="flex cursor-pointer items-start gap-3 rounded-md border border-border p-3 text-sm">
                <input
                  type="radio"
                  name={`delete-mode-${message.id}`}
                  value="for_everyone"
                  checked={deleteMode === "for_everyone"}
                  onChange={() => setDeleteMode("for_everyone")}
                  className="mt-1"
                />
                <span>
                  <span className="block font-medium">Delete for everyone</span>
                  <span className="block text-xs text-muted-foreground">
                    Replaces this message for all trip members with a deleted notice.
                  </span>
                </span>
              </label>
            )}
          </fieldset>
        )}
        <DialogFooter>
          <DialogClose asChild>
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              disabled={isSubmittingDelete}
            >
              Cancel
            </Button>
          </DialogClose>
          <Button
            type="button"
            variant="destructive"
            className="min-h-11"
            disabled={isSubmittingDelete || isDeleteModeUnavailable}
            onClick={() => {
              void handleConfirmDelete();
            }}
          >
            {confirmDeleteLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  ) : null;

  if (isOwn) {
    return (
      <>
        <div
          {...commonRowProps}
          className={`flex w-full items-center justify-end gap-1 ${isGroupContinuation ? "mt-0.5" : "mt-3"}`}
        >
          <div className="flex min-w-0 max-w-[78%] flex-col items-end gap-0.5 sm:max-w-[60%]">
            <div
              {...bubbleInteractionProps}
              className={`relative flex max-w-full ${keyboardActive ? "flex-col items-end" : "items-center max-sm:flex-col max-sm:items-end any-pointer-coarse:flex-col any-pointer-coarse:items-end"}`}
            >
              {bubbleEl}
              {hoverOverlayEl}
            </div>
            <ReactionBar
              reactions={isDeletedForEveryone ? [] : message.reactions}
              currentUserId={currentUserId}
              onToggle={
                onToggleReaction
                  ? (emoji) => onToggleReaction(message.id, emoji)
                  : undefined
              }
            />
            {(showMeta || isPending || isFailed) && (
              <div className="flex items-center gap-2 px-1 text-xs tabular-nums text-muted-foreground">
                {isFailed ? (
                  <button
                    type="button"
                    onClick={onRetry}
                    className="min-h-11 text-sm font-medium text-destructive underline underline-offset-2"
                  >
                    Failed to send. Retry
                  </button>
                ) : isPending ? (
                  <span>Sending…</span>
                ) : (
                  <span>{time}</span>
                )}
              </div>
            )}
          </div>
          {edgeCheckboxEl}
        </div>
        {deleteDialogEl}
      </>
    );
  }

  // Other-sender layout: avatar gutter on the left, smiley trigger to the RIGHT of bubble.
  // Avatar lives on the same flex line as the bubble (items-end) so its bottom
  // aligns with the bubble bottom, not with the row bottom (which would include
  // the timestamp meta and reactions).
  return (
    <>
      <div
        {...commonRowProps}
        className={`flex w-full items-end gap-2 ${isGroupContinuation ? "mt-0.5" : "mt-3"}`}
      >
        {edgeCheckboxEl}
        <div className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
          {showSenderName && (
            <span
              className={`pl-10 wrap-anywhere text-[0.8125rem] font-semibold ${
                isCaptainSender
                  ? "text-destructive"
                  : "text-muted-foreground"
              }`}
            >
              {senderLabel(message)}
              {message.sender_kind === "AI" && !isDeletedForEveryone && message.ai_status !== "ERROR" && (
                <span className="ml-2 font-normal">{isAIActionMessage ? "Trip changes" : "Advice"}</span>
              )}
            </span>
          )}
          <div className="flex w-full items-end gap-2">
            <div className="w-8 shrink-0">
              {showAvatar && message.sender_kind === "AI" ? (
                <span aria-hidden className="flex size-8 items-center justify-center rounded-full bg-muted text-xs font-semibold text-foreground">AI</span>
              ) : showAvatar && (
                <UserAvatar
                  user={{
                    avatar_url: message.sender.avatar_url,
                    display_name: senderLabel(message),
                    identify_tag:
                      message.sender.identify_tag ?? message.sender.id ?? null,
                  }}
                  size="default"
                />
              )}
            </div>
            <div
              data-ai-action-layout={isAIActionMessage ? "wide" : undefined}
              className={
                isAIActionMessage
                  ? "flex min-w-0 max-w-[calc(100%-2.5rem)] flex-1 sm:max-w-[42rem]"
                  : "flex min-w-0 max-w-[78%] sm:max-w-[60%]"
              }
            >
              <div
                {...bubbleInteractionProps}
                className={`relative flex min-w-0 max-w-full ${keyboardActive ? "flex-col items-start" : "items-center max-sm:flex-col max-sm:items-start any-pointer-coarse:flex-col any-pointer-coarse:items-start"} ${isAIActionMessage ? "w-full" : ""}`}
              >
                {bubbleEl}
                {hoverOverlayEl}
              </div>
            </div>
          </div>
          <div className="flex flex-col items-start gap-0.5 pl-10">
            <ReactionBar
              reactions={isDeletedForEveryone ? [] : message.reactions}
              currentUserId={currentUserId}
              onToggle={
                onToggleReaction
                  ? (emoji) => onToggleReaction(message.id, emoji)
                  : undefined
              }
            />
            {showMeta && (
              <span className="px-1 text-xs tabular-nums text-muted-foreground">{time}</span>
            )}
          </div>
        </div>
      </div>
      {deleteDialogEl}
    </>
  );
}
