import { useMemo } from "react";

import type { TimelineResponse } from "@/features/trips/domain/types";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/shared/ui/alert-dialog";
import { TimelineActivityModal } from "@/features/trips/presentation/timeline-activity-modal";
import { TimelineCustomTypesModal } from "@/features/trips/presentation/timeline-custom-types-modal";
import { TimelineSectionModal } from "@/features/trips/presentation/timeline-section-modal";
import { useTripContext } from "@/features/trips/presentation/trip-context";
import type { TimelineActions } from "@/features/trips/presentation/use-timeline-actions";

export function TimelineDialogs({ data, dialogs }: {
  data: TimelineResponse;
  dialogs: TimelineActions["dialogs"];
}) {
  const { tripId, data: tripData } = useTripContext();
  const members = useMemo(() => tripData?.members ?? [], [tripData]);
  const unavailableSectionDates = data.sections.map((section) => section.section_date);
  const {
    activityModal, closeActivityModal, submitActivity,
    sectionModal, closeSectionModal, submitSection,
    customTypesOpen, setCustomTypesOpen, onCustomTypesChanged,
    deleteDialog, setDeleteDialog, deleting, handleConfirmDelete,
    submitting, actionError, refreshing,
  } = dialogs;

  if (!data.permissions.can_edit_timeline) return null;

  const deleteTitle =
    deleteDialog.kind === "activity"
      ? "Delete activity?"
      : "Delete day?";
  const deleteDescription =
    deleteDialog.kind === "activity"
      ? `This will permanently delete "${deleteDialog.activity.title}".`
      : deleteDialog.kind === "section"
        ? `This will permanently delete "${deleteDialog.section.label}".`
        : "";

  return (
    <>
      <TimelineActivityModal
        open={activityModal.kind !== "closed"}
        mode={activityModal.kind === "edit" ? "edit" : "create"}
        initial={activityModal.kind === "edit" ? activityModal.activity : undefined}
        members={members}
        systemTypes={data.system_types}
        customTypes={data.custom_types}
        submitting={submitting}
        errorMessage={actionError}
        onOpenChange={(open) => {
          if (!open) closeActivityModal();
        }}
        onSubmit={submitActivity}
      />
      <TimelineSectionModal
        open={sectionModal.kind !== "closed"}
        mode={sectionModal.kind === "edit" ? "edit" : "create"}
        initial={sectionModal.kind === "edit" ? sectionModal.section : undefined}
        submitting={submitting}
        errorMessage={actionError}
        unavailableSectionDates={unavailableSectionDates}
        onOpenChange={(open) => {
          if (!open) closeSectionModal();
        }}
        onSubmit={submitSection}
      />
      <TimelineCustomTypesModal
        open={customTypesOpen}
        tripId={tripId}
        customTypes={data.custom_types}
        readOnly={refreshing || !data.permissions.can_manage_custom_types}
        onOpenChange={setCustomTypesOpen}
        onChanged={onCustomTypesChanged}
      />
      <AlertDialog
        open={deleteDialog.kind !== "closed"}
        onOpenChange={(open) => {
          if (!open && !deleting) {
            setDeleteDialog({ kind: "closed" });
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{deleteTitle}</AlertDialogTitle>
            <AlertDialogDescription>{deleteDescription}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={deleting || refreshing}
              onClick={(event) => {
                event.preventDefault();
                void handleConfirmDelete();
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
