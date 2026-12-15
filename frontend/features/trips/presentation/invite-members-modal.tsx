"use client";

import { useEffect, useState } from "react";

import { useRetryKey } from "@/features/trips/application/retry-key";
import type { InvitableFriend } from "@/features/trips/domain/types";
import { bffGetInvitableFriends, bffSendInvitations } from "@/features/trips/infrastructure/trips-api";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/shared/ui/dialog";
import { Checkbox } from "@/shared/ui/checkbox";

type Props = { tripId: string; onClose: () => void; onInvited: () => void };

export function InviteMembersModal({ tripId, onClose, onInvited }: Props) {
  const [friends, setFriends] = useState<InvitableFriend[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);

  const [retry, setRetry] = useState(0);
  const retryKey = useRetryKey();

  useEffect(() => {
    bffGetInvitableFriends(tripId)
      .then((d) => setFriends(d.users))
      .catch(() => setFetchError("Failed to load friends. Please try again."));
  }, [tripId, retry]);

  function toggleSelect(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }

  async function handleSend() {
    if (selected.size === 0) return;
    setLoading(true);
    const inviteeIds = [...selected];
    try {
      // Resending the same selection after a lost response returns the first batch.
      await bffSendInvitations(tripId, inviteeIds, retryKey.take(JSON.stringify([...inviteeIds].sort())));
      retryKey.settle();
      onInvited();
      onClose();
    } catch (err) {
      retryKey.settle(err);
      setFetchError("Failed to send invitations. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !loading) onClose(); }}>
      <DialogContent
        aria-describedby={undefined}
        showCloseButton={false}
        className="invite-sheet flex w-full flex-col gap-0 max-w-md translate-y-0 rounded-none rounded-t-2xl bg-card p-5 sm:max-w-md sm:-translate-y-1/2 sm:rounded-2xl"
      >
        <DialogTitle className="mb-4 text-base">Invite friends</DialogTitle>
        {!friends ? (
          fetchError ? (
            <Button variant="outline" onClick={() => { setFetchError(null); setRetry(retry + 1); }}>Retry</Button>
          ) : <p role="status">Loading friends…</p>
        ) : friends.length === 0 ? (
          <p className="text-sm text-muted-foreground">No eligible friends to invite.</p>
        ) : (
          <ul className="max-h-64 space-y-2 overflow-y-auto overscroll-contain wrap-anywhere">
            {friends.map((f) => (
              <li key={f.id}>
                <label
                  htmlFor={`invite-${f.id}`}
                  className={`flex w-full cursor-pointer items-center gap-3 rounded-lg border p-3 transition-colors ${
                    selected.has(f.id) ? "border-primary bg-primary/10" : "border-border hover:bg-muted/50"
                  }`}
                >
                  <Checkbox
                    id={`invite-${f.id}`}
                    disabled={loading}
                    checked={selected.has(f.id)}
                    onCheckedChange={() => toggleSelect(f.id)}
                  />
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">{f.display_name}</p>
                    <p className="text-xs text-muted-foreground">{f.identify_tag}</p>
                  </div>
                </label>
              </li>
            ))}
          </ul>
        )}
        {fetchError && (
          <p role="alert" className="mt-3 text-sm text-destructive">{fetchError}</p>
        )}
        <div className="mt-4 flex shrink-0 gap-2 any-pointer-coarse:[&>button]:min-h-11">
          <Button variant="outline" className="flex-1" disabled={loading} onClick={onClose}>Cancel</Button>
          <Button className="flex-1" disabled={selected.size === 0 || loading} onClick={handleSend}>
            {loading ? "Sending..." : `Invite${selected.size > 0 ? ` (${selected.size})` : ""}`}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
