"use client";

import { Pencil } from "lucide-react";
import { useId, useRef, useState } from "react";

import { TRIP_DESCRIPTION_MAX_LENGTH, isTripDescriptionTooLong } from "@/features/trips/domain/trip-description";
import { canManageTrip } from "@/features/trips/domain/trip-permissions";
import { bffUpdateTrip } from "@/features/trips/infrastructure/trips-api";
import { getApiErrorCode, getApiErrorStatus } from "@/shared/http/api-errors";
import { Button } from "@/shared/ui/button";
import { Textarea } from "@/shared/ui/textarea";
import { useTripContext } from "./trip-context";

type Props = {
  canEdit: boolean;
  tripId: string;
  description: string | null | undefined;
};

const bodyClass = "col-span-full max-w-prose text-[0.9375rem] leading-relaxed whitespace-pre-line wrap-anywhere";
const emptyClass = "col-span-full text-sm italic text-muted-foreground";

function EditableDescription({ tripId, description, revision }: {
  tripId: string;
  description: string;
  revision: string;
}) {
  const { refresh } = useTripContext();
  const id = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const restoreFocus = useRef(false);
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);
  // Keep the confirmed PATCH result visible until the next trip revision arrives.
  const [saved, setSaved] = useState<{ revision: string; text: string } | null>(null);
  const text = saved && saved.revision === revision ? saved.text : description;

  function close() {
    restoreFocus.current = true;
    setDraft(null);
    setError(null);
  }

  async function save() {
    if (draft === null || saving || denied || isTripDescriptionTooLong(draft)) return;
    const next = draft.trim();
    if (next === text) return close();
    setSaving(true);
    setError(null);
    try {
      const { trip } = await bffUpdateTrip(tripId, { description: next });
      if (!field.current) return;
      setSaved({ revision, text: trip.description });
      close();
      void refresh({ background: true });
    } catch (cause) {
      if (!field.current) return;
      const status = getApiErrorStatus(cause);
      if (status === 401 || status === 403 || status === 404 || getApiErrorCode(cause) === "TRIP_TERMINAL") {
        setDraft(null);
        setDenied(true);
        void refresh();
        return;
      }
      setError("Couldn’t save the description. Try again.");
      field.current.focus();
    } finally {
      setSaving(false);
    }
  }

  if (denied) return <p role="alert" className="col-span-full text-sm text-destructive">This trip is no longer available to edit.</p>;

  if (draft === null) {
    return (
      <button
        ref={(button) => {
          if (button && restoreFocus.current) {
            restoreFocus.current = false;
            button.focus({ preventScroll: true });
          }
        }}
        type="button"
        aria-label={text ? "Edit description" : "Add a description"}
        aria-describedby={text ? id : undefined}
        className="group col-span-full row-span-2 row-start-1 grid min-h-11 min-w-0 grid-cols-subgrid grid-rows-subgrid rounded-md text-left focus-visible:outline-none!"
        onClick={() => setDraft(text)}
      >
        <Pencil aria-hidden="true" className="col-start-2 row-start-1 size-4 self-center rounded-xs text-muted-foreground group-hover:text-foreground group-focus-visible:outline-2 group-focus-visible:outline-offset-4 group-focus-visible:outline-foreground" />
        <span id={id} className={text ? bodyClass : emptyClass}>{text || "Not set yet"}</span>
      </button>
    );
  }

  return (
    <form
      className="col-span-full mt-1 min-w-0 rounded-lg border border-border bg-card has-[textarea:focus]:border-foreground/70"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
      onKeyDown={(event) => {
        if (saving || event.nativeEvent.isComposing) return;
        if (event.key === "Escape") {
          event.preventDefault();
          close();
        } else if (event.target === field.current && event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          void save();
        }
      }}
    >
      <Textarea
        ref={field}
        autoFocus
        aria-label="Description"
        aria-describedby={error ? `${id}-count ${id}-error` : `${id}-count`}
        placeholder="Add a description"
        className="min-h-16 resize-none rounded-none border-0 py-2.5 leading-relaxed shadow-none focus-visible:ring-0 focus-visible:outline-none! md:text-[0.9375rem] dark:bg-transparent"
        rows={2}
        maxLength={TRIP_DESCRIPTION_MAX_LENGTH}
        value={draft}
        readOnly={saving}
        onChange={(event) => {
          setDraft(event.currentTarget.value);
          setError(null);
        }}
      />
      {error && <p role="alert" id={`${id}-error`} className="px-3 pb-2 text-sm text-destructive">{error}</p>}
      <div className="flex flex-wrap items-center justify-end gap-1 border-t py-1.5 pr-1.5 pl-3">
        <span id={`${id}-count`} className="mr-auto text-xs text-muted-foreground tabular-nums">
          {draft.length}/{TRIP_DESCRIPTION_MAX_LENGTH}
        </span>
        <Button type="button" size="sm" variant="ghost" className="any-pointer-coarse:min-h-11" disabled={saving} onClick={close}>Cancel</Button>
        <Button type="submit" size="sm" className="any-pointer-coarse:min-h-11" disabled={saving || isTripDescriptionTooLong(draft)}>
          {saving ? "Saving…" : "Save"}
        </Button>
      </div>
    </form>
  );
}

export function OverviewDescriptionCard({ canEdit, tripId, description }: Props) {
  const { data } = useTripContext();
  if (data?.trip.id !== tripId || data.my_membership.status !== "ACTIVE") return null;
  const text = description?.trim() ?? "";

  return (
    <section className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1">
      <h2 className="pointer-events-none relative col-start-1 row-start-1 text-base font-semibold">About</h2>
      {canEdit && canManageTrip(data.my_membership.role, data.trip.status) ? (
        <EditableDescription key={tripId} tripId={tripId} description={text} revision={data.trip.updated_at} />
      ) : (
        <p className={text ? bodyClass : emptyClass}>{text || "Not set yet"}</p>
      )}
    </section>
  );
}
