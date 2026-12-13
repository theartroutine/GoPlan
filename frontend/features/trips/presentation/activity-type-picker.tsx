"use client";

import {
  ArrowLeft, Bed, Bus, Camera, Check, ChevronDown, Ellipsis, KeyRound,
  Plus, Search, ShoppingBag, Smile, Tag, Utensils, type LucideIcon,
} from "lucide-react";
import { useRef, useState, type KeyboardEvent } from "react";

import type { TimelineCustomTypeMeta, TimelineSystemTypeMeta } from "@/features/trips/domain/types";
import {
  bffCreateTimelineCustomType,
  bffDeleteTimelineCustomType,
  bffPatchTimelineCustomType,
} from "@/features/trips/infrastructure/trips-api";
import { extractApiErrorMessage, getApiErrorData } from "@/shared/http/api-errors";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";
import { useTripWriteAccessCheck } from "./trip-previews";

type Props = {
  id: string;
  value: string;
  onChange: (value: string) => void;
  systemTypes: TimelineSystemTypeMeta[];
  customTypes: TimelineCustomTypeMeta[];
  tripId?: string;
  canManage: boolean;
  onTypesChanged?: () => void;
  disabled?: boolean;
  refreshing?: boolean;
  keepValue?: string;
  invalid?: boolean;
  describedBy?: string;
  onBusyChange?: (busy: boolean) => void;
};

const icons: Record<string, LucideIcon> = {
  bus: Bus, bed: Bed, utensils: Utensils, camera: Camera, "shopping-bag": ShoppingBag, key: KeyRound, smile: Smile,
};
const inputStyle = "h-11 rounded-lg border-foreground/40 bg-card shadow-none focus-visible:border-foreground focus-visible:outline-none! focus-visible:ring-0";
const rowStyle = "flex min-h-11 min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-muted focus-visible:-outline-offset-2 aria-pressed:bg-muted disabled:text-muted-foreground";

// Match the Unicode slug used for per-trip uniqueness, including paused types.
function nameKey(value: string) {
  return value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}_\s-]/gu, "")
    .replace(/[\s-]+/g, "-").replace(/^[-_]+|[-_]+$/g, "");
}

type Option = { value: string; label: string; icon: string; custom?: TimelineCustomTypeMeta };

function TypeLabel({ option, compact }: { option: Option; compact?: boolean }) {
  const Icon = Object.hasOwn(icons, option.icon) ? icons[option.icon] : Tag;
  return (
    <>
      <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className={compact ? "min-w-0 truncate" : "min-w-0 wrap-anywhere"}>{option.label}</span>
      {option.custom?.is_active === false && <span className="text-xs text-muted-foreground">Paused</span>}
    </>
  );
}

export function ActivityTypePicker(props: Props) {
  return <Picker key={props.tripId} {...props} />;
}

