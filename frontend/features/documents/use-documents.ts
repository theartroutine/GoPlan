import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useTripInvalidation } from "@/features/trips/presentation/trip-invalidation";
import { useTripListAccessCheck } from "@/features/trips/presentation/trip-previews";
import { extractApiErrorMessage, getApiErrorData, getApiErrorStatus } from "@/shared/http/api-errors";
import { checkCopies, deniedDocuments } from "./offline";
import { removeDocuments } from "@/public/offline-document-store";
import { changeDocument, listDocuments, original, type TripDocument, type Vault } from "./api";

export function useDocuments(tripId: string) {
  const [data, setData] = useState<Vault | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"loading" | "saving" | "opening" | null>("loading");
  const [preview, setPreview] = useState<{ id: string; url: string } | null>(null);
  const active = useRef<AbortController | null>(null);
  const saving = useRef(false);
  const checkAccess = useTripListAccessCheck();

  useEffect(() => () => {
    if (preview) URL.revokeObjectURL(preview.url);
  }, [preview]);

  function begin() {
    active.current?.abort();
    active.current = new AbortController();
    setPreview(null);
    setError("");
    return active.current.signal;
  }

  async function refresh(message = "") {
    if (saving.current) return; // Every write ends with a fresh read, including lost responses.
    const signal = begin();
    setBusy("loading");
    setData(null);
    try {
      const result = await listDocuments(tripId, signal);
      if (signal.aborted) return;
      void checkCopies(tripId, result).catch(() => {});
      setData(result);
      setError(message);
    } catch (err) {
      if (signal.aborted) return;
      void deniedDocuments(tripId, err).catch(() => {});
      checkAccess(err);
      setError("Could not load documents. Check your connection and retry.");
    } finally {
      if (!signal.aborted) setBusy(null);
    }
  }

  const load = useEffectEvent(() => void refresh());
  useEffect(() => {
    let disposed = false;
    queueMicrotask(() => { if (!disposed) load(); });
    const resume = () => load();
    window.addEventListener("online", resume);
    return () => {
      disposed = true;
      active.current?.abort();
      window.removeEventListener("online", resume);
    };
  }, [tripId]);
  useTripInvalidation((domain) => {
    if (["documents", "trip", "timeline", "all"].includes(domain)) void refresh();
  });

  async function write(action: (signal: AbortSignal) => Promise<void | string>) {
    if (busy || saving.current || !data) return;
    const signal = begin();
    setBusy("saving");
    saving.current = true;
    let message = "";
    try {
      message = await action(signal) ?? "";
    } catch (err) {
      message = extractApiErrorMessage(getApiErrorData(err)) ??
        "Could not confirm the change. Check the list before trying again.";
    } finally {
      saving.current = false;
      if (!signal.aborted) await refresh(message);
    }
  }

  function change(item: TripDocument, action: "remove" | "toggle") {
    return write(async (signal) => {
      await changeDocument(tripId, item, action, signal);
      // A successful mutation invalidates the saved version even if the next list fails.
      try {
        if (globalThis.indexedDB) await removeDocuments(tripId, item.id);
      } catch {
        return "Original updated. Could not check offline copies. Clear site data on this device.";
      }
    });
  }

  async function open(item: TripDocument, download: boolean) {
    if (busy || !data) return;
    const signal = begin();
    setBusy("opening");
    try {
      const blob = await original(tripId, item, signal);
      if (signal.aborted) return;
      if (!download && blob.type.startsWith("image/")) {
        setPreview({ id: item.id, url: URL.createObjectURL(blob) });
      } else {
        const link = document.createElement("a");
        link.download = item.name;
        link.href = URL.createObjectURL(blob);
        try {
          link.click();
        } finally {
          URL.revokeObjectURL(link.href);
        }
      }
    } catch (err) {
      if (signal.aborted) return;
      if ([401, 403, 404].includes(getApiErrorStatus(err) ?? 0)) {
        void deniedDocuments(tripId, err, item.id).catch(() => {});
        void refresh("This document is no longer available.");
      } else setError("Could not open the file. Try again or download the original.");
    } finally {
      if (!signal.aborted) setBusy(null);
    }
  }

  return { data, busy, error, setError, write, change, open, refresh, preview, hide: () => setPreview(null) };
}
