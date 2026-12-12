import { useState } from "react";
import { toast } from "sonner";

import type {
  CreateActivityPayload,
  PatchActivityPayload,
  TimelineActivity,
  TimelineSection,
} from "@/features/trips/domain/types";
import {
  bffCreateTimelineActivity,
  bffCreateTimelineSection,
  bffDeleteTimelineActivity,
  bffDeleteTimelineSection,
  bffPatchTimelineActivity,
  bffPatchTimelineSection,
  bffUpdateTimelineActivityStatus,
} from "@/features/trips/infrastructure/trips-api";
import { getApiErrorData } from "@/shared/http/api-errors";
import { useTripWriteAccessCheck } from "@/features/trips/presentation/trip-previews";
import type { useTimelineData } from "@/features/trips/presentation/trip-tab-data";

type ActivityModalState =
  | { kind: "closed" }
  | { kind: "create"; sectionId: string }
  | { kind: "edit"; activity: TimelineActivity };

type SectionModalState =
  | { kind: "closed" }
  | { kind: "create" }
  | { kind: "edit"; section: TimelineSection };

type DeleteDialogState =
  | { kind: "closed" }
  | { kind: "activity"; activity: TimelineActivity }
  | { kind: "section"; section: TimelineSection };

function isCreatePayload(payload: PatchActivityPayload): payload is CreateActivityPayload {
  return payload.title !== undefined && payload.time_mode !== undefined;
}

function extractError(err: unknown, fallback: string): string {
  const data = getApiErrorData(err);
  return data && typeof data === "object" && "detail" in data && typeof data.detail === "string"
    ? data.detail
    : fallback;
}

