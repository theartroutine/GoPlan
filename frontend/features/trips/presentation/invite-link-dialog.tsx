"use client";

import { useEffect, useRef, useState } from "react";
import { Copy } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";

import { changeInviteLink, getInviteLink, type InviteLink } from "@/features/trips/infrastructure/invite-link-api";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/shared/ui/dialog";
import { DATE_TIME_FIELDS, formatTripInstant } from "@/shared/utils/zoned-time";

type Action = "replace" | "revoke";

export function InviteLinkDialog({ tripId, timeZone, onClose }: { tripId: string; timeZone?: string; onClose: () => void }) {
  const [link, setLink] = useState<InviteLink>();
  const [request, setRequest] = useState(0);
  const [confirm, setConfirm] = useState<Action>();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [feedback, setFeedback] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const expiresAt = link?.status === "active" || link?.status === "expired" ? formatTripInstant(link.expires_at, DATE_TIME_FIELDS, timeZone) : null;

  useEffect(() => {
    const controller = new AbortController();
    getInviteLink(tripId, controller.signal).then(
      (data) => { if (!controller.signal.aborted) setLink(data); },
      () => { if (!controller.signal.aborted) setFailed(true); },
    );
    return () => controller.abort();
  }, [tripId, request]);

  useEffect(() => {
    if (link?.status !== "active") return;
    const timer = setTimeout(() => {
      setLink({ status: "expired", version: link.version, expires_at: link.expires_at });
      setConfirm(undefined);
      setFeedback("");
    }, Date.parse(link.expires_at) - Date.now());
    return () => clearTimeout(timer);
  }, [link]);

  async function change(action: Action) {
    if (!link || saving) return;
    setSaving(true);
    setFeedback("");
    try {
      const next = await changeInviteLink(tripId, action, link.version);
      setLink(next);
      setFeedback(next.status === "active" ? "New link ready." : "");
    } catch {
      setFailed(true);
      setLink(undefined);
    } finally {
      setConfirm(undefined);
      setSaving(false);
    }
  }

  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setFeedback("Link copied.");
    } catch {
      field.current?.focus();
      field.current?.select();
      setFeedback("Copy the selected link manually.");
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose(); }}>
      <DialogContent className="w-[calc(100%-2rem)] max-w-sm gap-3 p-5 sm:max-w-sm any-pointer-coarse:[&_button]:min-h-11">
        <DialogTitle>Invite by link</DialogTitle>
        <DialogDescription>
          Anyone with a verified, complete profile can use this link for 7 days. Share it only with people you trust.
        </DialogDescription>
        {failed ? (
          <>
            <p role="alert" className="text-sm text-destructive">Could not verify the current link. Reload its status before trying again.</p>
            <Button onClick={() => { setFailed(false); setRequest(request + 1); }}>Retry</Button>
          </>
        ) : !link ? (
          <p role="status">Checking link…</p>
        ) : link.status === "active" ? (
          <>
            <p className="text-sm">Expires {expiresAt}</p>
            <ShareLink credential={link.credential} field={field} onCopy={copy} disabled={saving} />
            {confirm ? (
              <>
                <p className="text-sm">The current link and QR code will stop working immediately. Members will keep access.</p>
                <div className="flex gap-2">
                  <Button variant="outline" disabled={saving} onClick={() => setConfirm(undefined)}>Cancel</Button>
                  <Button variant="destructive" disabled={saving} onClick={() => change(confirm)}>
                    {confirm === "replace" ? "Confirm replacement" : "Confirm revocation"}
                  </Button>
                </div>
              </>
            ) : (
              <div className="flex justify-between gap-2">
                <Button variant="outline" onClick={() => setConfirm("replace")}>Replace link</Button>
                <Button variant="ghost" className="text-destructive" onClick={() => setConfirm("revoke")}>Revoke link</Button>
              </div>
            )}
          </>
        ) : (
          <>
            {link.status === "expired" && (
              <p className="text-sm">The previous link expired on {expiresAt}.</p>
            )}
            {link.status === "revoked" && <p role="status" className="text-sm">Link revoked.</p>}
            <Button disabled={saving} onClick={() => change("replace")}>Create link</Button>
          </>
        )}
        <p role="status" className="text-sm empty:hidden">{saving ? "Saving…" : feedback}</p>
      </DialogContent>
    </Dialog>
  );
}

function ShareLink({ credential, field, onCopy, disabled }: {
  credential: string;
  field: React.Ref<HTMLInputElement>;
  onCopy: (url: string) => void;
  disabled: boolean;
}) {
  const url = new URL("/join", window.location.origin);
  url.hash = credential;
  return (
    <>
      <QRCodeSVG value={url.href} size={220} marginSize={4} className="mx-auto max-w-full h-auto"
        role="img" aria-label="Scan to open the trip invitation" />
      <input ref={field} readOnly aria-label="Invitation link" value={url.href} onFocus={e => e.target.select()}
        className="min-w-0 w-full rounded-md border p-2 text-sm" />
      <Button disabled={disabled} onClick={() => onCopy(url.href)}><Copy /> Copy link</Button>
    </>
  );
}
