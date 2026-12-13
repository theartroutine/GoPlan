import { useEffect, useRef, useState } from "react";
import { HardDriveDownload } from "lucide-react";
import { accountId, onOfflineChange } from "@/public/offline-store";
import { documentIndex, expires, removeDocuments } from "@/public/offline-document-store";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import type { TripDocument, Vault } from "./api";
import { saveCopy } from "./offline";

type Copies = Awaited<ReturnType<typeof documentIndex>>["copies"];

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
      setCopies(matching);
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
  return (
    <div className="border-t pt-2">
      {copy && <p role="status" className="text-xs text-muted-foreground">
        {copy.locked ? "Locked until access is checked" : "Saved on this device"} · Expires {new Date(expires(copy)).toLocaleString()}
      </p>}
      {error && <p role="alert" className="text-destructive">{error}</p>}
      {editing ? (
        <form className="grid min-w-0 gap-2 rounded-lg bg-muted/50 p-3" onSubmit={(event) => {
          event.preventDefault();
          const form = event.currentTarget;
          const phrase = String(new FormData(form).get("phrase"));
          form.reset();
          if (phrase.trim().length < 12) return setError("Use at least 12 characters.");
          void save(phrase);
        }}>
          <p>Only on a personal device. This file stays encrypted for up to 7 days. Your browser may clear it sooner.</p>
          <p>Open GoPlan offline with a separate passphrase. We cannot check access offline or erase downloaded files.</p>
          <label className="grid gap-1 font-medium">Offline passphrase
            <Input type="password" name="phrase" autoComplete="off" autoFocus required minLength={12}
              placeholder="At least 12 characters" disabled={busy} className="h-11 font-normal" />
          </label>
          <div className="flex flex-wrap gap-2">
            <Button className="h-11" type="submit" disabled={busy || disabled}>{busy ? "Encrypting and saving..." : "Encrypt and save"}</Button>
            <Button className="h-11" type="button" variant="outline" onClick={() => {
              active.current?.abort();
              setBusy(false);
              setEditing(false);
              setError("");
            }}>Cancel</Button>
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap gap-1">
          <Button className="h-11" variant="ghost" disabled={disabled} onClick={() => { setError(""); setEditing(true); }}>
            <HardDriveDownload />{label}
          </Button>
          {copy && <Button className="h-11" variant="ghost" onClick={() => {
            void removeDocuments(trip, item.id).catch(() => setError("Could not remove this copy. Retry or clear site data."));
          }}>Remove offline copy</Button>}
        </div>
      )}
    </div>
  );
}
