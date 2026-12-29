"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";

import type {
  CreateActivityPayload,
  PatchActivityPayload,
  TimelineActivity,
  TimelineActivityStatus,
  TimelineActivityTimeMode,
  TimelineCustomTypeMeta,
  TimelineSystemTypeMeta,
  TripMemberItem,
} from "@/features/trips/domain/types";
import {
  ActivityLocationField,
  type ActivityLocationValue,
} from "@/features/trips/presentation/activity-location-field";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { Textarea } from "@/shared/ui/textarea";
import { ActivityAssigneePicker, ActivitySchedule, ActivityTimeField, normalizeActivityTime } from "./activity-form-controls";
import { ActivityTypePicker } from "./activity-type-picker";

type RequiredField = "title" | "start" | "end" | "type";

const REMINDER_PRESETS: Array<{ value: number; label: string }> = [
  { value: 10080, label: "7d" },
  { value: 1440, label: "1d" },
  { value: 120, label: "2h" },
  { value: 30, label: "30m" },
  { value: 15, label: "15m" },
];

type ActivityFormProps = {
  tripId?: string;
  canManageTypes?: boolean;
  refreshing?: boolean;
  onTypesChanged?: () => void;
  onBusyChange?: (busy: boolean) => void;
  members: TripMemberItem[];
  systemTypes: TimelineSystemTypeMeta[];
  customTypes: TimelineCustomTypeMeta[];
  initial?: TimelineActivity;
  submitting?: boolean;
  errorMessage?: string | null;
  onCancel: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  onSubmit: (payload: CreateActivityPayload | PatchActivityPayload) => void;
};

type LocalState = {
  title: string;
  time_mode: TimelineActivityTimeMode;
  start_time: string;
  end_time: string;
  type_choice: string;
  assignee_choice: string;
  location: ActivityLocationValue;
  location_note: string;
  note: string;
  meeting_point: string;
  contact_name: string;
  contact_phone: string;
  booking_reference: string;
  external_link: string;
  reminder_offsets_minutes: number[];
};

function isTimedMode(mode: TimelineActivityTimeMode): boolean {
  return mode === "AT_TIME" || mode === "TIME_RANGE";
}

function activityAssigneeChoice(activity: TimelineActivity): string {
  if (activity.assignee_scope === "EVERYONE") return "EVERYONE";
  if (activity.assignee) return `USER:${activity.assignee.id}`;
  return "NONE";
}

function initialStateFrom(activity?: TimelineActivity): LocalState {
  if (!activity) {
    return {
      title: "",
      time_mode: "AT_TIME",
      start_time: "",
      end_time: "",
      type_choice: "system:OTHER",
      assignee_choice: "NONE",
      location: { label: "", place: null },
      location_note: "",
      note: "",
      meeting_point: "",
      contact_name: "",
      contact_phone: "",
      booking_reference: "",
      external_link: "",
      reminder_offsets_minutes: [],
    };
  }

  let typeChoice = "system:OTHER";
  if (activity.activity_type?.kind === "SYSTEM") typeChoice = `system:${activity.activity_type.code}`;
  else if (activity.activity_type?.kind === "CUSTOM") typeChoice = `custom:${activity.activity_type.id}`;

  return {
    title: activity.title,
    time_mode: activity.time_mode,
    start_time: activity.start_time?.slice(0, 5) ?? "",
    end_time: activity.end_time?.slice(0, 5) ?? "",
    type_choice: typeChoice,
    assignee_choice: activityAssigneeChoice(activity),
    location: {
      label: activity.location.location_label,
      place: activity.location.place,
    },
    location_note: activity.location.location_note,
    note: activity.note,
    meeting_point: activity.meeting_point,
    contact_name: activity.contact_name,
    contact_phone: activity.contact_phone,
    booking_reference: activity.booking_reference,
    external_link: activity.external_link,
    reminder_offsets_minutes: isTimedMode(activity.time_mode)
      ? activity.reminder_offsets_minutes ?? []
      : [],
  };
}

export function TimelineActivityForm(props: ActivityFormProps) {
  const formKey = props.initial?.id ?? "create";

  return <TimelineActivityFormFields key={formKey} {...props} />;
}

