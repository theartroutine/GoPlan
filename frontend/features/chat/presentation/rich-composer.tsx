"use client";

import { ArrowUp, Loader2 } from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
} from "react";

import {
  GOPLAN_AI_MENTION,
  parseGoPlanAIMention,
} from "@/features/chat/domain/ai-mention";
import { AIMentionToken } from "@/features/chat/presentation/ai-mention-token";
import { MentionCommandMenu } from "@/features/chat/presentation/mention-command-menu";
import { useChatDraft } from "@/features/chat/presentation/trip-chat-continuity";
import { Textarea } from "@/shared/ui/textarea";

const MAX_CONTENT_LENGTH = 2000;
const AI_MESSAGE_PREFIX = `${GOPLAN_AI_MENTION} `;
const MAX_AI_PROMPT_LENGTH = MAX_CONTENT_LENGTH - AI_MESSAGE_PREFIX.length;
const EMPTY_AI_PROMPT_MESSAGE = "What would you like to ask GoPlanAI?";

type ComposerSendResult = void | "ok" | "duplicate" | "failed" | "blocked" | { unconfirmed: string };

type Props = {
  disabled: boolean;
  isSending: boolean;
  placeholder?: string;
  isConfirmed?: (id: string) => boolean;
  onSend: (content: string, retryId?: string) => ComposerSendResult | Promise<ComposerSendResult>;
};

