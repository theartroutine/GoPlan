"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import { formatDateOnly, getInclusiveDateOnlySpan } from "@/features/trips/domain/date-only";
import type { TimelineSection } from "@/features/trips/domain/types";
import { Button } from "@/shared/ui/button";
import { DatePicker } from "@/shared/ui/date-picker";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";

type Props = {
  /** When initial is set, this acts as a patch form. */
  initial?: TimelineSection;
  initialDate?: string;
  tripStart?: string;
  tripEnd?: string;
  submitting?: boolean;
  errorMessage?: string | null;
  unavailableSectionDates?: string[];
  onCancel: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  onSubmit: (payload: { label: string; section_date?: string }) => void;
};

function suggestedName(date: string, start?: string, end?: string) {
  if (!date) return "Based on the date";
  if (start && end && date >= start && date <= end) {
    return `Day ${getInclusiveDateOnlySpan(start, date)}`;
  }
  return formatDateOnly(date, { weekday: "long", month: "short", day: "numeric" });
}

export function TimelineSectionForm(props: Props) {
  const formKey = props.initial?.id ?? "create";

  return <TimelineSectionFormFields key={formKey} {...props} />;
}

function TimelineSectionFormFields({
  initial,
  initialDate,
  tripStart,
  tripEnd,
  submitting,
  errorMessage,
  unavailableSectionDates = [],
  onCancel,
  onDirtyChange,
  onSubmit,
}: Props) {
  const [label, setLabel] = useState(initial?.label ?? "");
  const [sectionDate, setSectionDate] = useState(initial?.section_date ?? initialDate ?? "");
  const [attempted, setAttempted] = useState(false);
  const dirtyRef = useRef(false);
  const onDirtyChangeRef = useRef(onDirtyChange);
  const unavailableDates = useMemo(
    () => unavailableSectionDates.filter((date) => date !== initial?.section_date),
    [initial?.section_date, unavailableSectionDates],
  );
  const unavailableDateSet = useMemo(() => new Set(unavailableDates), [unavailableDates]);
  const isSelectedDateUnavailable = Boolean(sectionDate && unavailableDateSet.has(sectionDate));
  const defaultName = initial?.label || suggestedName(sectionDate, tripStart, tripEnd);
  const dateError = isSelectedDateUnavailable
    ? "This date already has a timeline day."
    : attempted && !sectionDate ? "Choose a date for this day." : null;

  useEffect(() => {
    onDirtyChangeRef.current = onDirtyChange;
  }, [onDirtyChange]);

  useEffect(() => {
    dirtyRef.current = false;
    onDirtyChangeRef.current?.(false);
  }, []);

  function markDirty() {
    if (dirtyRef.current) return;
    dirtyRef.current = true;
    onDirtyChangeRef.current?.(true);
  }

  function handleLabelChange(value: string) {
    markDirty();
    setLabel(value);
  }

  function handleDateChange(value: string) {
    markDirty();
    setSectionDate(value);
  }

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (submitting) return;
    setAttempted(true);
    if (!sectionDate || isSelectedDateUnavailable) {
      e.currentTarget.querySelector<HTMLElement>("#section-date")?.focus();
      return;
    }
    const name = label.trim() || defaultName;
    onSubmit(initial?.section_date === sectionDate ? { label: name } : { label: name, section_date: sectionDate });
  }

  return (
    <form noValidate onSubmit={handleSubmit} className="min-w-0 space-y-4">
      <div className="space-y-2 [&>button]:h-auto [&>button]:min-h-11 [&>button]:rounded-lg [&>button]:border-foreground/45 [&>button]:bg-transparent [&>button]:whitespace-normal [&>button]:shadow-none [&>button]:hover:bg-muted [&>button]:focus-visible:outline-none! [&>button]:focus-visible:border-foreground [&>button]:focus-visible:ring-0 [&>button[aria-invalid=true]]:border-destructive!">
        <Label htmlFor="section-date">Date *</Label>
        <DatePicker
          id="section-date"
          value={sectionDate}
          onChange={(date) => handleDateChange(date ?? "")}
          placeholder="Pick a date"
          disabled={submitting}
          disabledDates={unavailableDates}
          errorId={dateError ? "section-date-error" : undefined}
        />
        {dateError && <p role="alert" id="section-date-error" className="text-sm text-destructive">{dateError}</p>}
      </div>
      <div className="space-y-2">
        <div className="flex items-baseline justify-between gap-2">
          <Label htmlFor="section-label">Day name</Label>
          <span className="text-[0.8125rem] text-muted-foreground">Optional</span>
        </div>
        <Input
          id="section-label"
          className="h-11 rounded-lg border-foreground/45 shadow-none focus-visible:border-foreground focus-visible:ring-0 focus-visible:outline-none!"
          value={label}
          placeholder={defaultName}
          maxLength={120}
          onChange={(e) => handleLabelChange(e.target.value)}
          disabled={submitting}
        />
      </div>
      {!dateError && errorMessage && <p role="alert" className="text-sm text-destructive">{errorMessage}</p>}
      <div className="flex flex-wrap justify-end gap-2 pt-1">
        <Button type="button" variant="ghost" className="min-h-11" onClick={onCancel} disabled={submitting}>
          Cancel
        </Button>
        <Button type="submit" className="min-h-11" disabled={submitting || isSelectedDateUnavailable}>
          {submitting ? "Saving…" : initial ? "Save day" : "Add day"}
        </Button>
      </div>
    </form>
  );
}
