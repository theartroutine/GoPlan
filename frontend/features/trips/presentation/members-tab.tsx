"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Crown, LogOut, MailX, QrCode, UserMinus, UserPlus } from "lucide-react";

import type { TripInvitation, TripMemberItem } from "@/features/trips/domain/types";
import {
  bffCancelInvitation,
  bffGetInvitations,
  bffLeaveTrip,
  bffRemoveMember,
} from "@/features/trips/infrastructure/trips-api";
import { TransferCaptaincy } from "./transfer-captaincy";
import { InviteMembersModal } from "@/features/trips/presentation/invite-members-modal";
import { useTripContext } from "@/features/trips/presentation/trip-context";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogMedia,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/shared/ui/alert-dialog";
import { useTripListAccessCheck } from "@/features/trips/presentation/trip-previews";
import { getApiErrorCode } from "@/shared/http/api-errors";
import { readFailure, type ReadFailure } from "@/shared/http/read-failure";
import { ListReadError } from "@/shared/ui/list-read-state";
import { Spinner } from "@/shared/ui/spinner";
import { Button } from "@/shared/ui/button";
import { UserAvatar } from "@/shared/ui/user-avatar";

const MemberRow = memo(function MemberRow({ member, onRequestRemove }: {
  member: TripMemberItem;
  onRequestRemove?: (member: TripMemberItem) => void;
}) {
  const { user, role } = member;
  return (
    <li className="flex min-h-16 items-center gap-3 py-3">
      <UserAvatar user={user} size="default" className="shrink-0" />
      <div className="min-w-0 flex-1 wrap-anywhere">
        <p className="font-medium">{user.display_name}</p>
        {user.identify_tag && <p className="text-[0.8125rem] text-muted-foreground">@{user.identify_tag}</p>}
        {role === "CAPTAIN" && (
          <p className="mt-1 flex items-center gap-1 text-[0.8125rem] font-semibold">
            <Crown aria-hidden className="size-4" /> Captain
          </p>
        )}
      </div>
      {onRequestRemove && (
        <Button variant="ghost" onClick={() => onRequestRemove(member)} aria-label={`Remove ${user.display_name}`}
          className="min-h-11 text-muted-foreground hover:bg-destructive/10 hover:text-destructive">
          <UserMinus aria-hidden /> Remove
        </Button>
      )}
    </li>
  );
});

const PendingInvitationRow = memo(function PendingInvitationRow({ inv, onRequestCancel }: {
  inv: TripInvitation;
  onRequestCancel: (inv: TripInvitation, trigger: HTMLButtonElement) => void;
}) {
  const invitee = { ...inv.invitee, avatar_url: null };
  return (
    <li className="flex items-center gap-3 py-3">
      <div className="rounded-full border-2 border-dashed border-border/70 p-0.5">
        <UserAvatar user={invitee} size="sm" className="opacity-80" />
      </div>
      <div className="min-w-0 flex-1 wrap-anywhere">
        <p className="text-sm">{inv.invitee.display_name}</p>
        <p className="text-[0.8125rem] text-muted-foreground">Pending</p>
      </div>
      <Button variant="ghost" onClick={(event) => onRequestCancel(inv, event.currentTarget)}
        aria-label={`Cancel invite for ${inv.invitee.display_name}`}
        className="min-h-11 shrink-0 text-muted-foreground hover:bg-destructive/10 hover:text-destructive">
        <MailX aria-hidden /> Cancel invite
      </Button>
    </li>
  );
});

