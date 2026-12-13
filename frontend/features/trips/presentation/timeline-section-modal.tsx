"use client";

import { useRef, useState } from "react";

import type { TimelineSection } from "@/features/trips/domain/types";
import { TimelineSectionForm } from "@/features/trips/presentation/timeline-section-form";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import { UnsavedChangesDialog } from "@/shared/ui/unsaved-changes-dialog";
import { useDialogFocus } from "@/shared/ui/use-dialog-focus";

export type TimelineSectionModalProps = {
  open: boolean;
  mode: "create" | "edit";
  initial?: TimelineSection;
  initialDate?: string;
  tripStart?: string;
  tripEnd?: string;
  submitting?: boolean;
  errorMessage?: string | null;
  unavailableSectionDates?: string[];
  onOpenChange: (open: boolean) => void;
  onSubmit: (payload: { label: string; section_date?: string }) => void;
};

export function TimelineSectionModal({
  open,
  mode,
  initial,
  initialDate,
  tripStart,
  tripEnd,
  submitting,
  errorMessage,
  unavailableSectionDates,
  onOpenChange,
  onSubmit,
}: TimelineSectionModalProps) {
  const dirtyRef = useRef(false);
  const focus = useDialogFocus();
  const [showUnsavedChanges, setShowUnsavedChanges] = useState(false);

  function requestClose() {
    if (submitting) return;
    if (dirtyRef.current) {
      setShowUnsavedChanges(true);
      return;
    }
    onOpenChange(false);
  }

  function handleOpenChange(nextOpen: boolean) {
    if (nextOpen) {
      dirtyRef.current = false;
      setShowUnsavedChanges(false);
      onOpenChange(true);
      return;
    }
    requestClose();
  }

  function handleCloseInteraction(event: Event) {
    if (submitting) {
      event.preventDefault();
      return;
    }
    if (dirtyRef.current) {
      event.preventDefault();
      setShowUnsavedChanges(true);
    }
  }

  function handleDirtyChange(nextDirty: boolean) {
    dirtyRef.current = nextDirty;
    if (!nextDirty) {
      setShowUnsavedChanges(false);
    }
  }

  function handleDiscard() {
    setShowUnsavedChanges(false);
    dirtyRef.current = false;
    onOpenChange(false);
  }

  const title = mode === "create" ? "Add Day" : "Edit Day";
  const description =
    mode === "create"
      ? "Choose a date. A day name is optional."
      : "Activities stay with this day when you change its date or name.";

  return (
    <>
      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent
          className="gap-5 rounded-[14px] border-0 bg-card p-5 sm:max-w-[26rem] sm:p-6 [&>button]:top-2.5 [&>button]:right-2.5 [&>button]:size-11"
          showCloseButton={!submitting}
          onOpenAutoFocus={(event) => {
            focus.onOpenAutoFocus();
            if ((mode === "create" && !initialDate) || !(event.target instanceof HTMLElement)) return;
            const input = event.target.querySelector<HTMLInputElement>("#section-label");
            if (input && !input.disabled) {
              event.preventDefault();
              input.focus();
              if (mode === "edit") input.select();
            }
          }}
          onCloseAutoFocus={focus.onCloseAutoFocus}
          onEscapeKeyDown={handleCloseInteraction}
          onPointerDownOutside={handleCloseInteraction}
        >
          <DialogHeader className="pr-10 text-left">
            <DialogTitle className="text-xl leading-snug tracking-tight">{title}</DialogTitle>
            <DialogDescription className="sr-only">{description}</DialogDescription>
          </DialogHeader>
          <TimelineSectionForm
            initial={initial}
            initialDate={initialDate}
            tripStart={tripStart}
            tripEnd={tripEnd}
            submitting={submitting}
            errorMessage={errorMessage}
            unavailableSectionDates={unavailableSectionDates}
            onCancel={requestClose}
            onDirtyChange={handleDirtyChange}
            onSubmit={onSubmit}
          />
        </DialogContent>
      </Dialog>

      <UnsavedChangesDialog
        open={open && showUnsavedChanges}
        onCancel={() => setShowUnsavedChanges(false)}
        onDiscard={handleDiscard}
      />
    </>
  );
}
