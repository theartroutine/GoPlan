import { useCallback, useEffect, useRef, useState } from "react";

import type { Checklist, Task, TaskChange } from "@/features/checklists/domain/checklist";
import { changeChecklist, getChecklist } from "@/features/checklists/infrastructure/checklist-api";
import { useTripAttention } from "@/features/trips/presentation/trip-attention";
import { useTripListAccessCheck, useTripWriteAccessCheck } from "@/features/trips/presentation/trip-previews";
import { extractApiErrorMessage, getApiErrorCode, getApiErrorData, getApiErrorStatus } from "@/shared/http/api-errors";

type Editor = { kind: "create" } | { kind: "edit" | "delete"; task: Task };

export function useChecklist(tripId: string) {
  const invalidate = useTripAttention()?.invalidate;
  const checkRead = useTripListAccessCheck();
  const checkWrite = useTripWriteAccessCheck();
  const active = useRef<AbortController | null>(null);
  const [data, setData] = useState<Checklist | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editor, setEditor] = useState<Editor | null>(null);

  const reload = useCallback(async (notice: string | null = null) => {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setLoading(true);
    setError(notice);
    try {
      const result = await getChecklist(tripId, controller.signal);
      if (!controller.signal.aborted) {
        setData(result);
        invalidate?.();
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      checkRead(err);
      setData(null);
      setError("Could not load the checklist.");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [tripId, checkRead, invalidate]);

  useEffect(() => {
    let disposed = false;
    queueMicrotask(() => { if (!disposed) void reload(); });
    return () => {
      disposed = true;
      active.current?.abort();
    };
  }, [reload]);

  function edit(next: Editor | null) {
    if (saving || loading) return;
    setError(null);
    setEditor(next);
  }

  async function save(change: TaskChange) {
    if (saving || loading || !data?.writable) return;
    const controller = new AbortController();
    active.current = controller;
    setSaving(true);
    setError(null);
    try {
      const result = await changeChecklist(tripId, change, controller.signal);
      if (controller.signal.aborted) return;
      setData(result);
      setEditor(null);
    } catch (err) {
      if (controller.signal.aborted) return;
      checkWrite(err);
      const message = extractApiErrorMessage(getApiErrorData(err)) ?? "Could not save the task. Try again.";
      const status = getApiErrorStatus(err);
      if (status === 403 || status === 404 || status === 409 || getApiErrorCode(err) === "INVALID_ASSIGNEE") {
        // Never apply an old draft to a new owner or a newer version.
        setEditor(null);
        setData(null);
        setSaving(false);
        void reload(message);
      } else {
        setError(message);
      }
    } finally {
      invalidate?.();
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  return { data, loading, saving, error, editor, edit, reload, save };
}