export function useTimelineActions(
  tripId: string,
  { data, preview, loading, error, reload: refetch }: ReturnType<typeof useTimelineData>,
) {
  const checkWriteAccess = useTripWriteAccessCheck();
  const [submitting, setSubmitting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const [activityModal, setActivityModal] = useState<ActivityModalState>({ kind: "closed" });
  const [sectionModal, setSectionModal] = useState<SectionModalState>({ kind: "closed" });
  const [customTypesOpen, setCustomTypesOpen] = useState(false);
  const [deleteDialog, setDeleteDialog] = useState<DeleteDialogState>({ kind: "closed" });

  if (data && !loading && !deleting && deleteDialog.kind !== "closed") {
    const target = deleteDialog.kind === "activity" ? deleteDialog.activity : deleteDialog.section;
    const current = deleteDialog.kind === "activity"
      ? data.sections.flatMap((section) => section.activities).find((item) => item.id === target.id)
      : data.sections.find((item) => item.id === target.id);
    if (JSON.stringify(current) !== JSON.stringify(target)) setDeleteDialog({ kind: "closed" });
  }

  const hasDraft = activityModal.kind !== "closed" || sectionModal.kind !== "closed" || customTypesOpen;

  function discardDraft() {
    closeActivityModal();
    closeSectionModal();
    setCustomTypesOpen(false);
  }

  function sectionDateExists(sectionDate: string, excludeSectionId?: string): boolean {
    return !!data?.sections.some(
      (section) => section.section_date === sectionDate && section.id !== excludeSectionId,
    );
  }

  function changeActivityModal(next: ActivityModalState) {
    setActionError(null);
    setActivityModal(next);
  }

  function changeSectionModal(next: SectionModalState) {
    setActionError(null);
    setSectionModal(next);
  }

  function closeActivityModal() {
    changeActivityModal({ kind: "closed" });
  }

  function closeSectionModal() {
    changeSectionModal({ kind: "closed" });
  }

  async function submitSection(payload: { label: string; section_date?: string }) {
    if (sectionModal.kind === "closed") return;
    if (!canEdit) return setActionError("Wait for the timeline to refresh before saving.");
    const section = sectionModal.kind === "edit" ? sectionModal.section : null;
    if (section) {
      const current = data.sections.find((item) => item.id === section.id);
      if (!current || current.section_date !== section.section_date || current.label !== section.label) {
        return setActionError("This day changed. Copy your draft and reopen the day to review it.");
      }
    }
    const date = payload.section_date;
    if (!section && !date) return;
    if (date && sectionDateExists(date, section?.id)) {
      setActionError("This date already has a timeline day.");
      return;
    }

    setSubmitting(true);
    setActionError(null);
    try {
      if (section) {
        await bffPatchTimelineSection(tripId, section.id, payload);
      } else if (date) {
        await bffCreateTimelineSection(tripId, { section_date: date, label: payload.label });
      }
      closeSectionModal();
      toast.success(section ? "Day updated" : "Day added");
      await refetch();
    } catch (err) {
      checkWriteAccess(err);
      setActionError(extractError(err, section ? "Failed to update day." : "Failed to create day."));
    } finally {
      setSubmitting(false);
    }
  }

  async function submitActivity(payload: CreateActivityPayload | PatchActivityPayload) {
    if (activityModal.kind === "closed") return;
    if (!canEdit) return setActionError("Wait for the timeline to refresh before saving.");
    if (activityModal.kind === "edit") {
      const current = data.sections.flatMap((section) => section.activities)
        .find((item) => item.id === activityModal.activity.id);
      if (JSON.stringify(current) !== JSON.stringify(activityModal.activity)) {
        return setActionError("This activity changed. Copy your draft and reopen the activity to review it.");
      }
    }
    setSubmitting(true);
    setActionError(null);
    try {
      if (activityModal.kind === "create") {
        if (!isCreatePayload(payload)) return;
        await bffCreateTimelineActivity(tripId, activityModal.sectionId, payload);
      } else {
        await bffPatchTimelineActivity(tripId, activityModal.activity.id, payload);
      }
      closeActivityModal();
      toast.success(activityModal.kind === "create" ? "Activity added" : "Activity updated");
      await refetch();
    } catch (err) {
      checkWriteAccess(err);
      setActionError(extractError(err, activityModal.kind === "create"
        ? "Failed to create activity."
        : "Failed to update activity."));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleConfirmDelete() {
    if (!canEdit || deleteDialog.kind === "closed") return;

    setDeleting(true);
    setActionError(null);
    try {
      if (deleteDialog.kind === "activity") {
        await bffDeleteTimelineActivity(tripId, deleteDialog.activity.id);
        toast.success("Activity deleted");
      } else {
        await bffDeleteTimelineSection(tripId, deleteDialog.section.id);
        toast.success("Day deleted");
      }
      setDeleteDialog({ kind: "closed" });
      await refetch();
    } catch (err) {
      checkWriteAccess(err);
      setDeleteDialog({ kind: "closed" });
      setActionError(
        extractError(
          err,
          deleteDialog.kind === "activity"
            ? "Failed to delete activity."
            : "Failed to delete day.",
        ),
      );
    } finally {
      setDeleting(false);
    }
  }

  async function handleUpdateActivityStatus(activity: TimelineActivity, status: TimelineActivity["status"]) {
    setActionError(null);
    try {
      await bffUpdateTimelineActivityStatus(tripId, activity.id, { status });
      toast.success("Activity status updated");
      await refetch();
    } catch (err) {
      checkWriteAccess(err);
      setActionError(extractError(err, "Failed to update activity status."));
    }
  }

  const canEdit = !preview && !loading && !error && data?.permissions.can_edit_timeline;
  return {
    editor: canEdit ? {
      openActivityModal: changeActivityModal,
      openSectionModal: changeSectionModal,
      setDeleteDialog,
      setCustomTypesOpen,
    } : null,
    // Assignees may change status without permission to edit the timeline.
    updateStatus: preview || loading || error ? undefined : handleUpdateActivityStatus,
    hasDraft,
    discardDraft,
    actionError,
    dialogs: {
      activityModal, closeActivityModal, submitActivity,
      sectionModal, closeSectionModal, submitSection,
      customTypesOpen, setCustomTypesOpen, onCustomTypesChanged: refetch,
      deleteDialog, setDeleteDialog, deleting, handleConfirmDelete,
      submitting, actionError, refreshing: loading || !!error,
    },
  };
}

export type TimelineActions = ReturnType<typeof useTimelineActions>;
export type TimelineEditor = NonNullable<TimelineActions["editor"]>;
