"use client";

import { useRef, useState } from "react";

import type {
  CreateActivityPayload,
  PatchActivityPayload,
  TimelineActivity,
  TimelineCustomTypeMeta,
  TimelineSystemTypeMeta,
  TripMemberItem,
} from "@/features/trips/domain/types";
import { formatSectionDate } from "./timeline-view-model";
import { TimelineActivityForm } from "@/features/trips/presentation/timeline-activity-form";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import { UnsavedChangesDialog } from "@/shared/ui/unsaved-changes-dialog";

export type TimelineActivityModalProps = {
  open: boolean;
  mode: "create" | "edit";
  initial?: TimelineActivity;
  date?: string;
  tripId?: string;
  canManageTypes?: boolean;
  refreshing?: boolean;
  onTypesChanged?: () => void;
  members: TripMemberItem[];
  systemTypes: TimelineSystemTypeMeta[];
  customTypes: TimelineCustomTypeMeta[];
  submitting?: boolean;
  errorMessage?: string | null;
  onOpenChange: (open: boolean) => void;
  onSubmit: (payload: CreateActivityPayload | PatchActivityPayload) => void;
};

export function TimelineActivityModal({
  open,
  mode,
  date,
  tripId,
  canManageTypes,
  refreshing,
  onTypesChanged,
  initial,
  members,
  systemTypes,
  customTypes,
  submitting,
  errorMessage,
  onOpenChange,
  onSubmit,
}: TimelineActivityModalProps) {
  const dirtyRef = useRef(false);
  const [showUnsavedChanges, setShowUnsavedChanges] = useState(false);
  const [typeBusy, setTypeBusy] = useState(false);
  const locked = submitting || typeBusy;

  function requestClose() {
    if (locked) return;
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
    if (locked) {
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
    if (locked) return;
    setShowUnsavedChanges(false);
    dirtyRef.current = false;
    onOpenChange(false);
  }

  const title = mode === "create" ? "Add Activity" : "Edit Activity";
  return (
    <>
      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent
          className="grid-cols-[minmax(0,1fr)] gap-0 scroll-pb-24 overscroll-contain rounded-[14px] p-0 sm:max-w-[38rem] [&>button]:size-11 [&>button]:top-2 [&>button]:right-2 [&_[data-slot=button]:focus-visible]:ring-0 [&_[data-slot=button]:focus-visible]:outline-1! [&_[data-slot=button]:focus-visible]:outline-foreground"
          showCloseButton={!locked}
          onEscapeKeyDown={(event) => {
            // A nested picker or the location list gets the first Escape.
            if (event.target instanceof Element && event.target.closest(
              '[role="combobox"][aria-expanded="true"], [data-activity-type-picker], [data-activity-assignee]'
            )) {
              event.preventDefault();
              return;
            }
            handleCloseInteraction(event);
          }}
          onPointerDownOutside={handleCloseInteraction}
        >
          <DialogHeader className="pt-5 pr-14 pb-4 pl-4 text-left sm:pl-6">
            <DialogTitle className="text-xl leading-snug tracking-tight">{title}</DialogTitle>
            <DialogDescription className={date ? "text-sm text-muted-foreground" : "sr-only"}>
              {date && <time dateTime={date}>{formatSectionDate(date)}</time>}
              <span className="sr-only">Times are local to the trip.</span>
            </DialogDescription>
          </DialogHeader>
          <TimelineActivityForm
            tripId={tripId}
            canManageTypes={canManageTypes}
            refreshing={refreshing}
            onTypesChanged={onTypesChanged}
            onBusyChange={setTypeBusy}
            members={members}
            systemTypes={systemTypes}
            customTypes={customTypes}
            initial={initial}
            submitting={submitting}
            errorMessage={errorMessage}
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
