"use client";

import type { AIActionDisplay } from "@/features/chat/domain/ai-action-drafts";

import type { CardProps } from "../display-types";

type ActivityChip = NonNullable<AIActionDisplay["chips"]>[number];
type ActivityMeta = NonNullable<AIActionDisplay["meta"]>[number];

const ASSIGNEE_LABELS: Record<string, string> = {
  GROUP: "Whole group",
  EVERYONE: "Whole group",
  USER: "Assigned member",
  NONE: "Unassigned",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringValue(source: Record<string, unknown>, key: string): string | null {
  const value = source[key];
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length ? trimmed : null;
}

function trimmedText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function formatClock(value: string): string {
  const timePart = value.includes("T") ? value.split("T")[1] : value;
  const [hour, minute] = timePart.split(":");
  if (!hour || !minute) return value;
  return `${hour.padStart(2, "0")}:${minute.padStart(2, "0")}`;
}

function timeLabel(preview: Record<string, unknown>): string | null {
  const start = stringValue(preview, "start_time");
  const end = stringValue(preview, "end_time");
  if (start) {
    const startLabel = formatClock(start);
    return end ? `${startLabel} – ${formatClock(end)}` : startLabel;
  }
  const timeMode = stringValue(preview, "time_mode");
  if (timeMode === "ALL_DAY") return "All day";
  if (timeMode === "FLEXIBLE") return "Flexible";
  return null;
}

function locationLabel(preview: Record<string, unknown>): string | null {
  const direct = stringValue(preview, "location_label");
  if (direct) return direct;
  const place = preview.place;
  if (!isRecord(place)) return null;
  return stringValue(place, "title") ?? stringValue(place, "address");
}

function appendChip(chips: ActivityChip[], chip: ActivityChip): void {
  if (chips.some((item) => item.label === chip.label)) return;
  chips.push(chip);
}

function appendMeta(meta: ActivityMeta[], label: string, value: string | null): void {
  if (!value || meta.some((item) => item.label === label)) return;
  meta.push({ label, value });
}

function buildPreviewChips(preview: Record<string, unknown>): ActivityChip[] {
  const chips: ActivityChip[] = [];
  const schedule = timeLabel(preview);
  if (schedule) chips.push({ icon: "clock", label: schedule });

  const location = locationLabel(preview);
  if (location) chips.push({ icon: "map-pin", label: location });

  const assigneeScope = stringValue(preview, "assignee_scope");
  const assignee = assigneeScope ? ASSIGNEE_LABELS[assigneeScope] : null;
  if (assignee) chips.push({ icon: "users", label: assignee });

  return chips;
}

function buildPreviewMeta(preview: Record<string, unknown>): ActivityMeta[] {
  const meta: ActivityMeta[] = [];
  appendMeta(meta, "Meeting point", stringValue(preview, "meeting_point"));
  appendMeta(meta, "Location note", stringValue(preview, "location_note"));
  appendMeta(meta, "Note", stringValue(preview, "note"));

  const contactName = stringValue(preview, "contact_name");
  const contactPhone = stringValue(preview, "contact_phone");
  if (contactName && contactPhone) {
    appendMeta(meta, "Contact", `${contactName} · ${contactPhone}`);
  } else {
    appendMeta(meta, "Contact", contactName);
    appendMeta(meta, "Contact phone", contactPhone);
  }

  appendMeta(meta, "Booking", stringValue(preview, "booking_reference"));
  appendMeta(meta, "Link", stringValue(preview, "external_link"));
  return meta;
}

export function activityDisplay(draft: CardProps["draft"]): AIActionDisplay {
  const preview = draft.preview;
  const display = draft.display;
  const previewTitle = stringValue(preview, "title");
  const chips = Array.isArray(display.chips) ? [...display.chips] : [];
  const meta = Array.isArray(display.meta) ? [...display.meta] : [];

  for (const chip of buildPreviewChips(preview)) {
    if (!chips.some((item) => item.icon === chip.icon)) appendChip(chips, chip);
  }
  for (const item of buildPreviewMeta(preview)) {
    appendMeta(meta, item.label, item.value);
  }

  const displayTitle = trimmedText(display.title);
  return {
    ...display,
    icon: display.icon ?? "activity",
    tone: display.tone ?? "neutral",
    title: displayTitle || previewTitle || "Activity",
    chips: chips.filter((chip) => !meta.some((row) =>
      (chip.icon === "clock" && row.label === "Time") ||
      (chip.icon === "users" && row.label === "Assignee") ||
      (chip.icon === "map-pin" && row.label === "Location"),
    )),
    meta: meta.length ? meta : undefined,
  };
}
