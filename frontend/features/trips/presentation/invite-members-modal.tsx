"use client";

import { memo, useCallback, useEffect, useRef, useState } from "react";

import {
  isRecipientRejection,
  keepInvitable,
  MAX_INVITEES_PER_BATCH,
  rejectedBatchNotice,
} from "@/features/trips/application/invite-batch";
import { isUnansweredWrite, useRetryKey } from "@/features/trips/application/retry-key";
import type { InvitableFriend } from "@/features/trips/domain/types";
import { bffGetInvitableFriends, bffSendInvitations } from "@/features/trips/infrastructure/trips-api";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/shared/ui/dialog";
import { Checkbox } from "@/shared/ui/checkbox";

type Props = { tripId: string; onClose: () => void; onInvited: () => void };

export function InviteMembersModal({ tripId, onClose, onInvited }: Props) {
  const [friends, setFriends] = useState<InvitableFriend[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [sending, setSending] = useState(false);
  const [loadingFriends, setLoadingFriends] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [reviewNotice, setReviewNotice] = useState<string | null>(null);
  const [loadRequest, setLoadRequest] = useState(0);
  // The batch Django rejected, kept until the next friend list arrives.
  const rejectedBatch = useRef<string[] | null>(null);
  const retryKey = useRetryKey();

  useEffect(() => {
    let current = true;
    bffGetInvitableFriends(tripId).then(
      ({ users }) => {
        if (!current) return;
        setFriends(users);
        setLoadFailed(false);
        setLoadingFriends(false);
        setSelected((prev) => new Set(keepInvitable(prev, users)));
        const rejected = rejectedBatch.current;
        rejectedBatch.current = null;
        if (rejected) {
          setReviewNotice(rejectedBatchNotice(rejected.length - keepInvitable(rejected, users).length));
        }
      },
      () => {
        if (!current) return;
        setLoadFailed(true);
        setLoadingFriends(false);
      },
    );
    return () => {
      current = false;
    };
  }, [tripId, loadRequest]);

  function reloadFriends() {
    setLoadFailed(false);
    setLoadingFriends(true);
    setLoadRequest((request) => request + 1);
  }

  const atLimit = selected.size >= MAX_INVITEES_PER_BATCH;
  // After a failed reload the selection waits for the list, so the review notice counts what was dropped.
  const listLocked = sending || loadingFriends || loadFailed;
  const canSend = selected.size > 0 && selected.size <= MAX_INVITEES_PER_BATCH && !listLocked;

  const toggleSelect = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else if (next.size < MAX_INVITEES_PER_BATCH) {
        next.add(id);
      }
      return next;
    });
  }, []);

  async function handleSend() {
    if (!canSend) return;
    setSending(true);
    setSendError(null);
    setReviewNotice(null);
    const inviteeIds = [...selected];
    try {
      // Resending the same selection after a lost response returns the first batch.
      await bffSendInvitations(tripId, inviteeIds, retryKey.take(JSON.stringify([...inviteeIds].sort())));
      retryKey.settle();
      onInvited();
      onClose();
    } catch (err) {
      retryKey.settle(err);
      if (isRecipientRejection(err)) {
        // Nothing was sent. Check who is still invitable and let the captain review.
        rejectedBatch.current = inviteeIds;
        reloadFriends();
      } else if (isUnansweredWrite(err)) {
        setSendError("Could not confirm the invitations were sent. Try again. It will not send them twice.");
      } else {
        setSendError("Failed to send invitations. Please try again.");
      }
    } finally {
      setSending(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !sending) onClose(); }}>
      <DialogContent
        aria-describedby={undefined}
        showCloseButton={false}
        className="invite-sheet flex w-full flex-col gap-0 max-w-md translate-y-0 rounded-none rounded-t-2xl bg-card p-5 sm:max-w-md sm:-translate-y-1/2 sm:rounded-2xl"
      >
        <DialogTitle className="mb-4 text-base">Invite friends</DialogTitle>
        {!friends ? (
          loadFailed ? (
            <Button variant="outline" onClick={reloadFriends}>Retry</Button>
          ) : <p role="status">Loading friends…</p>
        ) : friends.length === 0 ? (
          <p className="text-sm text-muted-foreground">No eligible friends to invite.</p>
        ) : (
          <ul className="max-h-64 space-y-2 overflow-y-auto overscroll-contain wrap-anywhere">
            {friends.map((friend) => {
              const checked = selected.has(friend.id);
              return (
                <FriendRow
                  key={friend.id}
                  friend={friend}
                  checked={checked}
                  disabledByLimit={!checked && atLimit}
                  listLocked={listLocked}
                  onToggle={toggleSelect}
                />
              );
            })}
          </ul>
        )}
        {friends && atLimit && (
          <p role="status" className="mt-3 text-sm">
            You can invite up to {MAX_INVITEES_PER_BATCH} friends at a time. Send these, then invite more.
          </p>
        )}
        {friends && loadingFriends && (
          <p role="status" className="mt-3 text-sm text-muted-foreground">Checking who can still be invited…</p>
        )}
        {reviewNotice && !loadingFriends && (
          <p role="alert" className="mt-3 text-sm text-destructive">{reviewNotice}</p>
        )}
        {loadFailed && (
          friends ? (
            <div role="alert" className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-destructive">
              <span>Could not check who can still be invited. Reload the list before sending.</span>
              <Button variant="outline" size="sm" className="any-pointer-coarse:min-h-11" onClick={reloadFriends}>
                Reload list
              </Button>
            </div>
          ) : (
            <p role="alert" className="mt-3 text-sm text-destructive">Failed to load friends. Please try again.</p>
          )
        )}
        {sendError && (
          <p role="alert" className="mt-3 text-sm text-destructive">{sendError}</p>
        )}
        <div className="mt-4 flex shrink-0 gap-2 any-pointer-coarse:[&>button]:min-h-11">
          <Button variant="outline" className="flex-1" disabled={sending} onClick={onClose}>Cancel</Button>
          <Button className="flex-1" disabled={!canSend} onClick={handleSend}>
            {sending ? "Sending..." : `Invite${selected.size > 0 ? ` (${selected.size})` : ""}`}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

type FriendRowProps = {
  friend: InvitableFriend;
  checked: boolean;
  disabledByLimit: boolean;
  listLocked: boolean;
  onToggle: (id: string) => void;
};

const FriendRow = memo(function FriendRow({
  friend, checked, disabledByLimit, listLocked, onToggle,
}: FriendRowProps) {
  return (
    <li>
      <label
        htmlFor={`invite-${friend.id}`}
        className={`flex w-full items-center gap-3 rounded-lg border p-3 transition-colors ${
          checked ? "border-primary bg-primary/10" : "border-border hover:bg-muted/50"
        } ${disabledByLimit ? "cursor-not-allowed opacity-60" : "cursor-pointer"}`}
      >
        <Checkbox
          id={`invite-${friend.id}`}
          disabled={listLocked || disabledByLimit}
          checked={checked}
          onCheckedChange={() => onToggle(friend.id)}
        />
        <div className="min-w-0 flex-1">
          <p className="font-medium">{friend.display_name}</p>
          <p className="text-xs text-muted-foreground">{friend.identify_tag}</p>
        </div>
      </label>
    </li>
  );
});
