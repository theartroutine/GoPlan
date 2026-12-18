import { useCallback, useState } from "react";

import type { Task, TaskChange } from "@/features/checklists/domain/checklist";
import type { TaskDraft } from "@/features/trips/presentation/trip-drafts";
import { changeChecklist, getChecklist } from "@/features/checklists/infrastructure/checklist-api";
import { useTripPanel } from "@/features/trips/presentation/use-trip-panel";
import { extractApiErrorMessage, getApiErrorCode, getApiErrorData, getApiErrorStatus } from "@/shared/http/api-errors";
import { useTripDrafts } from "@/features/trips/presentation/trip-drafts";

type Editor = { kind: "create" } | { kind: "edit" | "delete"; task: Task };

export function useChecklist(tripId: string) {
  const [editor, setEditor] = useState<Editor | null>(null);
  const drafts = useTripDrafts();
  const setDraft = useCallback((next: TaskDraft | null) => drafts.set("task", next), [drafts]);
  const discard = useCallback(() => {
    setEditor(null);
    setDraft(null);
  }, [setDraft]);
  const panel = useTripPanel(tripId, "checklist", getChecklist, discard);
  const { data, busy, setError } = panel;

  // Closing keeps an unsent task for later. Only an explicit discard drops it.
  function edit(next: Editor | null, discardDraft = false) {
    if (busy) return;
    if (discardDraft) setDraft(null);
    setError("");
    setEditor(next);
  }

  async function save(change: TaskChange) {
    if (!data?.writable) return;
    let recheck = false;
    const saved = await panel.write((signal) => changeChecklist(tripId, change, signal), (err) => {
      const status = getApiErrorStatus(err);
      const invalidOwner = getApiErrorCode(err) === "INVALID_ASSIGNEE";
      if (status === 403 || status === 404 || status === 409 || invalidOwner) {
        if (status === 403 || status === 404) discard();
        else if (change.kind !== "create") setEditor(null);
        // Keep the creation request ID on retry. A missing assignee must
        // be explicitly replaced against the refreshed roster.
        panel.setData(null);
        recheck = true;
      }
      setError(extractApiErrorMessage(getApiErrorData(err)) ?? "Could not save the task. Try again.");
    });
    if (saved) {
      if (change.kind === "create") setDraft(null);
      setEditor(null);
    }
    if (recheck) void panel.load(true);
  }

  const stale = editor && editor.kind !== "create" && data &&
    !data.tasks.some((task) => task.id === editor.task.id && task.version === editor.task.version);
  const error = panel.readError ? "Could not load the checklist." : stale
    ? "This task changed. Close this draft and review the latest task." : panel.error;
  return {
    data, loading: busy === "loading", saving: busy === "saving", error, editor, edit, reload: panel.load, save,
    stale: !!stale, draft: drafts.get("task"), hasDraft: drafts.has("task"), setDraft,
  };
}
