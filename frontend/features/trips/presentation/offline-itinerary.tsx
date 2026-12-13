"use client";

import { useEffect, useRef, useState } from "react";
import { CloudOff } from "lucide-react";
import { useAuth } from "@/features/auth/application/auth-context";
import { saveItinerary } from "@/features/trips/application/offline-itinerary";
import { accountId, forgetOffline, lifetime, onOfflineChange, readOffline } from "@/public/offline-store.js";
import { offlineAvailable } from "@/shared/offline/session";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { useTripInvalidation } from "./trip-invalidation";

export function OfflineItinerary({ tripId, blocked }: { tripId: string; blocked: boolean }) {
  const { user } = useAuth();
  const [savedAt, setSavedAt] = useState<number>();
  const [hasCopies, setHasCopies] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const active = useRef<AbortController | null>(null);

  useTripInvalidation((domain) => {
    if (domain === "all" || domain === "trip" || domain === "timeline") active.current?.abort();
  });
  useEffect(() => {
    if (blocked) active.current?.abort();
  }, [blocked]);

  useEffect(() => {
    if (!user || !offlineAvailable()) return;
    let disposed = false;
    let timer: number;
    const refresh = async () => {
      const [state, owner] = await Promise.all([readOffline(), accountId(user.id)]);
      if (disposed) return;
      const records = state.owner === owner ? state.records : [];
      const saved = records.find((record) => record.tripId === tripId);
      setHasCopies(records.length > 0);
      setSavedAt(saved?.savedAt);
      if (!saved) setNotice((message) => message.startsWith("Saved.") ? "" : message);
      clearTimeout(timer);
      if (saved) timer = window.setTimeout(update, Math.max(0, saved.savedAt + lifetime - Date.now()));
    };
    const update = () => void refresh().catch(() => setNotice("Device storage unavailable."));
    const unsubscribe = onOfflineChange(update);
    window.addEventListener("focus", update);
    update();
    return () => {
      disposed = true;
      clearTimeout(timer);
      active.current?.abort();
      window.removeEventListener("focus", update);
      unsubscribe();
    };
  }, [tripId, user]);

  async function save(form: HTMLFormElement) {
    if (!user || busy || blocked) return;
    if (!offlineAvailable()) {
      setNotice("Offline storage isn’t supported in this browser.");
      return;
    }
    const input = form.querySelector("input");
    if (!input || input.value.trim().length < 12) {
      setNotice("Choose at least 12 characters.");
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setNotice("Checking the latest itinerary…");
    try {
      const pending = saveItinerary(user.id, tripId, input.value, controller.signal);
      form.reset();
      await pending;
      setNotice("Saved. Reopen GoPlan without a connection to unlock your trips.");
    } catch (error) {
      if (controller.signal.aborted) {
        setNotice("The itinerary is refreshing. Review it and retry.");
      } else if (error instanceof DOMException && error.name === "QuotaExceededError") {
        setNotice("Not enough space. Free up browser storage and retry.");
      } else if (error instanceof DOMException && error.name === "OperationError") {
        setNotice("Check your offline passphrase.");
      } else {
        setNotice("Could not save. Check your connection, trip access and browser storage, then retry.");
      }
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    try {
      await forgetOffline(tripId);
      setNotice("Offline copy removed.");
    } catch {
      setNotice("Could not remove the copy. Check browser storage.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="rounded-xl border bg-card px-4 text-sm">
      <summary className="min-h-11 cursor-pointer py-3 font-medium">
        <CloudOff className="mr-2 inline size-4" aria-hidden />
        Offline itinerary{savedAt ? " · Saved" : ""}
      </summary>
      <div className="max-w-xl space-y-3 pb-4">
        {savedAt && (
          <p>Last sync {new Date(savedAt).toLocaleString()} · Expires {new Date(savedAt + lifetime).toLocaleString()}</p>
        )}
        <p className="text-muted-foreground">
          Only use a personal device. Save an encrypted, read-only copy for 7 days.
          Anyone with your offline passphrase can read all saved trips here.
          Changes and lost access can’t be checked offline. Your browser may remove copies to free space.
        </p>
        <p className="text-muted-foreground">
          Check trip and activity names, places and meeting points for private details.
          These are saved with dates, times and status. Notes, contacts, booking fields and documents are excluded.
        </p>
        <form onSubmit={(event) => { event.preventDefault(); void save(event.currentTarget); }} className="space-y-3">
          <label className="block font-medium">
            {hasCopies ? "Offline passphrase" : "Create an offline passphrase"}
            <Input className="mt-1 h-11" type="password" autoComplete="off" required minLength={12}
              placeholder="At least 12 characters" disabled={busy} />
          </label>
          <p className="text-xs text-muted-foreground">
            Use a unique phrase, separate from your login. It can’t be recovered.
            Logging out or switching accounts removes saved copies.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button className="min-h-11" disabled={busy || blocked}>{savedAt ? "Update offline copy" : "Save for offline"}</Button>
            {savedAt && <Button className="min-h-11" variant="outline" type="button" disabled={busy}
              onClick={() => void remove()}>Remove offline copy</Button>}
          </div>
        </form>
        {notice && <p role="status">{notice}</p>}
      </div>
    </details>
  );
}
