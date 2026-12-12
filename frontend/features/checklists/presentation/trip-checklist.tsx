"use client";

import { ChevronDown, ClipboardCheck, Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { canComplete, taskOwnerLabels } from "@/features/checklists/domain/checklist";
import { Button } from "@/shared/ui/button";
import { TaskDialog } from "./task-dialog";
import { useChecklist } from "./use-checklist";

const filters = ["All", "Mine", "Outstanding"] as const;

function ChecklistPanel({ tripId, terminal, myTasks }: { tripId: string; terminal: boolean; myTasks: boolean }) {
  const { data: snapshot, error, loading, saving, reload, editor, edit, save, stale } = useChecklist(tripId);
  const data = snapshot && terminal ? { ...snapshot, writable: false, can_manage: false } : snapshot;
  const [filter, setFilter] = useState<typeof filters[number]>(myTasks ? "Mine" : "All");
  const dialogButton = useRef<HTMLButtonElement>(null);
  const activeFilter = useRef<HTMLButtonElement>(null);
  const busy = loading || saving;
  const feedback = (!editor || terminal) && error && <p className="text-sm text-destructive" role="alert">{error}</p>;

  const dialog = !terminal && editor && (!data || data.can_manage) && (
    <TaskDialog editor={editor} members={data?.members ?? []} saving={saving || loading} error={error}
      stale={stale} retry={!data ? () => void reload() : undefined}
      restoreFocus={() => {
        const opener = dialogButton.current;
        (opener?.isConnected ? opener : activeFilter.current)?.focus();
      }}
      close={() => edit(null)} save={save} />
  );

  const ready = !!data;
  useEffect(() => {
    if (!myTasks || !ready) return;
    activeFilter.current?.focus({ preventScroll: true });
    activeFilter.current?.scrollIntoView?.({ block: "center" });
  }, [myTasks, ready]);

  if (!data) {
    return (
      <div className="space-y-2 text-sm">
        {dialog}
        {feedback}
        {(!editor || terminal) && (loading ? <p role="status">Loading checklist...</p> : (
          <Button variant="outline" onClick={() => void reload()}>Retry checklist</Button>
        ))}
      </div>
    );
  }

  function openDialog(button: HTMLButtonElement, next: NonNullable<typeof editor>) {
    dialogButton.current = button;
    edit(next);
  }

  const owners = taskOwnerLabels(data.members);
  const done = data.tasks.filter((task) => task.completed_at).length;
  const tasks = data.tasks.filter((task) => filter === "Mine" ? task.assignee_id === data.membership_id
    : filter === "Outstanding" ? !task.completed_at : true);

  if (filter === "Mine") tasks.sort((a, b) => Number(!!a.completed_at) - Number(!!b.completed_at));

  return (
    <div className="space-y-2">
      {dialog}
      <div className="flex flex-wrap items-center gap-2">
        <p role="status" className="mr-auto text-sm font-medium">
          {done} of {data.tasks.length} done
          {loading ? " · Refreshing..." : saving ? " · Saving..." : null}
        </p>
        <Button size="icon" variant="ghost" className="size-11" aria-label="Refresh checklist"
          disabled={busy} onClick={() => void reload()}><RefreshCw /></Button>
        {data.can_manage && (
          <Button className="min-h-11" disabled={busy} onClick={(event) => openDialog(event.currentTarget, { kind: "create" })}>
            <Plus />Add task
          </Button>
        )}
      </div>
      {!data.writable && <p className="text-sm text-muted-foreground">This trip is closed. Tasks are read-only.</p>}
      {feedback}
      <div className="flex flex-wrap" role="group" aria-label="Filter tasks">
        {filters.map((name) => (
          <Button className="min-h-11" size="sm" key={name} variant={filter === name ? "secondary" : "ghost"}
            ref={filter === name ? activeFilter : null} aria-pressed={filter === name} onClick={() => setFilter(name)}>{name}</Button>
        ))}
      </div>
      {!tasks.length && (
        <p className="py-3 text-sm text-muted-foreground">
          {!data.tasks.length ? "No tasks yet." : filter === "Mine" ? "No tasks assigned to you." : "All tasks done."}
        </p>
      )}
      <ul className="divide-y">
        {tasks.map((task) => (
          <li key={task.id} className="flex items-start gap-1 py-2">
            <label className="flex min-w-0 flex-1 items-start gap-1">
              <span className="grid size-11 shrink-0 place-items-center">
                <input type="checkbox" className="size-5 accent-primary" checked={!!task.completed_at}
                  aria-label={task.title} disabled={!canComplete(data, task)} aria-disabled={busy || undefined}
                  onChange={(event) => {
                    if (busy) return;
                    if (filter === "Outstanding") activeFilter.current?.focus();
                    void save({ kind: "complete", task, done: event.target.checked });
                  }} />
              </span>
              <span className="min-w-0 py-1 text-sm wrap-anywhere">
                <span className={task.completed_at ? "text-muted-foreground line-through" : "font-medium"}>
                  {task.title}
                </span>
                <span className="block text-xs text-muted-foreground">
                  {task.assignee_id ? owners.get(task.assignee_id) : "Unassigned"}
                  {task.assignee_id === data.membership_id && " (you)"}
                </span>
              </span>
            </label>
            {data.can_manage && (
              <>
                <Button variant="ghost" className="size-11" size="icon" aria-label={`Edit task: ${task.title}`}
                  disabled={busy} onClick={(event) => openDialog(event.currentTarget, { kind: "edit", task })}><Pencil /></Button>
                <Button variant="ghost" className="size-11" size="icon" aria-label={`Delete task: ${task.title}`}
                  disabled={busy} onClick={(event) => openDialog(event.currentTarget, { kind: "delete", task })}><Trash2 /></Button>
              </>
            )}
          </li>
        ))}
      </ul>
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
    <section aria-label="Trip checklist" className="min-w-0 rounded-lg border bg-background">
      <Button variant="ghost" className="h-12 w-full justify-start" aria-expanded={open && !blocked}
        disabled={blocked} onClick={() => setOpen(!open)}>
        <ClipboardCheck className="text-primary" />Trip checklist
        <ChevronDown className={open && !blocked ? "ml-auto rotate-180" : "ml-auto"} />
      </Button>
      {open && !blocked && (
        <div className="border-t px-3 py-2 sm:px-4">
          <ChecklistPanel key={tripId} tripId={tripId} terminal={terminal} myTasks={myTasks} />
        </div>
      )}
    </section>
  );
}