function LeaveTrip() {
  const { tripId, refresh } = useTripContext();
  const router = useRouter();
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [leaveError, setLeaveError] = useState<string | null>(null);

  async function handleLeave() {
    if (leaving) return;
    setLeaving(true);
    setLeaveError(null);
    try {
      await bffLeaveTrip(tripId);
      router.push("/");
    } catch (error) {
      if (getApiErrorCode(error) === "CAPTAIN_CANNOT_LEAVE") {
        toast.error("You’re the captain. Transfer captaincy in Members before leaving.");
        setConfirmLeave(false);
        await refresh();
        return;
      }
      setLeaveError("Could not leave trip.");
      setLeaving(false);
    }
  }

  return (
    <AlertDialog
      open={confirmLeave}
      onOpenChange={(open) => {
        if (leaving) return;
        if (open) toast.dismiss(`captaincy-${tripId}`);
        setLeaveError(null);
        setConfirmLeave(open);
      }}
    >
      <AlertDialogTrigger asChild>
        <Button
          variant="ghost"
          className="min-h-11 text-destructive hover:bg-destructive/10 hover:text-destructive"
        >
          <LogOut aria-hidden="true" /> Leave Trip
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent size="sm">
        <AlertDialogHeader>
          <AlertDialogTitle>Leave this trip?</AlertDialogTitle>
          <AlertDialogDescription>You will lose access to this trip immediately. You can still manage your transfers in My payments.</AlertDialogDescription>
        </AlertDialogHeader>
        {leaveError && <p role="alert" className="text-sm text-destructive">{leaveError}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel className="any-pointer-coarse:min-h-11" disabled={leaving}>Cancel</AlertDialogCancel>
          <Button className="any-pointer-coarse:min-h-11" variant="destructive" aria-disabled={leaving} onClick={handleLeave}>
            {leaving ? "Leaving…" : "Yes, leave"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

const MemoizedTransferCaptaincy = memo(TransferCaptaincy);

const InviteLinkDialog = dynamic(() =>
  import("@/features/trips/presentation/invite-link-dialog").then(module => module.InviteLinkDialog),
);

export function MembersTab() {
  const { tripId, data, refresh } = useTripContext();
  const [pendingInvitations, setPendingInvitations] = useState<TripInvitation[]>([]);
  const [invitationError, setInvitationError] = useState<ReadFailure | null>(null);
  const [invitationRequest, setInvitationRequest] = useState(0);
  const [loadingInvitations, setLoadingInvitations] = useState(true);
  const invitationStatusRef = useRef<HTMLDivElement>(null);
  const [invitationStatusHeight, setInvitationStatusHeight] = useState<number>();
  const checkAccess = useTripListAccessCheck();
  const [showLink, setShowLink] = useState(false);
  const [showInvite, setShowInvite] = useState(false);
  const [actionLoading, setActionLoading] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [memberToRemove, setMemberToRemove] = useState<TripMemberItem | null>(null);
  const [invitationToCancel, setInvitationToCancel] = useState<TripInvitation | null>(null);
  const [cancellingInvitation, setCancellingInvitation] = useState(false);
  const [cancelInvitationError, setCancelInvitationError] = useState<string | null>(null);
  // The dialog has no Radix trigger. Return focus to the row, or to Invite once the row is gone.
  const inviteButtonRef = useRef<HTMLButtonElement>(null);
  const cancelTriggerRef = useRef<HTMLButtonElement | null>(null);

  const isCaptain = data?.my_membership.status === "ACTIVE" && data.my_membership.role === "CAPTAIN";
  const isTerminal =
    data?.trip.status === "COMPLETED" || data?.trip.status === "CANCELLED";

  const members = data?.members;
  const captain = members?.find((m) => m.role === "CAPTAIN");
  const roster = members?.map((member) => member.membership_id).join(",");

  // Closing a trip cancels all pending invitations.
  const canManage = isCaptain && !isTerminal;
  useEffect(() => {
    if (!canManage) return;
    const controller = new AbortController();
    const { signal } = controller;
    bffGetInvitations(tripId, signal).then(
      ({ invitations }) => {
        if (signal.aborted) return;
        setInvitationError(null);
        setPendingInvitations(invitations);
        setLoadingInvitations(false);
      },
      (error) => {
        if (signal.aborted) return;
        if (getApiErrorCode(error) === "NOT_CAPTAIN") {
          void refresh();
          return;
        }
        checkAccess(error);
        const reason = readFailure(error);
        if (reason === "unavailable") setPendingInvitations([]);
        setInvitationError(reason);
        setLoadingInvitations(false);
      },
    );
    return () => controller.abort();
  }, [canManage, checkAccess, invitationRequest, refresh, roster, tripId]);

  const requestCancelInvitation = useCallback((inv: TripInvitation, trigger: HTMLButtonElement) => {
    cancelTriggerRef.current = trigger;
    setActionError(null);
    setInvitationToCancel(inv);
  }, []);

  // The transfer dialog builds an option for each eligible member even when closed.
  const candidates = useMemo(() => {
    if (!canManage || !captain || !members || !roster) return [];
    return members.filter((m) => m.membership_id !== captain.membership_id && m.can_receive_captaincy);
  }, [canManage, captain, members, roster]);

  if (!data || !members) return null;

  const { trip } = data;
  const others = captain
    ? members.filter((m) => m.membership_id !== captain.membership_id)
    : members;

  const removing = canManage && others.some((m) => m.membership_id === memberToRemove?.membership_id);

  async function handleConfirmRemove() {
    if (!removing || !memberToRemove || actionLoading) return;
    setActionLoading(true);
    setActionError(null);
    try {
      await bffRemoveMember(trip.id, memberToRemove.user.id);
      await refresh();
      setMemberToRemove(null);
    } catch (error) {
      const code = getApiErrorCode(error);
      if (code === "PERMISSION_DENIED") {
        await refresh();
        return;
      }
      if (code === "MEMBER_NOT_FOUND") {
        // They left or were removed elsewhere. Keep this tab mounted while the roster reloads.
        setActionError(`${memberToRemove.user.display_name} is no longer a member of this trip.`);
        setMemberToRemove(null);
        void refresh({ background: true });
        return;
      }
      if (code === "TRIP_NOT_FOUND") {
        setMemberToRemove(null);
        checkAccess(error);
        return;
      }
      setActionError(
        `Could not remove ${memberToRemove.user.display_name}. Please try again.`,
      );
      setMemberToRemove(null);
    } finally {
      setActionLoading(false);
    }
  }

  const cancelling = canManage && pendingInvitations.some((inv) => inv.id === invitationToCancel?.id);

  function closeCancelInvitation() {
    setInvitationToCancel(null);
    setCancelInvitationError(null);
  }

  async function handleConfirmCancelInvitation() {
    if (!cancelling || !invitationToCancel || cancellingInvitation) return;
    const invitation = invitationToCancel;
    const name = invitation.invitee.display_name;
    setCancellingInvitation(true);
    setCancelInvitationError(null);
    const removeInvitation = () => {
      setPendingInvitations((current) => current.filter((inv) => inv.id !== invitation.id));
      // Supersede any list read that started before this change.
      setInvitationRequest((current) => current + 1);
    };
    try {
      await bffCancelInvitation(trip.id, invitation.id);
      removeInvitation();
      closeCancelInvitation();
      toast.success(`Invitation for ${name} cancelled.`);
    } catch (error) {
      const code = getApiErrorCode(error);
      if (code === "INVITATION_ERROR" || code === "INVITATION_NOT_FOUND") {
        // It was answered or cancelled elsewhere. Keep this tab mounted while the roster reloads.
        removeInvitation();
        closeCancelInvitation();
        setActionError(`The invitation for ${name} is no longer pending.`);
        void refresh({ background: true });
      } else if (code === "NOT_CAPTAIN" || code === "TRIP_TERMINAL") {
        closeCancelInvitation();
        void refresh({ background: true });
      } else if (code === "TRIP_NOT_FOUND") {
        closeCancelInvitation();
        checkAccess(error);
      } else {
        setCancelInvitationError(`Could not cancel the invitation for ${name}. Please try again.`);
      }
    } finally {
      setCancellingInvitation(false);
    }
  }

  function refreshInvitations() {
    setInvitationError(null);
    setLoadingInvitations(true);
    setInvitationRequest((current) => current + 1);
  }

  return (
    <div className="mx-auto max-w-[1000px] space-y-5 pt-2 @rail/trip:pt-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="trip-page-title">Members</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {members.length} {members.length === 1 ? "member" : "members"} in this trip
          </p>
        </div>
        {canManage && (
          <div className="flex flex-wrap gap-2 [&>button]:min-h-11">
            <Button variant="outline" onClick={() => setShowLink(true)}>
              <QrCode /> Invite by link
            </Button>
            <Button ref={inviteButtonRef} onClick={() => setShowInvite(true)}>
              <UserPlus className="size-3.5" />
              Invite
            </Button>
          </div>
        )}
      </header>

      {actionError && (
        <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          {actionError}
        </p>
      )}

      <div className="space-y-5">
        <ul aria-label="Trip members" className="divide-y border-y">
          {captain && <MemberRow member={captain} />}
          {others.map((member) => (
            <MemberRow key={member.membership_id} member={member}
              onRequestRemove={canManage ? setMemberToRemove : undefined} />
          ))}
        </ul>

        {/* Invitations change height as they load. Below this button they cannot move it under a finger. */}
        {canManage && captain && (
          <MemoizedTransferCaptaincy
            key={`${captain.membership_id}:${trip.updated_at}`}
            captainId={captain.membership_id}
            candidates={candidates}
            revision={trip.updated_at}
          />
        )}

        {canManage && pendingInvitations.length > 0 && (
          <section>
            <h2 className="font-semibold">Pending invitations · {pendingInvitations.length}</h2>
            <ul className="divide-y">
              {pendingInvitations.map((inv) => (
                <PendingInvitationRow key={inv.id} inv={inv} onRequestCancel={requestCancelInvitation} />
              ))}
            </ul>
          </section>
        )}
        {canManage && (
          // Keep the height of the loading line, or of the error during a retry. When this end of
          // the page gets shorter, a page scrolled that far shifts under the finger.
          <div ref={invitationStatusRef} className="min-h-5" style={{ minHeight: invitationStatusHeight }}>
            {loadingInvitations && (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Spinner /> Loading pending invitations...
              </div>
            )}
            {invitationError && (
              <ListReadError
                failure={invitationError}
                message="Could not load pending invitations."
                retry={() => {
                  setInvitationStatusHeight(invitationStatusRef.current?.offsetHeight);
                  refreshInvitations();
                }}
              />
            )}
          </div>
        )}
      </div>

      {data.my_membership.status === "ACTIVE" && data.my_membership.role === "MEMBER" && !isTerminal && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-muted-foreground">Leaving ends your access to this trip.</p>
          <LeaveTrip key={tripId} />
        </div>
      )}

      {showLink && canManage && (
        <InviteLinkDialog key={trip.id} tripId={trip.id} timeZone={trip.timezone} onClose={() => setShowLink(false)} />
      )}
      {showInvite && canManage && (
        <InviteMembersModal
          tripId={trip.id}
          onClose={() => setShowInvite(false)}
          onInvited={refreshInvitations}
        />
      )}

      <AlertDialog
        open={removing}
        onOpenChange={(open) => {
          if (!open && !actionLoading) setMemberToRemove(null);
        }}
      >
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogMedia className="bg-destructive/10 text-destructive">
              <UserMinus />
            </AlertDialogMedia>
            <AlertDialogTitle className="wrap-anywhere">
              Remove {memberToRemove?.user.display_name}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              They will lose access to this trip immediately. You can invite
              them back later. They can still manage their transfers in My payments.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="[&>button]:min-h-11">
            <AlertDialogCancel disabled={actionLoading}>
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={actionLoading}
              onClick={(e) => {
                e.preventDefault();
                void handleConfirmRemove();
              }}
            >
              {actionLoading ? "Removing..." : "Remove"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={cancelling}
        onOpenChange={(open) => {
          if (!open && !cancellingInvitation) closeCancelInvitation();
        }}
      >
        <AlertDialogContent
          size="sm"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const trigger = cancelTriggerRef.current;
            cancelTriggerRef.current = null;
            (trigger?.isConnected ? trigger : inviteButtonRef.current)?.focus();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogMedia className="bg-destructive/10 text-destructive">
              <MailX />
            </AlertDialogMedia>
            <AlertDialogTitle className="wrap-anywhere">
              Cancel invitation for {invitationToCancel?.invitee.display_name}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              They will no longer be able to join with this invitation.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {cancelInvitationError && (
            <p role="alert" className="text-sm text-destructive">{cancelInvitationError}</p>
          )}
          <AlertDialogFooter className="[&>button]:min-h-11">
            <AlertDialogCancel disabled={cancellingInvitation}>
              Keep invitation
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={cancellingInvitation}
              onClick={(e) => {
                e.preventDefault();
                void handleConfirmCancelInvitation();
              }}
            >
              {cancellingInvitation ? "Cancelling..." : "Cancel invitation"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
