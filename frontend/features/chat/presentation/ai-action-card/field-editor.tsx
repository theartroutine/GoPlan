"use client";

import { useRef, useState } from "react";

import type {
  AIActionDraftMissingField,
} from "@/features/chat/domain/ai-action-drafts";
import { getApiErrorData } from "@/shared/http/api-errors";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Textarea } from "@/shared/ui/textarea";
import {
  TimeRangePicker,
  type TimeRangeValue,
} from "@/shared/ui/time-range-picker";

type Props = {
  fields: AIActionDraftMissingField[];
  pending: boolean;
  tripTimezone?: string;
  currency?: string;
  onDirty: (dirty: boolean) => void;
  onSave: (payload: Record<string, unknown>) => Promise<void>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fieldErrorsFromError(error: unknown): Record<string, string> | null {
  const data = getApiErrorData(error);
  const fe = isRecord(data) ? data.field_errors : null;
  if (!isRecord(fe)) return null;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(fe)) {
    if (typeof v === "string") out[k.split(".")[0]] = v;
  }
  return out;
}

function payloadFieldNames(field: AIActionDraftMissingField): string[] {
  if (field.type === "time_range") {
    const pair = field.constraints?.pair;
    if (
      Array.isArray(pair) &&
      pair.length === 2 &&
      pair.every((name) => typeof name === "string")
    ) {
      return pair;
    }
    return ["start_time", "end_time"];
  }
  if (field.type === "target") return [];
  return [field.name];
}

