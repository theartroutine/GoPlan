import { useEffect, useEffectEvent, useRef, useState } from "react";

import { useTripAttention } from "./trip-attention";
import { useTripInvalidation } from "./trip-invalidation";
import { useTripListAccessCheck, useTripWriteAccessCheck } from "./trip-previews";
import { getApiErrorStatus } from "@/shared/http/api-errors";

// Polls and tasks both return a complete viewer-specific list after each write.
// Never interrupt a write for its socket echo. A concurrent remote change may
// already be newer than the write response, so reconcile once after it settles.
export function useTripPanel<T extends { can_manage: boolean }>(
  tripId: string,
  domain: "polls" | "checklist",
  read: (id: string, signal: AbortSignal) => Promise<T>,
  discard: () => void,
) {
  const updateCounts = useTripAttention()?.invalidate;
  const checkRead = useTripListAccessCheck();
  const checkWrite = useTripWriteAccessCheck();
  const active = useRef<AbortController | null>(null);
  const writing = useRef(false);
  const pending = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [data, setData] = useState<T | null>(null);
  const [busy, setBusy] = useState<"loading" | "saving" | null>("loading");
  const [readError, setReadError] = useState(false);
  const [error, setError] = useState("");

  async function load(background = false) {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (writing.current) {
      pending.current = true;
      return;
    }
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    if (!background) {
      setBusy("loading");
      setError("");
    }
    try {
      const result = await read(tripId, controller.signal);
      if (controller.signal.aborted) return;
      if (!background) updateCounts?.();
      if (!result.can_manage) discard();
      setReadError(false);
      setData(result);
    } catch (err) {
      if (controller.signal.aborted) return;
      checkRead(err);
      const status = getApiErrorStatus(err);
      if (status === 401 || status === 403 || status === 404) discard();
      setData(null);
      setReadError(true);
    } finally {
      if (!controller.signal.aborted) {
        active.current = null;
        setBusy(null);
      }
    }
  }

  function invalidate() {
    if (writing.current) {
      pending.current = true;
      return;
    }
    if (timer.current) return;
    active.current?.abort();
    timer.current = setTimeout(() => void load(true), 150);
  }

  useTripInvalidation((change) => {
    if (change === domain || change === "trip" || change === "all") invalidate();
  });

  // Hiding pending counts on completion must not abort a write in this panel.
  const readCurrent = useEffectEvent((background: boolean) => void load(background));
  useEffect(() => {
    let disposed = false;
    const refresh = () => readCurrent(true);
    queueMicrotask(() => { if (!disposed) readCurrent(false); });
    window.addEventListener("online", refresh);
    return () => {
      disposed = true;
      window.removeEventListener("online", refresh);
      active.current?.abort();
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
  }, [tripId]);

  async function write(action: (signal: AbortSignal) => Promise<T>, failed: (error: unknown) => void) {
    if (writing.current || busy || !data) return false;
    writing.current = true;
    if (active.current) pending.current = true;
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setBusy("saving");
    setError("");
    try {
      const result = await action(controller.signal);
      if (controller.signal.aborted) return false;
      setData(result);
      return true;
    } catch (err) {
      if (controller.signal.aborted) return false;
      checkWrite(err);
      failed(err);
      return false;
    } finally {
      updateCounts?.();
      writing.current = false;
      if (!controller.signal.aborted) {
        active.current = null;
        setBusy(null);
        if (pending.current) {
          pending.current = false;
          invalidate();
        }
      }
    }
  }

  return { data, setData, busy, load, write, error, setError, readError };
}
