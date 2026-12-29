import { useEffect, useRef, useState } from "react";
import { HardDriveDownload, HardDrive, LockKeyhole } from "lucide-react";
import { accountId, onOfflineChange } from "@/public/offline-store";
import { documentIndex, expires, removeDocuments } from "@/public/offline-document-store";
import { RemoveOfflineCopy } from "@/shared/offline/remove-offline-copy";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/shared/ui/dialog";
import { dialogStyle } from "./document-fields";
import { Input } from "@/shared/ui/input";
import type { TripDocument, Vault } from "./api";
import { saveCopy } from "./offline";

type Copies = Awaited<ReturnType<typeof documentIndex>>["copies"];

// IndexedDB returns fresh objects even when a broadcast only concerns another trip.
function sameCopies(previous: Copies, next: Copies) {
  return previous.length === next.length && previous.every((copy, index) => {
    const candidate: Record<string, unknown> = next[index];
    const fields = Object.entries(copy);
    return fields.length === Object.keys(candidate).length &&
      fields.every(([key, value]) => Object.hasOwn(candidate, key) && Object.is(candidate[key], value));
  });
}

export function useOfflineCopies(trip: string, vault: Vault | null) {
  const [copies, setCopies] = useState<Copies>([]);
  useEffect(() => {
    if (!vault || !globalThis.BroadcastChannel) return;
    let stopped = false;
    let timer: number;
    async function read() {
      const { copies, account } = await documentIndex();
      if (!vault) return;
      const viewer = await accountId(vault.viewer_id);
      if (stopped) return;
      if (account !== viewer) return setCopies([]);
      const matching = copies.filter((copy) => copy.trip === trip && copy.membership === vault.membership_id);
      setCopies((previous) => sameCopies(previous, matching) ? previous : matching);
      window.clearTimeout(timer);
      if (matching.length) timer = window.setTimeout(refresh, Math.max(0, Math.min(...matching.map(expires)) - Date.now()));
    }
    const refresh = () => void read().catch(() => { if (!stopped) setCopies([]); });
    let stop: () => void;
    try { stop = onOfflineChange(refresh); } catch { return; }
    refresh();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      stop();
    };
  }, [trip, vault]);
  return copies;
}

export function OfflineControls({ trip, vault, item, copy, disabled }: {
  trip: string; vault: Vault; item: TripDocument; copy?: Copies[number]; disabled: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [invalid, setInvalid] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  async function save(passphrase: string) {
    const controller = new AbortController();
    active.current = controller;
    setError("");
    setBusy(true);
    try {
      await saveCopy(trip, vault, item, passphrase, controller.signal);
      if (!controller.signal.aborted) setEditing(false);
    } catch {
      if (!controller.signal.aborted) setError("Could not save. Check access, connection and available browser storage.");
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const label = copy ? "Update offline copy" : "Save for offline";
  function close() {
    active.current?.abort();
    setBusy(false);
    setEditing(false);
    setInvalid(false);
    setError("");
  }

  const Icon = copy?.locked ? LockKeyhole : copy ? HardDrive : HardDriveDownload;
  return (
    <Dialog open={editing} onOpenChange={(next) => next ? setEditing(true) : close()}>
      <DialogTrigger asChild>
        <button type="button" className="flex min-h-11 items-center gap-1.5 rounded-lg px-1 font-medium @lg/tool:px-2 hover:bg-muted disabled:opacity-50"
          disabled={disabled} aria-label={label} title={label}
          aria-describedby={copy ? `offline-status-${item.id}` : undefined}>
          <Icon className="size-4 shrink-0" aria-hidden />
          {copy ? (copy.locked ? "Locked" : "Saved") : <><span className="hidden @lg/tool:inline">Save for offline</span><span className="@lg/tool:hidden">Save offline</span></>}
        </button>
      </DialogTrigger>
      {copy && <span className="sr-only" id={`offline-status-${item.id}`} role="status">
        {copy.locked ? "Locked until access is checked" : "Saved on this device"}
      </span>}
      <DialogContent className={dialogStyle}>
        <DialogHeader className="pr-8 text-left">
          <DialogTitle>{label}</DialogTitle>
          <DialogDescription className="wrap-anywhere">{item.name}</DialogDescription>
        </DialogHeader>
        {copy && <div className="grid gap-1">
          <p className="font-medium">{copy.locked ? "Locked until access is checked" : "Saved copy"}</p>
          <p>Expires {new Date(expires(copy)).toLocaleString()}</p>
          <RemoveOfflineCopy kind="document" disabled={busy} remove={async () => {
            setBusy(true);
            try {
              await removeDocuments(trip, item.id);
              close();
            } catch {
              setBusy(false);
              setError("Could not remove this copy. Retry or clear site data.");
            }
          }} />
        </div>}
        <p>Use a personal device. This encrypted copy lasts up to 7 days. Your browser may clear it sooner.</p>
        <p className="text-muted-foreground">Use a separate passphrase to open it offline. We cannot check access offline or erase downloaded files.</p>
        <form noValidate className="grid min-w-0 gap-4" onSubmit={(event) => {
          event.preventDefault();
          if (busy || disabled) return;
          const form = event.currentTarget;
          const phrase = String(new FormData(form).get("phrase"));
          if (phrase.trim().length < 12) {
            setInvalid(true);
            form.querySelector("input")?.focus();
            return setError("Use at least 12 characters.");
          }
          form.reset();
          void save(phrase);
        }}>
          <label className="grid gap-2 font-medium">Offline passphrase
            <Input type="password" name="phrase" autoComplete="off" autoFocus required minLength={12}
              placeholder="At least 12 characters" disabled={busy}
              aria-invalid={invalid || undefined} aria-describedby={error ? "copy-error" : undefined}
              onChange={() => { setInvalid(false); setError(""); }}
              className="h-11 rounded-lg border-foreground/40 bg-card font-normal shadow-none focus-visible:border-foreground focus-visible:outline-none! focus-visible:ring-0" />
          </label>
          {error && <p id="copy-error" role="alert" className="text-destructive">{error}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <Button className="h-11" type="button" variant="ghost" onClick={close}>Cancel</Button>
            <Button className="h-11 rounded-lg" type="submit" disabled={busy || disabled}>
              {busy ? "Encrypting and saving..." : "Encrypt and save"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