export function FieldEditor({ fields, pending, tripTimezone, currency, onDirty, onSave }: Props) {
  const [values, setValues] = useState<Record<string, unknown>>({});
  const valuesRef = useRef<Record<string, unknown>>({});
  const [rangeError, setRangeError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string | null>>(
    {},
  );

  const editableFields = fields.filter((f) => f.type !== "target" && (f.type !== "select" || f.options?.length));
  const dirty = Object.values(values).some(Boolean);
  const hasInput = Object.values(values).some((value) => typeof value === "string" && value.trim());
  const [reset, setReset] = useState(0);
  const allowedPayloadNames = new Set(editableFields.flatMap(payloadFieldNames));
  const editableFieldByPayloadName = new Map<string, AIActionDraftMissingField>();
  for (const field of editableFields) {
    for (const name of payloadFieldNames(field)) {
      editableFieldByPayloadName.set(name, field);
    }
  }
  const formError = Object.entries(fieldErrors).find(
    ([name, error]) => !allowedPayloadNames.has(name) && error,
  )?.[1];
  const titleLimit = fields.find((field) => field.name === "title")?.constraints?.max_length;
  const titleTooLong = typeof titleLimit === "number" &&
    Array.from(String(values.title ?? "").trim()).length > titleLimit;
  const hasInlineError = titleTooLong || !!rangeError || Object.entries(fieldErrors).some(
    ([name, error]) => allowedPayloadNames.has(name) && Boolean(error),
  );

  function setField(name: string, value: unknown) {
    valuesRef.current = { ...valuesRef.current, [name]: value };
    setValues(valuesRef.current);
    onDirty(Object.values(valuesRef.current).some(Boolean));
    setFieldErrors((prev) => {
      const next = { ...prev };
      for (const key of Object.keys(next)) {
        if (!allowedPayloadNames.has(key)) delete next[key];
      }
      if (name === "start_time" || name === "end_time") {
        delete next.start_time;
        delete next.end_time;
      }
      delete next[name];
      return next;
    });
  }

  function setError(name: string, error: string | null) {
    setFieldErrors((prev) => {
      if (prev[name] === error) return prev;
      return { ...prev, [name]: error };
    });
  }

  async function handleSubmit() {
    if (pending || hasInlineError) return;

    // Strip empty string values; they signal "not filled".
    const payload: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(valuesRef.current)) {
      if (!allowedPayloadNames.has(k)) continue;
      if (typeof v === "string" && v.trim() === "") continue;
      if (v === null || v === undefined) continue;
      const field = editableFieldByPayloadName.get(k);
      if (field?.type === "json" && typeof v === "string") {
        try {
          payload[k] = JSON.parse(v);
        } catch {
          setError(k, "Enter valid JSON.");
          return;
        }
      } else {
        payload[k] = v;
      }
    }
    if (Object.keys(payload).length === 0) return;
    try {
      await onSave(payload);
      setFieldErrors({});
      valuesRef.current = {};
      setValues({});
    } catch (err: unknown) {
      const fe = fieldErrorsFromError(err);
      if (fe) {
        for (const [k, v] of Object.entries(fe)) setError(k, v);
      }
    }
  }

  function renderField(field: AIActionDraftMissingField) {
    if (!editableFields.includes(field)) {
      return (
        <div key={field.name} className="block space-y-1 text-xs">
          <span className="font-medium text-muted-foreground">{field.label}</span>
          <p className="rounded-md border border-border bg-muted/40 px-3 py-2 text-muted-foreground">
            Ask GoPlanAI to clarify the target or suggest another option.
          </p>
        </div>
      );
    }

    if (field.type === "time_range") {
      const c = field.constraints ?? {};
      const sectionIndex = typeof c.section_index === "number" ? c.section_index : 1;
      const sectionDate = typeof c.section_date === "string" ? c.section_date : "";
      const tz = tripTimezone ?? "UTC";
      const v: TimeRangeValue = {
        start: typeof values.start_time === "string" ? values.start_time : null,
        end: typeof values.end_time === "string" ? values.end_time : null,
      };
      return (
        <div key={field.name} className="space-y-1 [&_button]:border [&_button]:border-border any-pointer-coarse:[&_button]:min-h-11 any-pointer-coarse:[&_input]:min-h-11 dark:[&_input]:scheme-dark">
          <span className="block text-xs font-medium text-muted-foreground">
            {field.label}
          </span>
          <TimeRangePicker
            key={reset}
            sectionIndex={sectionIndex}
            sectionDate={sectionDate}
            tripTimezone={tz}
            value={v}
            presets={field.presets ?? []}
            disabled={pending}
            onChange={(next) => {
              setField("start_time", next.start);
              setField("end_time", next.end);
            }}
            onError={setRangeError}
          />
          {fieldErrors.start_time || fieldErrors.end_time ? (
            <span role="alert" className="text-xs text-destructive">
              {fieldErrors.start_time ?? fieldErrors.end_time}
            </span>
          ) : null}
        </div>
      );
    }

    if (field.type === "select" && field.options?.length) {
      return (
        <label key={field.name} className="block space-y-1 text-xs">
          <span className="font-medium text-muted-foreground">{field.label}</span>
          <select
            aria-invalid={!!fieldErrors[field.name]}
            aria-label={field.label}
            disabled={pending}
            value={String(values[field.name] ?? "")}
            onChange={(e) => setField(field.name, e.target.value)}
            className="h-10 min-w-0 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <option value="">Select...</option>
            {field.options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
          {fieldErrors[field.name] ? (
            <span role="alert" className="text-xs text-destructive">{fieldErrors[field.name]}</span>
          ) : null}
        </label>
      );
    }

    if (field.type === "json") {
      return (
        <label key={field.name} className="block space-y-1 text-xs">
          <span className="font-medium text-muted-foreground">{field.label}</span>
          <Textarea
            aria-invalid={!!fieldErrors[field.name]}
            aria-label={field.label}
            disabled={pending}
            value={String(values[field.name] ?? "")}
            onChange={(e) => setField(field.name, e.target.value)}
            className={fieldErrors[field.name] ? "border-destructive" : undefined}
          />
          {fieldErrors[field.name] ? (
            <span role="alert" className="text-xs text-destructive">{fieldErrors[field.name]}</span>
          ) : null}
        </label>
      );
    }

    const error = field.name === "title" && titleTooLong
      ? `Use up to ${titleLimit} characters for the title.`
      : fieldErrors[field.name];
    const isTime = field.type === "time" || ["start_time", "end_time"].includes(field.name);
    const type = isTime ? "time" : field.type === "date" ? "date" : "text";
    return (
      <label key={field.name} className="block space-y-1 text-xs">
        <span className="font-medium text-muted-foreground">
          {field.label}{field.type === "money" && currency ? " · " + currency : ""}
        </span>
        <Input
          aria-invalid={!!error}
          aria-label={field.label}
          type={type}
          inputMode={field.type === "money" ? "decimal" : undefined}
          disabled={pending}
          value={String(values[field.name] ?? "")}
          onChange={(e) => setField(field.name, e.target.value)}
          className={error ? "border-destructive" : undefined}
        />
        {error && <span role="alert" className="text-xs text-destructive">{error}</span>}
      </label>
    );
  }

  return (
    <div className="space-y-3">
      {formError && <p role="alert" className="text-xs text-destructive">{formError} Review the details or ask GoPlanAI for a new draft.</p>}
      {fields.map((field) => renderField(field))}
      {editableFields.length > 0 ? (
        <div className="flex flex-wrap justify-end gap-2">
          {dirty && (
            <Button type="button" size="sm" variant="outline" disabled={pending}
              className="any-pointer-coarse:min-h-11"
              onClick={() => {
                valuesRef.current = {};
                setValues({});
                setFieldErrors({});
                setReset((value) => value + 1);
                onDirty(false);
              }}>
              Discard edits
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            onClick={handleSubmit}
            className="any-pointer-coarse:min-h-11"
            disabled={pending || hasInlineError || !hasInput}
          >
            Save info
          </Button>
        </div>
      ) : null}
    </div>
  );
}
