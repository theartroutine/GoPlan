import { useCallback, useMemo, useState } from "react";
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
import { useRetryKey } from "@/features/trips/application/retry-key";
import { extractApiErrorMessage, getApiErrorData } from "@/shared/http/api-errors";
import { useTripWriteAccessCheck } from "@/features/trips/presentation/trip-previews";
import type { useTimelineData } from "@/features/trips/presentation/trip-tab-data";

type ActivityModalState =
  | { kind: "closed" }
  | { kind: "create"; sectionId: string; sectionDate?: string; inTripRange?: boolean }
  | { kind: "edit"; activity: TimelineActivity };

type SectionModalState =
  | { kind: "closed" }
  | { kind: "create"; initialDate?: string }
  | { kind: "edit"; section: TimelineSection };

type DeleteDialogState =
  | { kind: "closed" }
  | { kind: "activity"; activity: TimelineActivity }
  | { kind: "section"; section: TimelineSection };

// Renaming a custom type changes its display metadata, not the activity's
// type ID. Still detect changes to the activity, its permissions or its type.
function activityRevision(activity: TimelineActivity) {
  const type = activity.activity_type;
  return JSON.stringify({ ...activity, activity_type: type?.kind === "CUSTOM" ? { kind: type.kind, id: type.id } : type });
}

function isCreatePayload(payload: PatchActivityPayload): payload is CreateActivityPayload {
  return payload.title !== undefined && payload.time_mode !== undefined;
}

// Form labels for fields whose API name does not read as the label.
const FIELD_LABELS: Record<string, string> = {
  section_date: "Date",
  label: "Day name",
  time_mode: "Schedule",
  system_type: "Type",
  custom_type_id: "Type",
  assignee_scope: "Assignee",
  assignee_user_id: "Assignee",
  location_mode: "Location",
  location_label: "Location",
  place: "Location",
  reminder_offsets_minutes: "Reminders",
};

function fieldLabel(field: string): string {
  if (field === "detail" || field === "non_field_errors") return field;
  const words = field.replaceAll("_", " ");
  return FIELD_LABELS[field] ?? words.charAt(0).toUpperCase() + words.slice(1);
}

// Show DRF field errors as "External link: Enter a valid URL."
function extractError(err: unknown, fallback: string): string {
  const data = getApiErrorData(err);
  const labeled = data && typeof data === "object" && !Array.isArray(data)
    ? Object.fromEntries(Object.entries(data).map(([field, value]) => [fieldLabel(field), value]))
    : data;
  return extractApiErrorMessage(labeled) ?? fallback;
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
  const [deleteDialog, setDeleteDialog] = useState<DeleteDialogState>({ kind: "closed" });
  const createRetryKey = useRetryKey();

  if (data && !loading && !deleting && deleteDialog.kind !== "closed") {
    const target = deleteDialog.kind === "activity" ? deleteDialog.activity : deleteDialog.section;
    const current = deleteDialog.kind === "activity"
      ? data.sections.flatMap((section) => section.activities).find((item) => item.id === target.id)
      : data.sections.find((item) => item.id === target.id);
    if (JSON.stringify(current) !== JSON.stringify(target)) setDeleteDialog({ kind: "closed" });
  }

  const hasDraft = activityModal.kind !== "closed" || sectionModal.kind !== "closed";

  function discardDraft() {
    closeActivityModal();
    closeSectionModal();
  }

  function sectionDateExists(sectionDate: string, excludeSectionId?: string): boolean {
    return !!data?.sections.some(
      (section) => section.section_date === sectionDate && section.id !== excludeSectionId,
    );
  }

  const changeActivityModal = useCallback((next: ActivityModalState) => {
    setActionError(null);
    if (next.kind === "create") {
      const section = data?.sections.find((day) => day.id === next.sectionId);
      if (!section) return;
      // A realtime edit can move a day while this form is open.
      setActivityModal({ ...next, sectionDate: next.sectionDate ?? section.section_date,
        inTripRange: section.is_in_trip_range });
    } else {
      setActivityModal(next);
    }
  }, [data]);

  const changeSectionModal = useCallback((next: SectionModalState) => {
    setActionError(null);
    setSectionModal(next);
  }, []);

  function closeActivityModal() {
    changeActivityModal({ kind: "closed" });
  }

  function closeSectionModal() {
    changeSectionModal({ kind: "closed" });
  }

  async function submitSection(payload: { label: string; section_date?: string }) {
    if (sectionModal.kind === "closed") return;
    if (!canEdit) return setActionError("Wait for the timeline to refresh before saving.");
    if (sectionModal.kind === "create" && !data.permissions.can_create_sections) {
      return setActionError("You can no longer add a day to this timeline.");
    }
    const section = sectionModal.kind === "create" ? null : sectionModal.section;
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
    if (activityModal.kind === "create" && activityModal.sectionDate &&
      !data.sections.some((section) => section.id === activityModal.sectionId &&
        section.section_date === activityModal.sectionDate && section.is_in_trip_range === activityModal.inTripRange)) {
      return setActionError("This day changed. Copy your draft and reopen the day to review it.");
    }
    if (activityModal.kind === "edit") {
      const current = data.sections.flatMap((section) => section.activities)
        .find((item) => item.id === activityModal.activity.id);
      if (!current || activityRevision(current) !== activityRevision(activityModal.activity)) {
        return setActionError("This activity changed. Copy your draft and reopen the activity to review it.");
      }
    }
    setSubmitting(true);
    setActionError(null);
    try {
      if (activityModal.kind === "create") {
        if (!isCreatePayload(payload)) return;
        // Saving the same draft after a lost response returns the first activity.
        const requestId = createRetryKey.take(JSON.stringify([activityModal.sectionId, payload]));
        try {
          await bffCreateTimelineActivity(tripId, activityModal.sectionId, payload, requestId);
        } catch (err) {
          createRetryKey.settle(err);
          throw err;
        }
        createRetryKey.settle();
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

  const handleUpdateActivityStatus = useCallback(async (activity: TimelineActivity, status: TimelineActivity["status"]) => {
    setActionError(null);
    try {
      await bffUpdateTimelineActivityStatus(tripId, activity.id, { status });
      toast.success("Activity status updated");
      await refetch();
    } catch (err) {
      checkWriteAccess(err);
      setActionError(extractError(err, "Failed to update activity status."));
    }
  }, [checkWriteAccess, refetch, tripId]);

  const canEdit = !preview && !loading && !error && data?.permissions.can_edit_timeline;
  const editor = useMemo(() => canEdit ? {
    openActivityModal: changeActivityModal,
    openSectionModal: changeSectionModal,
    setDeleteDialog,
  } : null, [canEdit, changeActivityModal, changeSectionModal]);

  return {
    editor,
    // Assignees may change status without permission to edit the timeline.
    updateStatus: preview || loading || error ? undefined : handleUpdateActivityStatus,
    hasDraft,
    discardDraft,
    actionError,
    dialogs: {
      activityModal, closeActivityModal, submitActivity,
      sectionModal, closeSectionModal, submitSection,
      onCustomTypesChanged: refetch,
      deleteDialog, setDeleteDialog, deleting, handleConfirmDelete,
      submitting, actionError, refreshing: loading || !!error,
    },
  };
}

export type TimelineActions = ReturnType<typeof useTimelineActions>;
export type TimelineEditor = NonNullable<TimelineActions["editor"]>;
