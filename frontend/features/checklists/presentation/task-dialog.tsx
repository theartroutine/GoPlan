import { Check, ChevronDown, UserRound } from "lucide-react";
import { DropdownMenu as Menu } from "radix-ui";
import { useState } from "react";

import { taskOwnerLabels, type Checklist, type Task, type TaskChange } from "@/features/checklists/domain/checklist";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogTitle,
} from "@/shared/ui/alert-dialog";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/shared/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/shared/ui/dropdown-menu";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import type { TaskDraft } from "@/features/trips/presentation/trip-drafts";
import { UnsavedChangesDialog } from "@/shared/ui/unsaved-changes-dialog";

type Props = {
  editor: { kind: "create" } | { kind: "edit" | "delete"; task: Task };
  members: Checklist["members"];
  initialOwner?: string;
  draft: TaskDraft | null;
  setDraft: (draft: TaskDraft | null) => void;
  saving: boolean;
  stale: boolean;
  retry?: () => void;
  error: string | null;
  close: () => void;
  discard: () => void;
  restoreFocus: () => void;
  save: (change: TaskChange) => void;
};

function requestId() {
  // DRF accepts compact UUID hex, including on HTTP where randomUUID is unavailable.
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, "0")).join("");
}

function TaskOwner({ members, value, change, disabled }: {
  members: Checklist["members"];
  value: string;
  change: (id: string) => void;
  disabled: boolean;
}) {
  const labels = taskOwnerLabels(members);
  const choices = [["", "Unassigned"], ...labels];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger id="task-owner" disabled={disabled} aria-describedby="task-owner-value"
        className="flex h-11 w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg border border-foreground/40 bg-card px-3 text-sm hover:border-foreground/70 focus-visible:border-foreground focus-visible:outline-none! disabled:opacity-50 aria-expanded:border-foreground">
        <UserRound aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span id="task-owner-value" className="truncate">{value ? labels.get(value) ?? "Choose a new assignee" : "Unassigned"}</span>
        <ChevronDown aria-hidden className="ml-auto size-4 shrink-0 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent aria-label="Choose assignee" align="start" collisionPadding={12}
        className="max-h-[min(19rem,var(--radix-dropdown-menu-content-available-height))] w-[max(14rem,var(--radix-dropdown-menu-trigger-width))] max-w-[calc(100vw-2rem)] overflow-y-auto overscroll-contain rounded-xl bg-card p-1.5 motion-reduce:animate-none">
        <Menu.RadioGroup value={value} onValueChange={change}>
          {choices.map(([id, name]) => (
            <Menu.RadioItem key={id} value={id}
              className="flex min-h-11 cursor-pointer items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm outline-none select-none data-highlighted:bg-muted">
              <span className="min-w-0 wrap-anywhere">{name}</span>
              <Menu.ItemIndicator><Check aria-hidden className="size-4" /></Menu.ItemIndicator>
            </Menu.RadioItem>
          ))}
        </Menu.RadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function TaskEditor({ editor, members, initialOwner, draft, setDraft, saving, stale, retry, error, close, discard, save, restoreFocus }: Props) {
  const task = editor.kind === "create" ? null : editor.task;
  const [fields, setFields] = useState(() => (!task && draft) || {
    title: task?.title ?? "", assignee: task ? task.assignee_id ?? "" : initialOwner ?? "", requestId: requestId(),
  });
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  // Compare with the default owner when this editor opened, not the current filter.
  const [defaultOwner] = useState(initialOwner ?? "");
  const dirty = (next: TaskDraft) => !!next.title.trim() || next.assignee !== defaultOwner;
  function update(next: TaskDraft) {
    setFields(next);
    // An unsent task survives Escape and a lookup in another trip tab.
    if (!task) setDraft(dirty(next) ? next : null);
  }
  const { title, assignee, requestId: id } = fields;
  const missingOwner = assignee && !members.some((member) => member.id === assignee);
  const blocked = saving || stale || !!retry || !!missingOwner;
  const feedback = (
    <>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {retry && <Button type="button" variant="outline" disabled={saving} onClick={retry}>Retry checklist</Button>}
    </>
  );
  function onCloseAutoFocus(event: Event) {
    event.preventDefault();
    restoreFocus();
  }

  const dismiss = (open: boolean) => { if (!open && !saving) close(); };

  if (editor.kind === "delete") {
    return (
      <AlertDialog open onOpenChange={dismiss}>
        <AlertDialogContent onCloseAutoFocus={onCloseAutoFocus} className="rounded-[14px] border-0 bg-card sm:max-w-md">
          <AlertDialogTitle>Delete task?</AlertDialogTitle>
          <AlertDialogDescription className="wrap-anywhere">
            “{editor.task.title}” will be removed for everyone. This cannot be undone.
          </AlertDialogDescription>
          {feedback}
          <AlertDialogFooter>
            <AlertDialogCancel className="min-h-11" disabled={saving}>Cancel</AlertDialogCancel>
            <Button variant="destructive" className="min-h-11" disabled={blocked}
              onClick={() => save({ kind: "delete", task: editor.task })}>
              {saving ? "Deleting..." : "Delete task"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    );
  }

  const form = (
    <form aria-label={task ? "Edit task" : "New task"} className={task ? "grid min-w-0 gap-4" : "grid min-w-0 gap-3 rounded-xl bg-muted/60 p-4 @3xl/tool:grid-cols-[minmax(0,1fr)_minmax(12rem,26%)_auto] @3xl/tool:items-end"}
      onKeyDown={(event) => {
        if (!task && event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing &&
          event.target instanceof Node && event.currentTarget.contains(event.target) && !saving) close();
      }}
      onSubmit={(event) => {
        event.preventDefault();
        if (!title.trim() || blocked) return;
        const details = { title: title.trim(), assignee_id: assignee || null };
        save(task ? { kind: "edit", task, details } : { kind: "create", requestId: id, details });
      }}>
      <div className="grid min-w-0 gap-2">
        <Label htmlFor="task-name">Task name</Label>
        <Input id="task-name" autoFocus={!task} required maxLength={200} disabled={saving}
          className="h-11 rounded-lg border-foreground/40 bg-card shadow-none focus-visible:border-foreground focus-visible:ring-0 focus-visible:outline-none!"
          value={title} onChange={(event) => update({ ...fields, title: event.target.value })} placeholder="Book the train" />
      </div>
      <div className="grid min-w-0 gap-2">
        <Label htmlFor="task-owner">Assigned to</Label>
        <TaskOwner members={members} value={assignee} change={(assignee) => update({ ...fields, assignee })} disabled={saving || !!retry} />
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        <Button className="min-h-11 rounded-lg" type="button" variant="ghost" disabled={saving}
          onClick={() => {
            if (task) close();
            else if (dirty(fields)) setConfirmDiscard(true);
            else discard();
          }}>Cancel</Button>
        <Button className="min-h-11 rounded-lg shadow-none" type="submit" disabled={blocked || !title.trim()}>
          {saving ? "Saving..." : "Save task"}
        </Button>
      </div>
      {(error || retry) && <div className="col-span-full flex flex-wrap items-center gap-2">{feedback}</div>}
    </form>
  );

  if (!task) return (
    <>
      {form}
      <UnsavedChangesDialog open={confirmDiscard} onCancel={() => setConfirmDiscard(false)}
        onDiscard={() => { setConfirmDiscard(false); discard(); }} />
    </>
  );
  return (
    <Dialog open onOpenChange={dismiss}>
      <DialogContent className="grid-cols-[minmax(0,1fr)] rounded-[14px] border-0 bg-card p-5 sm:max-w-[26rem] sm:p-6"
        showCloseButton={false} onCloseAutoFocus={onCloseAutoFocus}>
        <DialogTitle className="text-xl leading-snug tracking-tight">Edit task</DialogTitle>
        <DialogDescription className="sr-only">Only the captain can mark an unassigned task as done.</DialogDescription>
        {form}
      </DialogContent>
    </Dialog>
  );
}
