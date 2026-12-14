"use client";

import { Check, X } from "lucide-react";

import type { AIActionDraft } from "@/features/chat/domain/ai-action-drafts";
import { Button } from "@/shared/ui/button";

type Props = {
  draft: AIActionDraft;
  pending: boolean;
  onConfirm: () => void;
  onCancel: () => void;
};

export function CardActions({ draft, pending, onConfirm, onCancel }: Props) {
  if (draft.status !== "READY" && draft.status !== "NEEDS_INFO") return null;
  if (!draft.can_confirm && !draft.can_cancel) return null;
  return (
    <div className={`mt-3 flex flex-wrap justify-end gap-2 ${draft.status === "NEEDS_INFO" ? "border-t border-border pt-3" : ""}`}>
      {draft.can_cancel ? (
        <Button
          type="button"
          variant="outline"
          className="any-pointer-coarse:min-h-11"
          size="sm"
          disabled={pending}
          onClick={onCancel}
        >
          <X className="size-3.5" /> Cancel
        </Button>
      ) : null}
      {draft.status === "READY" && draft.can_confirm ? (
        <Button
          type="button"
          size="sm"
          disabled={pending}
          onClick={onConfirm}
          variant={draft.display.tone === "destroy" ? "destructive" : "default"}
          className="any-pointer-coarse:min-h-11"
        >
          <Check className="size-3.5" /> Confirm
        </Button>
      ) : null}
    </div>
  );
}