function TimelineActivityFormFields({
  tripId,
  canManageTypes = false,
  refreshing,
  onTypesChanged,
  onBusyChange,
  members,
  systemTypes,
  customTypes,
  initial,
  submitting,
  errorMessage,
  onCancel,
  onDirtyChange,
  onSubmit,
}: ActivityFormProps) {
  const [s, setS] = useState<LocalState>(() => initialStateFrom(initial));
  const [typeBusy, setTypeBusy] = useState(false);
  const handleTypeBusy = useCallback((busy: boolean) => {
    setTypeBusy(busy);
    onBusyChange?.(busy);
  }, [onBusyChange]);
  const [localError, setLocalError] = useState<{ field: RequiredField; message: string } | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const dirtyRef = useRef(false);
  const onDirtyChangeRef = useRef(onDirtyChange);

  useEffect(() => {
    onDirtyChangeRef.current = onDirtyChange;
  }, [onDirtyChange]);

  useEffect(() => {
    dirtyRef.current = false;
    onDirtyChangeRef.current?.(false);
  }, []);

  const isEdit = !!initial;

  const markDirty = useCallback(() => {
    if (dirtyRef.current) return;
    dirtyRef.current = true;
    onDirtyChangeRef.current?.(true);
  }, []);

  const update = useCallback(<K extends keyof LocalState>(key: K, value: LocalState[K]) => {
    markDirty();
    setLocalError(null);
    setS((prev) => ({ ...prev, [key]: value }));
  }, [markDirty]);

  const handleAssigneeChange = useCallback((value: string) => {
    update("assignee_choice", value);
  }, [update]);

  function handleScheduleChange(value: TimelineActivityTimeMode) {
    markDirty();
    setLocalError(null);
    setS((prev) => ({
      ...prev,
      time_mode: value,
      ...(value === "AT_TIME" ? { end_time: "" } : {}),
      ...(!isTimedMode(value)
        ? {
            start_time: "",
            end_time: "",
            reminder_offsets_minutes: [],
          }
        : {}),
    }));
  }

  function handleLocationChange(value: ActivityLocationValue) {
    update("location", value);
  }

  function toggleReminder(value: number) {
    markDirty();
    setLocalError(null);
    setS((prev) => {
      const reminders = new Set(prev.reminder_offsets_minutes);
      if (reminders.has(value)) reminders.delete(value);
      else reminders.add(value);

      return {
        ...prev,
        reminder_offsets_minutes: Array.from(reminders).sort((a, b) => b - a),
      };
    });
  }

  function invalid(field: RequiredField, message: string) {
    setLocalError({ field, message });
    form.current?.querySelector<HTMLElement>(`#activity-${field}`)?.focus();
    return null;
  }

  function fieldProps(field: RequiredField) {
    return {
      id: `activity-${field}`,
      "aria-invalid": localError?.field === field || undefined,
      "aria-describedby": localError?.field === field ? "activity-error" : undefined,
    };
  }

  function correction(field: RequiredField) {
    return localError?.field === field && (
      <p className="text-sm text-destructive" id="activity-error" role="alert">{localError.message}</p>
    );
  }

  function buildPayload(): CreateActivityPayload | null {
    const title = s.title.trim();
    if (!title) return invalid("title", "Title is required.");

    const place = s.location.place;
    const payload: CreateActivityPayload = {
      title,
      time_mode: s.time_mode,
      location_label: s.location.label,
      location_mode: place ? "STRUCTURED" : "MANUAL",
      location_note: s.location_note,
      place,
      note: s.note,
      meeting_point: s.meeting_point,
      contact_name: s.contact_name,
      contact_phone: s.contact_phone,
      booking_reference: s.booking_reference,
      external_link: s.external_link,
      reminder_offsets_minutes: isTimedMode(s.time_mode) ? s.reminder_offsets_minutes : [],
    };

    payload.start_time = null;
    payload.end_time = null;
    if (isTimedMode(s.time_mode)) {
      const start = normalizeActivityTime(s.start_time);
      if (!start) return invalid("start", s.start_time ? "Enter a time from 00:00 to 23:59." : "Start time is required.");
      payload.start_time = `${start}:00`;
      if (s.time_mode === "TIME_RANGE") {
        const end = normalizeActivityTime(s.end_time);
        if (!end) return invalid("end", s.end_time ? "Enter a time from 00:00 to 23:59." : "End time is required.");
        if (end <= start) return invalid("end", "End time must be after start time.");
        payload.end_time = `${end}:00`;
      }
    }

    if (s.type_choice.startsWith("system:")) {
      payload.system_type = s.type_choice.slice("system:".length);
      payload.custom_type_id = null;
    } else if (s.type_choice.startsWith("custom:")) {
      payload.system_type = "";
      payload.custom_type_id = s.type_choice.slice("custom:".length);
    } else {
      return invalid("type", "Activity type is required.");
    }

    if (s.assignee_choice === "EVERYONE") {
      payload.assignee_scope = "EVERYONE";
      payload.assignee_user_id = null;
    } else if (s.assignee_choice.startsWith("USER:")) {
      payload.assignee_scope = "USER";
      payload.assignee_user_id = s.assignee_choice.slice("USER:".length);
    } else {
      payload.assignee_scope = "NONE";
      payload.assignee_user_id = null;
    }
    return payload;
  }

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting || typeBusy || refreshing || event.currentTarget !== event.target) return;
    setLocalError(null);
    const payload = buildPayload();
    if (!payload) return;
    onSubmit(payload);
  }

  const timed = isTimedMode(s.time_mode);
  const range = s.time_mode === "TIME_RANGE";
  const reminders = s.reminder_offsets_minutes.length;

  return (
    <form
      ref={form}
      noValidate
      onSubmit={handleSubmit}
      className="min-w-0 [&_label]:leading-snug [&_[data-slot=input]]:h-11 [&_[data-slot=input]]:rounded-lg [&_[data-slot=input]]:border-foreground/40 [&_[data-slot=input]]:bg-card [&_[data-slot=input]]:shadow-none [&_:is(input,textarea):focus]:border-foreground [&_:is(input,textarea):focus]:ring-0! [&_:is(input,textarea):focus]:outline-none! [&_input[aria-invalid=true]]:border-destructive"
    >
      <div className="space-y-4 px-4 sm:px-6">
        <div className="space-y-1.5">
          <Label htmlFor="activity-title">Title *</Label>
          <Input
            {...fieldProps("title")}
            value={s.title}
            onChange={(event) => update("title", event.target.value)}
            disabled={submitting}
            required
          />
          {correction("title")}
        </div>

        <div className={cn(
          "grid grid-cols-2 gap-3",
          timed && (range ? "sm:grid-cols-[minmax(0,1fr)_7rem_7rem]" : "sm:grid-cols-[minmax(0,1fr)_9rem]"),
        )}>
          <div className={cn("col-span-full min-w-0", timed && "sm:col-span-1")}>
            <ActivitySchedule value={s.time_mode} onChange={handleScheduleChange} disabled={submitting} />
          </div>
          {timed && (
            <div className={range ? "min-w-0" : "col-span-full min-w-0 sm:col-span-1"}>
              <ActivityTimeField
                id="activity-start"
                label="Start time *"
                value={s.start_time}
                onChange={(value) => update("start_time", value)}
                disabled={submitting}
                error={localError?.field === "start" ? localError.message : undefined}
              />
            </div>
          )}
          {range && (
            <ActivityTimeField
              id="activity-end"
              label="End time *"
              value={s.end_time}
              onChange={(value) => update("end_time", value)}
              disabled={submitting}
              error={localError?.field === "end" ? localError.message : undefined}
            />
          )}
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <ActivityLocationField
            id="activity-location"
            value={s.location}
            onChange={handleLocationChange}
            disabled={submitting}
          />
          <div className="space-y-1.5">
            <Label htmlFor="activity-meeting-point">Meeting point</Label>
            <Input
              id="activity-meeting-point"
              value={s.meeting_point}
              onChange={(event) => update("meeting_point", event.target.value)}
              disabled={submitting}
            />
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="min-w-0 space-y-1.5">
            <Label htmlFor="activity-type">Type *</Label>
            <ActivityTypePicker
              id="activity-type"
              value={s.type_choice}
              onChange={(value) => update("type_choice", value)}
              systemTypes={systemTypes}
              customTypes={customTypes}
              tripId={tripId}
              canManage={canManageTypes}
              refreshing={refreshing}
              keepValue={initial?.activity_type?.kind === "CUSTOM" ? `custom:${initial.activity_type.id}` : undefined}
              onTypesChanged={onTypesChanged}
              disabled={submitting}
              invalid={localError?.field === "type"}
              describedBy={localError?.field === "type" ? "activity-error" : undefined}
              onBusyChange={handleTypeBusy}
            />
            {correction("type")}
          </div>
          <div className="min-w-0 space-y-1.5">
            <Label htmlFor="activity-assignee">Assignee</Label>
            <ActivityAssigneePicker
              members={members}
              value={s.assignee_choice}
              onChange={handleAssigneeChange}
              disabled={submitting}
            />
          </div>
        </div>

        <details className="group scroll-mt-4 border-t" onToggle={(event) => {
          const details = event.currentTarget;
          if (details.open) details.scrollIntoView?.({ block: "nearest" });
        }}>
          <summary className="flex min-h-12 cursor-pointer list-none flex-wrap items-center gap-x-2 rounded-sm text-sm font-medium focus-visible:outline-1 [&::-webkit-details-marker]:hidden">
            <ChevronDown aria-hidden className="size-4 group-open:rotate-180 motion-safe:transition-transform" />
            <span>More Details</span>
            <span className="ml-auto text-[0.8125rem] font-normal text-muted-foreground">
              {reminders ? `${reminders} reminder${reminders === 1 ? "" : "s"}` : timed ? "Reminders & notes" : "Notes & contacts"}
            </span>
          </summary>
          <div className="space-y-4 pb-4">
            {timed && (
              <fieldset className="min-w-0">
                <legend className="mb-1.5 text-sm font-medium">Reminders</legend>
                <div className="flex flex-wrap gap-2">
                  {REMINDER_PRESETS.map((preset) => (
                    <button
                      key={preset.value}
                      type="button"
                      onClick={() => toggleReminder(preset.value)}
                      disabled={submitting}
                      aria-pressed={s.reminder_offsets_minutes.includes(preset.value)}
                      className="min-h-11 min-w-11 rounded-lg border px-2 text-sm font-medium hover:bg-muted disabled:opacity-50 aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-primary-foreground sm:px-4"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </fieldset>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="activity-location-note">Location note</Label>
              <Input
                id="activity-location-note"
                value={s.location_note}
                onChange={(event) => update("location_note", event.target.value)}
                disabled={submitting}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="activity-note">Note</Label>
              <Textarea
                id="activity-note"
                className="rounded-lg border-foreground/40 bg-card shadow-none"
                value={s.note}
                onChange={(event) => update("note", event.target.value)}
                disabled={submitting}
                rows={2}
              />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="activity-contact-name">Contact name</Label>
                <Input
                  id="activity-contact-name"
                  value={s.contact_name}
                  onChange={(event) => update("contact_name", event.target.value)}
                  disabled={submitting}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="activity-contact-phone">Contact phone</Label>
                <Input
                  id="activity-contact-phone"
                  type="tel"
                  value={s.contact_phone}
                  onChange={(event) => update("contact_phone", event.target.value)}
                  disabled={submitting}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="activity-booking-reference">Booking reference</Label>
                <Input
                  id="activity-booking-reference"
                  value={s.booking_reference}
                  onChange={(event) => update("booking_reference", event.target.value)}
                  disabled={submitting}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="activity-external-link">External link</Label>
                <Input
                  id="activity-external-link"
                  inputMode="url"
                  value={s.external_link}
                  onChange={(event) => update("external_link", event.target.value)}
                  placeholder="https://…"
                  disabled={submitting}
                />
              </div>
            </div>
          </div>
        </details>
      </div>

      <div className="sticky bottom-0 z-10 space-y-2 border-t bg-background px-4 py-3 sm:px-6">
        {!localError && errorMessage && (
          <p className="text-sm wrap-anywhere text-destructive" role="alert">{errorMessage}</p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="ghost" className="min-h-11 rounded-lg" onClick={onCancel} disabled={submitting || typeBusy}>
            Cancel
          </Button>
          <Button type="submit" className="min-h-11 rounded-lg shadow-none" disabled={submitting || typeBusy || refreshing}>
            {submitting ? "Saving…" : isEdit ? "Save changes" : "Add activity"}
          </Button>
        </div>
      </div>
    </form>
  );
}

// Re-export status for consumer convenience.
export type { TimelineActivityStatus };
