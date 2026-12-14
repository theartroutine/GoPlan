"use client";

import { useLayoutEffect, useRef, useState } from "react";

import type { AIActionDraft } from "@/features/chat/domain/ai-action-drafts";
import {
  cancelAIActionDraft,
  confirmAIActionDraft,
  getAIActionDraft,
  patchAIActionDraft,
} from "@/features/chat/infrastructure/ai-action-drafts-api";
import { useTripWriteAccessCheck } from "@/features/trips/presentation/trip-previews";
import { useInvalidateTripTab } from "@/features/trips/presentation/trip-tab-data";
import { useTripContext } from "@/features/trips/presentation/trip-context";
import { getApiErrorCode, getApiErrorData, getApiErrorStatus } from "@/shared/http/api-errors";
import { Button } from "@/shared/ui/button";

import { CardActions } from "./card-actions";
import { CardShell } from "./card-shell";
import type { CardProps } from "./display-types";
import { FieldEditor } from "./field-editor";
import { isOpen, newerDraft, reviewHint } from "./review";

type Operation = "confirm" | "cancel" | "patch" | "refresh";

const progress = {
  confirm: "Applying changes…",
  cancel: "Cancelling draft…",
  patch: "Saving details…",
  refresh: "Checking draft…",
};

function isDraft(value: unknown): value is AIActionDraft {
  return typeof value === "object" && value !== null &&
    "id" in value && "status" in value && "display" in value &&
    "action_type" in value && "updated_at" in value && "missing_fields" in value;
}