function Picker({
  id, value, onChange, systemTypes, customTypes, tripId, canManage, onTypesChanged,
  disabled, refreshing, keepValue, invalid, describedBy, onBusyChange,
}: Props) {
  const checkAccess = useTripWriteAccessCheck();
  const trigger = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const pending = useRef(false);
  const [open, setOpen] = useState(false);
  const [side, setSide] = useState<"top" | "bottom">("bottom");
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [edit, setEdit] = useState<TimelineCustomTypeMeta | null>(null);
  const [rename, setRename] = useState("");
  const [deleting, setDeleting] = useState(false);
  // Use the returned row immediately, only until the next authorized timeline read.
  const [saved, setSaved] = useState<{ source: TimelineCustomTypeMeta[]; rows: TimelineCustomTypeMeta[] } | null>(null);
  const custom = saved?.source === customTypes ? saved.rows : customTypes;
  const manage = !!tripId && canManage;
  const locked = !!(disabled || busy || refreshing);
  const target = manage && edit ? custom.find((row) =>
    row.id === edit.id && row.name === edit.name && row.is_active === edit.is_active) : undefined;
  const options: Option[] = [
    ...systemTypes.map((type) => ({ value: `system:${type.code}`, label: type.label, icon: type.icon_key })),
    ...custom.map((type) => ({ value: `custom:${type.id}`, label: type.name, icon: type.icon_key, custom: type })),
  ];
  const selected = options.find((row) => row.value === value);
  const searchKey = nameKey(query);
  const matches = options.filter((row) =>
    (row.custom?.is_active !== false || manage || row.value === value || row.value === keepValue) &&
    (row.label.toLowerCase().includes(query.trim().toLowerCase()) ||
      searchKey && (row.custom?.normalized_name ?? nameKey(row.label)).includes(searchKey)));
  const name = (target ? rename : query).trim();
  const key = nameKey(name);
  const duplicate = options.some((row) => (!target || row.custom?.id !== target.id)
    && (row.custom?.normalized_name ?? nameKey(row.label)) === key);
  const valid = !!key && !duplicate && [...name].length <= 40;

  function reset() {
    setEdit(null);
    setDeleting(false);
    setError("");
    setQuery("");
  }

  function changeOpen(next: boolean) {
    if (pending.current || (next && disabled)) return;
    if (next && trigger.current) {
      // Pick the side once so filtering the list never moves the search field.
      const rect = trigger.current.getBoundingClientRect();
      const viewport = window.visualViewport;
      const midpoint = (viewport?.offsetTop ?? 0) + (viewport?.height ?? window.innerHeight) / 2;
      setSide(rect.top + rect.height / 2 > midpoint ? "top" : "bottom");
    }
    reset();
    setOpen(next);
  }

  function select(choice: string) {
    if (locked) return;
    onChange(choice);
    changeOpen(false);
  }

  async function save(action: "create" | "rename" | "toggle" | "delete") {
    if (!tripId || !manage || locked || pending.current) return;
    if (action !== "create" && !target) return;
    if ((action === "create" || action === "rename") && !valid) return;
    pending.current = true;
    setBusy(true);
    onBusyChange?.(true);
    setError("");
    try {
      let updated: TimelineCustomTypeMeta | null;
      if (!target) {
        updated = (await bffCreateTimelineCustomType(tripId, { name })).custom_type;
      } else if (action === "delete") {
        await bffDeleteTimelineCustomType(tripId, target.id);
        updated = null;
      } else {
        const patch = action === "rename" ? { name } : { is_active: !target.is_active };
        updated = (await bffPatchTimelineCustomType(tripId, target.id, patch)).custom_type;
      }
      if (!trigger.current) return;
      const rows = custom.filter((row) => row.id !== target?.id);
      setSaved({ source: customTypes, rows: updated ? [...rows, updated] : rows });
      if (!target && updated) onChange(`custom:${updated.id}`);
      if (target && value === `custom:${target.id}` && (!updated || action === "toggle" && !updated.is_active && value !== keepValue)) {
        onChange("");
      }
      reset();
      setOpen(false);
      onTypesChanged?.();
    } catch (cause) {
      if (!trigger.current) return;
      checkAccess(cause, "role");
      setError(extractApiErrorMessage(getApiErrorData(cause)) ?? "Could not save the type. Check your connection and try again.");
      setDeleting(false);
      field.current?.focus();
    } finally {
      pending.current = false;
      setBusy(false);
      if (trigger.current) onBusyChange?.(false);
    }
  }

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    const searching = event.target === field.current;
    if (searching && event.key === "Enter") {
      event.preventDefault();
      if (target && valid && name !== target.name) void save("rename");
      else if (!target && matches.length === 1 && (matches[0].custom?.is_active !== false || matches[0].value === keepValue)) {
        select(matches[0].value);
      } else if (!target && !matches.length && manage && valid) {
        void save("create");
      }
      return;
    }
    if (target || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("[data-choice]:enabled"));
    const index = items.findIndex((element) => element === document.activeElement);
    const next = event.key === "ArrowDown" ? index + 1 : searching ? items.length - 1 : index - 1;
    (items[next] ?? field.current)?.focus();
  }

  const nameError = !!name && manage && !valid && !deleting && (!duplicate || !!target || !matches.length);
  const search = (
    <div className="relative z-10 shrink-0 bg-card p-1">
      <Search aria-hidden className="pointer-events-none absolute top-4 left-4 size-4 text-muted-foreground" />
      <Input ref={field} aria-label="Search types" placeholder={manage ? "Search or create a type" : "Search types"}
        className={inputStyle + " pl-9"} value={query} readOnly={busy}
        aria-invalid={nameError || undefined} aria-describedby={nameError ? id + "-hint" : undefined}
        onChange={(event) => { setQuery(event.target.value); setError(""); }} />
    </div>
  );

  return (
    <Popover open={open} onOpenChange={changeOpen} modal>
      <PopoverTrigger ref={trigger} id={id} type="button" disabled={disabled}
        aria-invalid={invalid || undefined} aria-describedby={describedBy ?? id + "-value"}
        className="flex h-11 w-full min-w-0 items-center gap-2 rounded-lg border border-foreground/40 bg-card px-3 text-sm shadow-none hover:border-foreground/70 focus-visible:border-foreground focus-visible:outline-none! disabled:opacity-50 aria-invalid:border-destructive"
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") { event.preventDefault(); changeOpen(true); }
        }}>
        <span id={id + "-value"} className="flex min-w-0 items-center gap-2">
          {selected ? <TypeLabel option={selected} compact /> : <span className="truncate text-muted-foreground">Choose type</span>}
        </span>
        <ChevronDown aria-hidden className="ml-auto size-4 shrink-0 text-muted-foreground" />
      </PopoverTrigger>
      <PopoverContent aria-label="Activity types" data-activity-type-picker side={side} align="start" collisionPadding={12}
        tabIndex={-1}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          const focus = window.matchMedia?.("(pointer: coarse)").matches
            ? field.current?.closest<HTMLElement>("[data-activity-type-picker]") : field.current;
          focus?.focus({ preventScroll: true });
        }}
        onKeyDown={navigate}
        onEscapeKeyDown={(event) => { if (pending.current || event.isComposing) event.preventDefault(); }}
        className="flex flex-col max-h-[min(27rem,var(--radix-popover-content-available-height))] w-[max(18rem,var(--radix-popover-trigger-width))] max-w-[calc(100vw-24px)] overflow-y-auto overscroll-contain rounded-xl bg-card p-1.5 text-sm motion-reduce:animate-none">
        {target ? (
          <div className="space-y-2 p-1">
            {deleting ? (
              <div role="alertdialog" aria-labelledby={id + "-delete"} aria-describedby={id + "-warning"}>
                <p id={id + "-delete"} className="font-semibold">Delete custom type?</p>
                <p id={id + "-warning"} className="mt-1 text-muted-foreground wrap-anywhere">Permanently delete “{target.name}” from this trip?</p>
                <div className="mt-3 flex flex-wrap justify-end gap-2">
                  <Button autoFocus type="button" className="min-h-11" variant="ghost" disabled={busy} onClick={() => setDeleting(false)}>Cancel</Button>
                  <Button type="button" className="min-h-11" variant="destructive" disabled={locked} onClick={() => void save("delete")}>Delete type</Button>
                </div>
              </div>
            ) : (
              <>
                <button type="button" disabled={busy} className="flex min-h-11 items-center gap-2 font-medium" onClick={reset}>
                  <ArrowLeft aria-hidden className="size-4" />Back to types
                </button>
                <Input ref={field} autoFocus aria-label="Type name" className={inputStyle} readOnly={busy}
                  aria-invalid={nameError || undefined} aria-describedby={nameError ? id + "-hint" : undefined}
                  value={rename} onChange={(event) => { setRename(event.target.value); setError(""); }} />
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <Button variant="ghost" type="button" className="min-h-11 px-2" disabled={locked || !valid || name === target.name}
                    onClick={() => void save("rename")}>Rename</Button>
                  <Button variant="ghost" type="button" className="min-h-11 px-2" disabled={locked}
                    onClick={() => void save("toggle")}>{target.is_active ? "Pause" : "Resume"}</Button>
                  <Button variant="ghost" type="button" className="min-h-11 px-2 text-destructive" disabled={locked}
                    onClick={() => { setError(""); setDeleting(true); }}>Delete</Button>
                </div>
              </>
            )}
          </div>
        ) : (
          <>
            {side === "bottom" && search}
            <div className="min-h-0 overflow-y-auto overscroll-contain">
              {matches.map((row) => (
                <div key={row.value} className="flex min-w-0 items-center">
                  <button data-choice type="button" disabled={locked || (row.custom?.is_active === false && row.value !== keepValue)}
                    className={rowStyle} aria-pressed={value === row.value} onClick={() => select(row.value)}>
                    <TypeLabel option={row} />
                    {value === row.value && <Check aria-hidden className="ml-auto size-4 shrink-0" />}
                  </button>
                  {manage && row.custom && (
                    <button type="button" aria-label={`Options for ${row.label}`} disabled={locked}
                      className="grid size-11 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-muted focus-visible:-outline-offset-2"
                      onClick={() => { setEdit(row.custom ?? null); setRename(row.label); setError(""); }}>
                      <Ellipsis aria-hidden className="size-4" />
                    </button>
                  )}
                </div>
              ))}
              {manage && name && valid ? (
                <button data-choice type="button" disabled={locked} className={rowStyle + " w-full font-medium"}
                  onClick={() => void save("create")}>
                  <Plus aria-hidden className="size-4 shrink-0" /><span className="wrap-anywhere">Create “{name}”</span>
                </button>
              ) : !matches.length && <p className="p-3 text-muted-foreground">No matching types.</p>}
            </div>
            {side === "top" && search}
          </>
        )}
        {nameError && (
          <p role="alert" id={id + "-hint"} className="p-2 text-muted-foreground">{duplicate ? "That type already exists." : "Use a name with letters or numbers, up to 40 characters."}</p>
        )}
        {busy && <p className="p-2 text-muted-foreground" role="status">Saving type…</p>}
        {error && <p className="p-2 text-destructive" role="alert">{error}</p>}
      </PopoverContent>
    </Popover>
  );
}
