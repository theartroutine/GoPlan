import { useState } from "react";

import type { Checklist, Task, TaskChange } from "@/features/checklists/domain/checklist";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogTitle,
} from "@/shared/ui/alert-dialog";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/shared/ui/dialog";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";

type Props = {
  editor: { kind: "create" } | { kind: "edit" | "delete"; task: Task };
  members: Checklist["members"];
  saving: boolean;
  stale: boolean;
  retry?: () => void;
  error: string | null;
  close: () => void;
  restoreFocus: () => void;
  save: (change: TaskChange) => void;
};

function requestId() {
  // DRF accepts compact UUID hex, including on HTTP where randomUUID is unavailable.
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, "0")).join("");
}

export function TaskDialog({ editor, members, saving, stale, retry, error, close, save, restoreFocus }: Props) {
  const task = editor.kind === "create" ? null : editor.task;
  const [title, setTitle] = useState(task?.title ?? "");
  const [assignee, setAssignee] = useState(task?.assignee_id ?? "");
  const [id] = useState(requestId);
  const missingOwner = assignee && !members.some((member) => member.id === assignee);
  const blocked = saving || stale || !!retry || !!missingOwner;
  const feedback = (
    <>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {retry && <Button type="button" disabled={saving} onClick={retry}>Retry checklist</Button>}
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
        <AlertDialogContent onCloseAutoFocus={onCloseAutoFocus}>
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

  return (
    <Dialog open onOpenChange={dismiss}>
      <DialogContent showCloseButton={false} onCloseAutoFocus={onCloseAutoFocus}>
        <DialogTitle>{task ? "Edit task" : "New task"}</DialogTitle>
        <DialogDescription>Only the captain can mark an unassigned task as done.</DialogDescription>
        <form className="grid min-w-0 gap-4" onSubmit={(event) => {
          event.preventDefault();
          if (!title.trim() || blocked) return;
          const details = { title: title.trim(), assignee_id: assignee || null };
          save(task ? { kind: "edit", task, details } : { kind: "create", requestId: id, details });
        }}>
          <div className="grid min-w-0 gap-2">
            <Label htmlFor="task-name">Task name</Label>
            <Input id="task-name" className="min-h-11" required maxLength={200} disabled={saving}
              value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Book the train" />
          </div>
          <div className="grid min-w-0 gap-2">
            <Label htmlFor="task-owner">Assigned to</Label>
            <select id="task-owner" disabled={saving} value={assignee} onChange={(event) => setAssignee(event.target.value)}
              className="h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 text-base sm:text-sm">
              <option value="">Unassigned</option>
              {missingOwner && <option value={assignee} disabled>Choose a new assignee</option>}
              {members.map((member) => (
                <option key={member.id} value={member.id}>{member.name}{member.tag && ` (${member.tag})`}</option>
              ))}
            </select>
          </div>
          {feedback}
          <DialogFooter>
            <Button className="min-h-11" type="button" variant="outline" disabled={saving} onClick={close}>Cancel</Button>
            <Button className="min-h-11" type="submit" disabled={blocked || !title.trim()}>
              {saving ? "Saving..." : "Save task"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