export function AIActionCard({ tripId, draft: remote, onDraftChanged }: CardProps) {
  const { data, refresh } = useTripContext();
  const invalidateTab = useInvalidateTripTab();
  const checkWriteAccess = useTripWriteAccessCheck();
  const [snapshot, setSnapshot] = useState(remote);
  const [previous, setPrevious] = useState(remote);
  const [pending, setPending] = useState<Operation | null>(null);
  const [blocked, setBlocked] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const locked = useRef(false);
  const region = useRef<HTMLDivElement>(null);
  const restoreFocus = useRef(false);

  // Adopt new chat revisions before exposing any actions. An older chat
  // echo must not undo a successful PATCH, cancellation or confirmation.
  if (remote !== previous) {
    setPrevious(remote);
    setSnapshot(newerDraft(snapshot, remote));
  }

  const [closed, setClosed] = useState(false);
  const readOnly = closed || data?.trip.status === "COMPLETED" || data?.trip.status === "CANCELLED";
  const lostCaptaincy = snapshot.required_confirmation === "CAPTAIN" && data?.my_membership?.role === "MEMBER";
  const splitUnavailable = snapshot.action_type === "expense.create" && snapshot.preview.split_unavailable === true;
  const draft = lostCaptaincy || splitUnavailable ? { ...snapshot, can_confirm: false } : snapshot;
  const open = isOpen(draft) && !readOnly;
  const conflict = editing !== null && (editing !== draft.updated_at || !draft.can_edit);
  const editable = draft.status === "NEEDS_INFO" && draft.can_edit && !splitUnavailable;
  const busy = pending !== null;

  useLayoutEffect(() => {
    if (!busy && restoreFocus.current) {
      restoreFocus.current = false;
      if (document.activeElement === document.body || region.current?.contains(document.activeElement)) {
        const target = region.current?.querySelector<HTMLElement>('[aria-invalid="true"], input:enabled, select:enabled, textarea:enabled');
        (target ?? region.current)?.focus();
      }
    }
  }, [busy]);

  function accept(next: AIActionDraft) {
    if (next.id !== draft.id) return;
    setSnapshot((current) => newerDraft(current, next));
    if (next.status === "CONFIRMED" || next.status === "EXECUTED") {
      if (next.action_type.startsWith("timeline.")) void invalidateTab("timeline");
      if (/^(expense|settlement)\./.test(next.action_type)) void invalidateTab("expenses");
    }
    onDraftChanged(next);
  }

  async function submit(operation: Operation, payload?: Record<string, unknown>) {
    if (locked.current || !open) return;
    if (operation !== "refresh" && (blocked || conflict)) return;
    if (operation === "confirm" && (draft.status !== "READY" || !draft.can_confirm)) return;
    if (operation === "cancel" && !draft.can_cancel) return;
    if (operation === "patch" && !editable) return;

    locked.current = true;
    setPending(operation);
    setBlocked(null);
    try {
      const { draft: next } = operation === "patch"
        ? await patchAIActionDraft(tripId, draft.id, payload ?? {})
        : operation === "confirm"
          ? await confirmAIActionDraft(tripId, draft.id)
          : operation === "cancel"
            ? await cancelAIActionDraft(tripId, draft.id)
            : await getAIActionDraft(tripId, draft.id);
      accept(next);
      if (operation === "patch") {
        setEditing(null);
        setSaved(next.updated_at);
      }
    } catch (error) {
      checkWriteAccess(error);
      const response = getApiErrorData(error);
      const code = getApiErrorCode(error);
      const status = getApiErrorStatus(error);
      const next = response && typeof response === "object" && "draft" in response ? response.draft : null;
      if (isDraft(next)) accept(next);
      if (operation === "patch" && code === "FIELD_VALIDATION_FAILED") throw error;
      if (code === "TRIP_TERMINAL") {
        setClosed(true);
        void refresh({ background: true });
      } else if (status === 403 || status === 401 || status === 404) {
        setBlocked("You no longer have permission for this action. Refresh to check access.");
      } else if (code === "AI_DRAFT_NOT_READY" && operation === "confirm" &&
        (draft.action_type === "expense.create" || draft.action_type === "expense.update") &&
        response && typeof response === "object" && "detail" in response && typeof response.detail === "string") {
        setBlocked(response.detail);
      } else if (code === "TRANSFER_NOT_SENT") {
        setBlocked("The payer must mark the transfer as sent first. Refresh after they do.");
      } else if (status === 409 || code === "AI_DRAFT_PATCH_FIELD_NOT_ALLOWED") {
        setBlocked("The draft or trip changed. Refresh before continuing.");
      } else {
        setBlocked("Could not verify the result. Refresh before trying again.");
      }
      if (operation === "patch") throw error;
    } finally {
      restoreFocus.current = true;
      locked.current = false;
      setPending(null);
    }
  }

  const error = open && !busy && (blocked || (conflict && "This draft changed. Review the latest version to discard your unsaved edits."));
  const hint = pending ? progress[pending]
    : readOnly && isOpen(draft) ? "This trip is read-only."
    : error ? null
    : open && splitUnavailable ? "Ask GoPlanAI for a new expense draft."
    : editing && open ? "Unsaved changes. Save before confirming."
    : reviewHint(draft);

  return (
    <CardShell draft={draft}>
      <div ref={region} tabIndex={-1} className="mt-3 space-y-2 border-t border-border pt-2 focus-visible:outline-none focus-visible:[&>p:not(:empty)]:rounded-md focus-visible:[&>p:not(:empty)]:outline-2 focus-visible:[&>p:not(:empty)]:outline-offset-2 focus-visible:[&>p:not(:empty)]:outline-foreground">
        <p role="status" className="text-[0.8125rem] leading-relaxed text-muted-foreground">
          {open && !busy && !error && !editing && saved === draft.updated_at && "Draft saved. "}
          {hint}
        </p>
        {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
        {open && editable && (
          <FieldEditor
            key={editing ?? draft.updated_at}
            fields={draft.missing_fields}
            pending={busy || !!error}
            tripTimezone={data?.trip.timezone}
            currency={data?.trip.currency_code}
            onDirty={(dirty) => setEditing(dirty ? draft.updated_at : null)}
            onSave={(payload) => submit("patch", payload)}
          />
        )}
        {open && !error && (!editing || busy) && (
          <CardActions
            draft={draft}
            pending={busy}
            onConfirm={() => submit("confirm")}
            onCancel={() => submit("cancel")}
          />
        )}
        {open && !busy && (error || (!draft.can_confirm && !editable && !splitUnavailable)) && (
          <Button type="button" variant="outline" size="sm" className="any-pointer-coarse:min-h-11"
            onClick={() => {
              if (conflict && !blocked) {
                setEditing(null);
                region.current?.focus();
              } else void submit("refresh");
            }}>
            {conflict && !blocked ? "Review latest" : "Refresh draft"}
          </Button>
        )}
      </div>
    </CardShell>
  );
}
