import { useCallback, useEffect, useRef, useState } from "react";

import type { PollSnapshot } from "@/features/trips/domain/polls";
import { listPolls } from "@/features/trips/infrastructure/polls-api";
import { useTripAttention } from "@/features/trips/presentation/trip-attention";
import { useTripListAccessCheck, useTripWriteAccessCheck } from "@/features/trips/presentation/trip-previews";
import { extractApiErrorMessage, getApiErrorData, getApiErrorStatus } from "@/shared/http/api-errors";

export function usePolls(tripId: string) {
  const invalidate = useTripAttention()?.invalidate;
  const checkList = useTripListAccessCheck();
  const checkWrite = useTripWriteAccessCheck();
  const request = useRef<AbortController | null>(null);
  const writing = useRef(false);
  const [creating, setCreating] = useState(false);
  const [data, setData] = useState<PollSnapshot | null>(null);
  const [busy, setBusy] = useState<"loading" | "saving" | null>("loading");
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");

  const load = useCallback(async () => {
    if (writing.current) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setBusy("loading");
    setError("");
    setFeedback("");
    try {
      const result = await listPolls(tripId, controller.signal);
      if (controller.signal.aborted) return;
      invalidate?.();
      if (!result.can_manage) setCreating(false);
      setData(result);
    } catch (err) {
      if (controller.signal.aborted) return;
      checkList(err);
      // Keep the mounted draft and its retry key only across temporary read errors.
      const status = getApiErrorStatus(err);
      if (status === 401 || status === 403 || status === 404) setCreating(false);
      setData(null);
      setError("Could not load polls.");
    } finally {
      if (!controller.signal.aborted) setBusy(null);
    }
  }, [checkList, invalidate, tripId]);

  useEffect(() => {
    let disposed = false;
    queueMicrotask(() => { if (!disposed) void load(); });
    window.addEventListener("online", load);
    return () => {
      disposed = true;
      window.removeEventListener("online", load);
      request.current?.abort();
    };
  }, [load]);

  async function save(action: () => Promise<PollSnapshot>, message: string) {
    const current = request.current;
    if (!current || current.signal.aborted || busy || writing.current || !data) return false;
    writing.current = true;
    setBusy("saving");
    setError("");
    setFeedback("");
    try {
      const result = await action();
      if (current.signal.aborted) return false;
      setData(result);
      setFeedback(message);
      return true;
    } catch (err) {
      if (current.signal.aborted) return false;
      checkWrite(err);
      const status = getApiErrorStatus(err);
      if (status === 401 || status === 403 || status === 404 || status === 409) {
        // Do not offer another write until the server has reauthorized this list.
        setCreating(false);
        setData(null);
      }
      setError(extractApiErrorMessage(getApiErrorData(err)) ?? "Could not confirm the change. Refresh or try again.");
      return false;
    } finally {
      invalidate?.();
      writing.current = false;
      if (!current.signal.aborted) setBusy(null);
    }
  }

  function toggleForm(open: boolean) {
    setCreating(open);
    if (data) setError("");
  }

  return { data, busy, error, feedback, load, save, creating, toggleForm };
}