function normalizePlainText(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

function removeTrailingCommandTrigger(value: string): string {
  return value.replace(/@\s*$/, "").trim();
}

function limitDraftForMode(value: string, hasAIMention: boolean): string {
  return value.slice(
    0,
    hasAIMention ? MAX_AI_PROMPT_LENGTH : MAX_CONTENT_LENGTH,
  );
}

export function RichComposer({ disabled, isSending, placeholder, isConfirmed, onSend }: Props) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const shouldRestoreFocusRef = useRef(false);
  const composing = useRef(false);
  const {
    hasMention, setHasMention, draft, setDraft, localSending, setLocalSending, retryId, setRetryId,
  } = useChatDraft();
  const [menuOpen, setMenuOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const normalizedDraft = normalizePlainText(draft);
  const sending = isSending || localSending;
  const canSubmit =
    !disabled && !sending && (hasMention || normalizedDraft.length > 0);

  const restoreEditorFocus = useCallback((): void => {
    const focusEditor = () => {
      const textarea = textareaRef.current;
      if (!textarea || disabled || textarea.disabled) return;
      textarea.focus({ preventScroll: true });
    };

    window.requestAnimationFrame(() => {
      focusEditor();
      window.setTimeout(focusEditor, 0);
    });
  }, [disabled]);

  useEffect(() => {
    if (sending || !shouldRestoreFocusRef.current) return;

    shouldRestoreFocusRef.current = false;
    if (!disabled) {
      restoreEditorFocus();
    }
  }, [disabled, restoreEditorFocus, sending]);

  // A fresh history read or socket event may confirm a lost HTTP response.
  useEffect(() => {
    if (!retryId || sending || !isConfirmed?.(retryId)) return;
    setRetryId(null);
    setHasMention(false);
    setDraft("");
  }, [retryId, sending, isConfirmed, setRetryId, setHasMention, setDraft]);

  function applyInput(rawValue: string): void {
    const parsed = parseGoPlanAIMention(rawValue);
    setError(null);

    if (parsed.hasMention) {
      setHasMention(true);
      setDraft(limitDraftForMode(parsed.prompt, true));
      setMenuOpen(false);
      return;
    }

    setDraft(limitDraftForMode(rawValue, false));
    if (!hasMention) {
      setMenuOpen(/(^|\s)@$/.test(rawValue));
    }
  }

  function selectGoPlanAI(): void {
    setRetryId(null);
    setHasMention(true);
    setDraft(limitDraftForMode(removeTrailingCommandTrigger(draft), true));
    setMenuOpen(false);
    setError(null);
  }

  async function submit(): Promise<void> {
    if (!canSubmit || composing.current) return;
    if (hasMention && normalizedDraft.length === 0) {
      setError(EMPTY_AI_PROMPT_MESSAGE);
      return;
    }

    const submittedHasMention = hasMention;
    const submittedDraft = draft;
    const content = hasMention
      ? `${GOPLAN_AI_MENTION} ${limitDraftForMode(normalizedDraft, true)}`.trim()
      : normalizedDraft;

    setLocalSending(true);
    shouldRestoreFocusRef.current = true;
    setMenuOpen(false);
    setError(null);
    try {
      const result = retryId ? await onSend(content, retryId) : await onSend(content);
      if (typeof result === "object") {
        setRetryId(result.unconfirmed);
        return;
      }
      if (result === "blocked") {
        setHasMention(submittedHasMention);
        setDraft(submittedDraft);
        return;
      }
      setRetryId(null);
      setHasMention(false);
      setDraft("");
    } finally {
      setLocalSending(false);
    }
  }

  function handleChange(event: ChangeEvent<HTMLTextAreaElement>): void {
    // An edit is a new message. A late confirmation must not erase it.
    setRetryId(null);
    if (composing.current) {
      setDraft(event.target.value);
      return;
    }
    applyInput(event.target.value);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    // Some keyboards end composition immediately before dispatching Enter.
    if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (hasMention && draft.length === 0 && event.key === "Backspace") {
      event.preventDefault();
      setRetryId(null);
      setHasMention(false);
      setError(null);
      return;
    }

    if (menuOpen && event.key === "Enter") {
      event.preventDefault();
      selectGoPlanAI();
      return;
    }

    if (menuOpen && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      return;
    }

    if (menuOpen && event.key === "Escape") {
      event.preventDefault();
      setMenuOpen(false);
      return;
    }

    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void submit();
    }
  }

  return (
    <div className="relative border-t border-border bg-background px-3 py-2">
      <MentionCommandMenu
        open={menuOpen}
        activeIndex={0}
        onSelect={selectGoPlanAI}
      />
      <div className="flex items-end gap-2">
        <div className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-xl border border-foreground/40 bg-card px-3 py-2 focus-within:border-foreground focus-within:ring-1 focus-within:ring-foreground">
          {hasMention && <AIMentionToken />}
          <Textarea
            ref={textareaRef}
            value={draft}
            rows={1}
            maxLength={hasMention ? MAX_AI_PROMPT_LENGTH : MAX_CONTENT_LENGTH}
            placeholder={
              placeholder ?? (hasMention ? "Ask GoPlanAI" : "Write a message")
            }
            disabled={disabled || sending}
            onCompositionStart={() => { composing.current = true; setRetryId(null); }}
            onCompositionEnd={(event) => {
              composing.current = false;
              applyInput(event.currentTarget.value);
            }}
            onChange={handleChange}
            onKeyDown={handleKeyDown}
            className="max-h-[min(10rem,35dvh)] installed:max-h-[min(10rem,var(--usable-height)*0.35,var(--usable-height)_-_12rem)] min-h-6 min-w-0 flex-1 resize-none overflow-y-auto border-0 bg-transparent p-0 leading-6 shadow-none dark:bg-transparent focus-visible:outline-none! focus-visible:ring-0"
            aria-label="Message"
          />
        </div>
        <button
          type="button"
          disabled={!canSubmit}
          onClick={() => void submit()}
          className="inline-flex size-11 shrink-0 items-center justify-center rounded-full bg-foreground transition-colors hover:bg-foreground/85 disabled:pointer-events-none disabled:opacity-30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground/40"
          aria-label="Send message"
          aria-busy={sending}
        >
          {sending ? (
            <Loader2 className="size-4 animate-spin text-background" aria-hidden="true" />
          ) : (
            <ArrowUp className="size-4 stroke-[2.5] text-background" aria-hidden="true" />
          )}
        </button>
      </div>
      {retryId && !sending && (
        <p className="mt-1 text-[0.8125rem] text-muted-foreground" role="alert">
          Could not confirm delivery. Check the conversation before sending again.
        </p>
      )}
      {error && (
        <p className="mt-1 text-xs text-destructive" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
