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
    onCustomTypesChanged,
    deleteDialog, setDeleteDialog, deleting, handleConfirmDelete,
    submitting, actionError, refreshing,
  } = dialogs;

  if (!data.permissions.can_edit_timeline) return null;

  const activityDate = activityModal.kind === "create" ? activityModal.sectionDate
    : activityModal.kind === "edit" ? data.sections.find((day) =>
      day.activities.some((item) => item.id === activityModal.activity.id))?.section_date : undefined;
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
        date={activityDate}
        tripId={tripId}
        canManageTypes={data.permissions.can_manage_custom_types}
        refreshing={refreshing}
        onTypesChanged={onCustomTypesChanged}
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
        tripStart={tripData?.trip.start_date}
        tripEnd={tripData?.trip.end_date}
        open={sectionModal.kind === "create" || sectionModal.kind === "edit"}
        mode={sectionModal.kind === "edit" ? "edit" : "create"}
        initial={sectionModal.kind === "edit" ? sectionModal.section : undefined}
        initialDate={sectionModal.kind === "create" ? sectionModal.initialDate : undefined}
        submitting={submitting}
        errorMessage={actionError}
        unavailableSectionDates={unavailableSectionDates}
        onOpenChange={(open) => {
          if (!open) closeSectionModal();
        }}
        onSubmit={submitSection}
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
