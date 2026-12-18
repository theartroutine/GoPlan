"use client";

import { Check, ChevronDown, Pencil, Plus, RefreshCw, Trash2, UserRound } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { canComplete, taskOwnerLabels } from "@/features/checklists/domain/checklist";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import { TaskEditor } from "./task-dialog";
import { useChecklist } from "./use-checklist";

const filters = ["All", "Mine", "Outstanding"] as const;

export function ChecklistPanel({ tripId, terminal, myTasks = false }: { tripId: string; terminal: boolean; myTasks?: boolean }) {
  const { data: snapshot, error, loading, saving, reload, editor, edit, save, stale, draft, hasDraft, setDraft } = useChecklist(tripId);
  const data = snapshot && terminal ? { ...snapshot, writable: false, can_manage: false } : snapshot;
  const [filter, setFilter] = useState<typeof filters[number]>(myTasks ? "Mine" : "All");
  const opener = useRef<HTMLButtonElement>(null);
  const activeFilter = useRef<HTMLButtonElement>(null);
  const busy = loading || saving;
  const creating = editor?.kind === "create";
  const ready = !!data;
  const focusMine = useRef(myTasks);
  const restoreAdd = useRef(false);
  const add = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!focusMine.current || !ready) return;
    focusMine.current = false;
    activeFilter.current?.focus({ preventScroll: true });
    activeFilter.current?.scrollIntoView?.({ block: "center" });
  }, [ready]);

  useEffect(() => {
    if (!creating && restoreAdd.current) {
      restoreAdd.current = false;
      (add.current ?? activeFilter.current)?.focus();
    }
  }, [creating]);

  function openEditor(button: HTMLButtonElement, next: NonNullable<typeof editor>) {
    opener.current = button;
    restoreAdd.current = next.kind === "create";
    edit(next);
  }

  const owners = taskOwnerLabels(data?.members ?? []);
  const all = data?.tasks ?? [];
  const done = all.filter((task) => task.completed_at).length;
  const tasks = all.filter((task) => filter === "Mine" ? task.assignee_id === data?.membership_id
    : filter === "Outstanding" ? !task.completed_at : true);
  if (filter === "Mine") tasks.sort((a, b) => Number(!!a.completed_at) - Number(!!b.completed_at));

  return (
    <div className="min-w-0 space-y-4 text-sm">
      <header className="flex min-h-11 flex-wrap items-center justify-between gap-2">
        <h1 className="trip-page-title">Checklist</h1>
        <div className="flex items-center gap-2">
          {data && (
            <Button size="icon" variant="ghost" className="size-11 text-muted-foreground" aria-label="Refresh checklist"
              disabled={busy} onClick={() => void reload()}><RefreshCw aria-hidden /></Button>
          )}
          {data?.can_manage && !creating && (
            <Button ref={add} className="min-h-11 rounded-lg px-3 shadow-none" disabled={busy}
              onClick={(event) => openEditor(event.currentTarget, { kind: "create" })}>
              {hasDraft ? <><Pencil aria-hidden />Resume task</> : <><Plus aria-hidden />Add task</>}
            </Button>
          )}
        </div>
      </header>
      {data && (
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap gap-2" role="group" aria-label="Filter tasks">
            {filters.map((name) => (
              <button type="button" key={name} ref={filter === name ? activeFilter : null}
                className="min-h-11 cursor-pointer rounded-lg border border-foreground/25 bg-card px-3 font-medium hover:border-foreground/60 hover:bg-muted active:bg-foreground/10 aria-pressed:border-foreground aria-pressed:bg-foreground aria-pressed:text-background motion-safe:transition-colors"
                aria-pressed={filter === name} onClick={() => setFilter(name)}>{name}</button>
            ))}
          </div>
          <div className="flex w-full min-w-0 items-center gap-3 @2xl/tool:w-auto">
            <p role="status" className="shrink-0 font-medium tabular-nums">
              {done} of {all.length} done
              <span className="sr-only">{loading ? " · Refreshing..." : saving ? " · Saving..." : null}</span>
            </p>
            <div role="progressbar" aria-label="Trip tasks completed" aria-valuemin={0}
              aria-valuemax={all.length || 1} aria-valuenow={done} aria-valuetext={`${done} of ${all.length} done`}
              className="h-1.5 flex-1 overflow-hidden rounded-full bg-foreground/15 @2xl/tool:w-36 @2xl/tool:flex-none">
              <div className="h-full origin-left rounded-full bg-foreground motion-safe:transition-transform motion-safe:duration-200 motion-safe:ease-out"
                style={{ transform: `scaleX(${all.length ? done / all.length : 0})` }} />
            </div>
          </div>
        </div>
      )}
      {!terminal && editor && (!data || data.can_manage) && (
        <TaskEditor editor={editor} members={data?.members ?? []} initialOwner={filter === "Mine" ? data?.membership_id : undefined}
          draft={draft} setDraft={setDraft}
          saving={busy} error={error} stale={stale} retry={!data ? () => void reload() : undefined}
          restoreFocus={() => (opener.current?.isConnected ? opener.current : activeFilter.current)?.focus()}
          close={() => edit(null)} discard={() => edit(null, true)} save={save} />
      )}
      {(!editor || terminal) && error && <p className="text-destructive" role="alert">{error}</p>}
      {!data && (!editor || terminal) && (loading ? <p role="status">Loading checklist...</p> : (
        <Button variant="outline" className="min-h-11" onClick={() => void reload()}>Retry checklist</Button>
      ))}
      {data && <>
        {!data.writable && <p className="text-muted-foreground">This trip is closed. Tasks are read-only.</p>}
        {!tasks.length && !creating && (
          <p className="rounded-xl bg-muted/60 px-5 py-8 text-[0.9375rem] font-medium">
            {!all.length ? "No tasks yet." : filter === "Mine" ? "No tasks assigned to you." : "All tasks done."}
          </p>
        )}
        <ul className="divide-y divide-border/70">
          {tasks.map((task) => {
            const mine = task.assignee_id === data.membership_id;
            const enabled = canComplete(data, task) && !creating;
            const assigned = task.assignee_id && owners.get(task.assignee_id);
            return (
              <li key={task.id} className="flex min-w-0 items-center gap-1 py-2 @xl/tool:gap-3">
                <div className="flex min-w-0 flex-1 items-center gap-1">
                  <label className={cn("relative grid size-11 shrink-0 place-items-center", enabled && "cursor-pointer")}>
                    <input type="checkbox" id={`task-${task.id}`} className="peer size-5 cursor-inherit appearance-none rounded-md border-[1.5px] border-foreground/55 checked:border-foreground checked:bg-foreground enabled:hover:border-foreground focus-visible:outline-offset-4 disabled:border-foreground/25 disabled:checked:bg-muted-foreground motion-safe:transition-colors motion-safe:duration-150"
                      checked={!!task.completed_at} aria-label={task.title} aria-describedby={`task-owner-${task.id}`}
                      disabled={!enabled} aria-disabled={busy || undefined}
                      onChange={(event) => {
                        if (busy) return;
                        if (filter === "Outstanding") activeFilter.current?.focus();
                        void save({ kind: "complete", task, done: event.target.checked });
                      }} />
                    <Check aria-hidden strokeWidth={3} className="pointer-events-none absolute size-3.5 scale-75 text-background opacity-0 peer-checked:scale-100 peer-checked:opacity-100 motion-safe:transition-[scale,opacity] motion-safe:duration-150" />
                  </label>
                  <div className="grid min-w-0 flex-1 items-center gap-1 py-1 wrap-anywhere @xl/tool:grid-cols-[minmax(0,1fr)_30%] @xl/tool:gap-4">
                    <label htmlFor={`task-${task.id}`} className={cn("w-fit text-[0.9375rem] leading-relaxed font-medium", enabled && "cursor-pointer", task.completed_at && "text-muted-foreground line-through")}>
                      {task.title}
                    </label>
                    <span id={`task-owner-${task.id}`} className={cn("flex min-w-0 items-center gap-1.5 text-[0.8125rem] text-muted-foreground", mine && "font-medium text-foreground")}>
                      <UserRound aria-hidden className="size-3.5 shrink-0" />
                      <span>{assigned ? assigned + (mine ? " (you)" : "") : "Unassigned"}</span>
                    </span>
                  </div>
                </div>
                {data.can_manage && (
                  <div className="flex shrink-0 items-center">
                    <Button variant="ghost" className="size-11 text-muted-foreground" size="icon" aria-label={`Edit task: ${task.title}`}
                      disabled={busy || creating} onClick={(event) => openEditor(event.currentTarget, { kind: "edit", task })}><Pencil aria-hidden /></Button>
                    <Button variant="ghost" className="size-11 text-muted-foreground hover:text-destructive" size="icon" aria-label={`Delete task: ${task.title}`}
                      disabled={busy || creating} onClick={(event) => openEditor(event.currentTarget, { kind: "delete", task })}><Trash2 aria-hidden /></Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </>}
    </div>
  );
}

export function TripChecklist({ tripId, blocked, terminal = false, initiallyOpen = false, myTasks = false }: {
  tripId: string;
  blocked: boolean;
  terminal?: boolean;
  initiallyOpen?: boolean;
  myTasks?: boolean;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  return (
    <section aria-label="Trip checklist" className={open && !blocked ? "min-w-0 basis-full" : "min-w-0"}>
      <Button variant="ghost" className="group min-h-11 justify-start gap-2 px-1" aria-expanded={open && !blocked}
        disabled={blocked} onClick={() => setOpen(!open)}>
        <ChevronDown aria-hidden className="group-aria-expanded:rotate-180 motion-safe:transition-transform" />
        Trip checklist
      </Button>
      {open && !blocked && (
        <div className="rounded-lg bg-background px-3 py-3 sm:px-4">
          <ChecklistPanel key={tripId} tripId={tripId} terminal={terminal} myTasks={myTasks} />
        </div>
      )}
    </section>
  );
}
