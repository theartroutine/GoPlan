import { useCallback, useState } from "react";

import type { Task, TaskChange } from "@/features/checklists/domain/checklist";
import { changeChecklist, getChecklist } from "@/features/checklists/infrastructure/checklist-api";
import { useTripPanel } from "@/features/trips/presentation/use-trip-panel";
import { extractApiErrorMessage, getApiErrorCode, getApiErrorData, getApiErrorStatus } from "@/shared/http/api-errors";

type Editor = { kind: "create" } | { kind: "edit" | "delete"; task: Task };

export function useChecklist(tripId: string) {
  const [editor, setEditor] = useState<Editor | null>(null);
  const discard = useCallback(() => setEditor(null), []);
  const panel = useTripPanel(tripId, "checklist", getChecklist, discard);
  const { data, busy, setError } = panel;

  function edit(next: Editor | null) {
    if (busy) return;
    setError("");
    setEditor(next);
  }

  async function save(change: TaskChange) {
    if (!data?.writable) return;
    let recheck = false;
    const saved = await panel.write((signal) => changeChecklist(tripId, change, signal), (err) => {
      const status = getApiErrorStatus(err);
      if (status === 403 || status === 404 || status === 409 || getApiErrorCode(err) === "INVALID_ASSIGNEE") {
        // Never apply an old draft to a new owner or a newer version.
        discard();
        panel.setData(null);
        recheck = true;
      }
      setError(extractApiErrorMessage(getApiErrorData(err)) ?? "Could not save the task. Try again.");
    });
    if (saved) discard();
    if (recheck) void panel.load(true);
  }

  const stale = editor && editor.kind !== "create" && data &&
    !data.tasks.some((task) => task.id === editor.task.id && task.version === editor.task.version);
  const error = panel.readError ? "Could not load the checklist." : stale
    ? "This task changed. Close this draft and review the latest task." : panel.error;
  return {
    data, loading: busy === "loading", saving: busy === "saving", error, editor, edit, reload: panel.load, save,
    stale: !!stale,
  };
}
