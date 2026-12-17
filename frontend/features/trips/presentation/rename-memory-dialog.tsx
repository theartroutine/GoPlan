"use client";

import { Loader2 } from "lucide-react";
import { useId, useState, type FormEvent } from "react";

import { getTripMemoryErrorMessage } from "@/features/trips/domain/memory-errors";
import {
  getMemoryTitleError,
  MEMORY_TITLE_MAX_LENGTH,
  memoryTitleLength,
} from "@/features/trips/domain/memory-title";
import type { TripMemoryVideo } from "@/features/trips/domain/memory-types";
import { bffUpdateTripMemory } from "@/features/trips/infrastructure/memories-api";
import { useTripWriteAccessCheck } from "@/features/trips/presentation/trip-previews";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";

type RenameMemoryDialogProps = {
  memory: TripMemoryVideo;
  tripId: string;
  /** Set when live trip or role state no longer allows renaming; keeps the draft but locks Save. */
  blockedReason?: string | null;
  /** Element to focus after the dialog closes, such as the menu button that opened it. */
  returnFocusTo?: HTMLElement | null;
  onClose: () => void;
  onRenamed: (memory: TripMemoryVideo) => void;
};

const RENAME_ERROR = "Could not rename this memory video.";

export function RenameMemoryDialog({
  memory,
  tripId,
  blockedReason = null,
  returnFocusTo = null,
  onClose,
  onRenamed,
}: RenameMemoryDialogProps) {
  // A 403 here can mean only "not your memory"; do not treat it as lost trip access.
  const checkWriteAccess = useTripWriteAccessCheck();
  const fieldId = useId();
  const [draft, setDraft] = useState(memory.title);
  const [saving, setSaving] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const length = memoryTitleLength(draft);
  const unchanged = draft.trim() === memory.title.trim();
  const validationError = unchanged ? null : getMemoryTitleError(draft);
  const error = blockedReason ?? validationError ?? serverError;
  const canSave = !saving && !unchanged && validationError === null && blockedReason === null;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSave) return;
    setSaving(true);
    setServerError(null);
    try {
      const updated = await bffUpdateTripMemory(tripId, memory.id, {
        title: draft.trim(),
      });
      onRenamed(updated);
    } catch (err) {
      checkWriteAccess(err);
      setServerError(getTripMemoryErrorMessage(err, RENAME_ERROR));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogContent
        showCloseButton={!saving}
        className="rounded-[14px] [&_button]:min-h-11"
        onCloseAutoFocus={(event) => {
          // Without a Radix trigger the dialog has nothing to restore focus to.
          if (!returnFocusTo?.isConnected) return;
          event.preventDefault();
          returnFocusTo.focus();
        }}
      >
        <form className="grid gap-4" noValidate onSubmit={(event) => void handleSubmit(event)}>
          <DialogHeader className="pr-8 text-left">
            <DialogTitle>Rename memory</DialogTitle>
            <DialogDescription>
              Trip members and anyone with its public link see this title.
            </DialogDescription>
          </DialogHeader>

          <div className="grid gap-2">
            <div className="flex items-baseline justify-between gap-3">
              <label htmlFor={fieldId} className="text-sm font-medium">
                Title
              </label>
              <span
                id={`${fieldId}-count`}
                className={cn(
                  "text-[0.8125rem] tabular-nums",
                  length > MEMORY_TITLE_MAX_LENGTH ? "text-destructive" : "text-muted-foreground",
                )}
              >
                {length}/{MEMORY_TITLE_MAX_LENGTH}
              </span>
            </div>
            <input
              id={fieldId}
              autoFocus
              autoComplete="off"
              enterKeyHint="done"
              className="h-11 min-w-0 rounded-lg border bg-background px-3 text-base outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-invalid:border-destructive disabled:opacity-60"
              value={draft}
              readOnly={saving}
              aria-invalid={error ? true : undefined}
              aria-describedby={[`${fieldId}-count`, error && `${fieldId}-error`].filter(Boolean).join(" ")}
              onChange={(event) => {
                setDraft(event.currentTarget.value);
                setServerError(null);
              }}
              onFocus={(event) => event.currentTarget.select()}
            />
            {error ? (
              <p id={`${fieldId}-error`} role="alert" className="text-sm text-destructive">
                {error}
              </p>
            ) : null}
          </div>

          <DialogFooter className="flex-row justify-end gap-2">
            <Button type="button" variant="outline" disabled={saving} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!canSave}>
              {saving ? <Loader2 className="animate-spin" /> : null}
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
