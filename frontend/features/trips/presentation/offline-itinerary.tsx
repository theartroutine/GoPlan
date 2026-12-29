"use client";

import { useEffect, useRef, useState } from "react";
import { HardDrive, HardDriveDownload, LockKeyhole } from "lucide-react";
import { RemoveOfflineCopy } from "@/shared/offline/remove-offline-copy";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/shared/ui/dialog";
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
  const [invalid, setInvalid] = useState(false);
  const phrase = useRef<HTMLInputElement>(null);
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
    const unsubscribe = onOfflineChange((event) => {
      if (event?.data !== "documents-only") update();
    });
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
    const input = phrase.current;
    if (!input || input.value.trim().length < 12) {
      setInvalid(true);
      setNotice("");
      input?.focus();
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
      setNotice("Saved. Open GoPlan offline to unlock your trips.");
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
      active.current = null;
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
    <Dialog onOpenChange={(open) => {
      if (!open) {
        setInvalid(false);
        if (!busy) setNotice("");
      }
    }}>
      <DialogTrigger asChild>
        <Button variant="ghost" className="min-h-11 rounded-lg px-1.5 has-[>svg]:px-1.5 @md/schedule:has-[>svg]:px-2">
          {savedAt ? <HardDrive className="hidden @md/schedule:block" aria-hidden /> : <HardDriveDownload className="hidden @md/schedule:block" aria-hidden />}
          <span>{savedAt ? "Saved offline" : "Save offline"}<span className="sr-only"> itinerary</span></span>
        </Button>
      </DialogTrigger>
      <DialogContent className="grid-cols-[minmax(0,1fr)] gap-4 rounded-[14px] border-0 bg-card p-5 text-sm motion-reduce:animate-none sm:p-6 [&>button]:top-2.5 [&>button]:right-2.5 [&>button]:size-11">
        <DialogHeader className="pr-7 text-left">
          <DialogTitle className="text-xl leading-snug tracking-tight">Offline itinerary</DialogTitle>
          <DialogDescription>Encrypted, read-only copy on this device for up to 7 days.</DialogDescription>
        </DialogHeader>
        {savedAt && (
          <div className="flex flex-wrap justify-between gap-2 text-[0.8125rem] tabular-nums">
            <span>Last sync {new Date(savedAt).toLocaleString()}</span>
            <span>Expires {new Date(savedAt + lifetime).toLocaleString()}</span>
          </div>
        )}
        <p className="leading-5">
          Saves trip and activity names, dates, times, status, places and meeting points.
          <span className="text-muted-foreground"> Excludes notes, contacts, bookings and documents.</span>
        </p>
        <form noValidate onSubmit={(event) => { event.preventDefault(); void save(event.currentTarget); }} className="grid min-w-0 gap-4">
          <div className="grid gap-2">
            <label htmlFor="itinerary-phrase" className="flex items-center gap-2 font-medium">
              <LockKeyhole className="size-4" aria-hidden />{hasCopies ? "Offline passphrase" : "Create an offline passphrase"}
            </label>
            <Input ref={phrase} id="itinerary-phrase" type="password" autoComplete="off" required minLength={12}
              aria-invalid={invalid || undefined} aria-describedby={invalid ? "itinerary-error itinerary-privacy" : "itinerary-privacy"}
              onChange={() => { setInvalid(false); if (!busy) setNotice(""); }}
              placeholder="At least 12 characters" disabled={busy}
              className="h-11 rounded-lg border-foreground/40 shadow-none focus-visible:border-foreground focus-visible:ring-0 focus-visible:outline-none!" />
            {invalid && <p id="itinerary-error" className="text-destructive" role="alert">Use at least 12 characters.</p>}
            <p id="itinerary-privacy" className="text-[0.8125rem] leading-5 text-muted-foreground">
              Personal devices only. A separate passphrase unlocks all saved trips. It cannot be recovered.
            </p>
          </div>
          <p className="text-[0.8125rem] leading-5 text-muted-foreground">
            Offline copies cannot reflect changes or lost access. They clear on sign-out or account change and may expire sooner if the browser clears storage.
          </p>
          {notice && <p role="status">{notice}</p>}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
            {savedAt && <RemoveOfflineCopy kind="itinerary" disabled={busy} remove={remove} />}
            <Button type="submit" className="min-h-11 rounded-lg sm:ml-auto" disabled={busy || blocked}>
              {savedAt ? "Update offline copy" : "Save for offline"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
