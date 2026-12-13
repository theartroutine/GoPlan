"use client";

import { useEffect, useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Crown, LogOut, QrCode, UserMinus, UserPlus } from "lucide-react";

import type { TripInvitation, TripMemberItem } from "@/features/trips/domain/types";
import {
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

function CaptainSpotlight({ member, children }: { member: TripMemberItem; children?: ReactNode }) {
  return (
    <div className="relative overflow-hidden rounded-lg border border-amber-200/80 bg-amber-50/60 px-3 py-3 sm:px-4">
      <div className="flex items-center gap-4">
        <div className="relative shrink-0">
          <UserAvatar
            user={member.user}
            size="default"
            className="ring-2 ring-white shadow-sm"
          />
          <span
            aria-hidden="true"
            className="absolute -right-1 -top-1 flex size-5 items-center justify-center rounded-full bg-amber-500 text-white shadow-sm ring-2 ring-white"
          >
            <Crown className="size-3" />
          </span>
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold leading-tight">
            {member.user.display_name}
          </p>
          <p className="mt-1 text-[10px] font-bold uppercase tracking-[0.2em] text-amber-700">
            Captain
          </p>
        </div>
      </div>
      {children}
    </div>
  );
}

function MemberTile({
  member,
  onRequestRemove,
}: {
  member: TripMemberItem;
  onRequestRemove?: () => void;
}) {
  return (
    <div
      className="group relative flex min-h-16 items-center gap-3 rounded-lg border border-border/60 bg-background px-3 py-3 transition-colors hover:border-border hover:bg-muted/35"
      title={
        member.user.identify_tag
          ? `${member.user.display_name} · @${member.user.identify_tag}`
          : member.user.display_name
      }
    >
      <UserAvatar
        user={member.user}
        size="default"
        className="shrink-0 ring-2 ring-white"
      />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium leading-tight">
          {member.user.display_name}
        </p>
        {member.user.identify_tag && (
          <p className="mt-1 truncate text-xs text-muted-foreground">
            @{member.user.identify_tag}
          </p>
        )}
      </div>
      {onRequestRemove && (
        <button
          type="button"
          onClick={onRequestRemove}
          aria-label={`Remove ${member.user.display_name}`}
          className="flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-colors hover:bg-destructive/10 hover:text-destructive focus-visible:opacity-100 group-hover:opacity-100 any-pointer-coarse:size-11 any-pointer-coarse:opacity-100 [@media(hover:none)]:opacity-100"
        >
          <UserMinus className="size-3.5" />
        </button>
      )}
    </div>
  );
}

function PendingInvitationRow({ inv }: { inv: TripInvitation }) {
  const invitee = { ...inv.invitee, avatar_url: null };
  return (
    <li className="flex items-center gap-3 rounded-xl border border-dashed border-border/70 bg-white/50 px-3 py-2.5">
      <div className="rounded-full border-2 border-dashed border-border/70 p-0.5">
        <UserAvatar user={invitee} size="sm" className="opacity-80" />
      </div>
      <p className="min-w-0 flex-1 truncate text-sm">
        {inv.invitee.display_name}
      </p>
      <span className="shrink-0 rounded-full bg-muted/60 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
        Pending
      </span>
    </li>
  );
}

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
          <AlertDialogDescription>You will lose access to this trip.</AlertDialogDescription>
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

const InviteLinkDialog = dynamic(() =>
  import("@/features/trips/presentation/invite-link-dialog").then(module => module.InviteLinkDialog),
);

export function MembersTab() {
  const { tripId, data, refresh } = useTripContext();
  const [pendingInvitations, setPendingInvitations] = useState<TripInvitation[]>([]);
  const [invitationError, setInvitationError] = useState<ReadFailure | null>(null);
  const [invitationRequest, setInvitationRequest] = useState(0);
  const [loadingInvitations, setLoadingInvitations] = useState(true);
  const checkAccess = useTripListAccessCheck();
  const [showLink, setShowLink] = useState(false);
  const [showInvite, setShowInvite] = useState(false);
  const [actionLoading, setActionLoading] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [memberToRemove, setMemberToRemove] = useState<TripMemberItem | null>(null);

  const isCaptain = data?.my_membership.status === "ACTIVE" && data.my_membership.role === "CAPTAIN";
  const isTerminal =
    data?.trip.status === "COMPLETED" || data?.trip.status === "CANCELLED";

  const roster = data?.members.map((member) => member.membership_id).join(",");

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

  if (!data) return null;

  const { trip, members } = data;
  const captain = members.find((m) => m.role === "CAPTAIN");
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
      if (getApiErrorCode(error) === "PERMISSION_DENIED") {
        await refresh();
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

  function refreshInvitations() {
    setInvitationError(null);
    setLoadingInvitations(true);
    setInvitationRequest((current) => current + 1);
  }

  return (
    <div className="space-y-5">
      <header className="flex flex-col gap-3 border-b border-border/70 pb-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Members</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {members.length} {members.length === 1 ? "member" : "members"} in this trip
          </p>
        </div>
        {canManage && (
          <div className="flex gap-2 any-pointer-coarse:[&>button]:min-h-11">
            <Button size="sm" variant="outline" onClick={() => setShowLink(true)}>
              <QrCode /> Invite by link
            </Button>
            <Button size="sm" onClick={() => setShowInvite(true)} className="gap-1.5 shadow-sm">
              <UserPlus className="size-3.5" />
              Invite
            </Button>
          </div>
        )}
      </header>

      {actionError && (
        <p className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          {actionError}
        </p>
      )}

      <div className="space-y-5">
        {captain && (
          <CaptainSpotlight member={captain}>
            {canManage && (
              <div className="mt-3 border-t border-amber-200/80 pt-3">
                <TransferCaptaincy
                  key={`${captain.membership_id}:${trip.updated_at}`}
                  captainId={captain.membership_id}
                  candidates={others.filter((member) => member.can_receive_captaincy)}
                  revision={trip.updated_at}
                />
              </div>
            )}
          </CaptainSpotlight>
        )}

        {others.length > 0 && (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {others.map((m) => (
              <MemberTile
                key={m.membership_id}
                member={m}
                onRequestRemove={
                  canManage
                    ? () => setMemberToRemove(m)
                    : undefined
                }
              />
            ))}
          </div>
        )}

        {canManage && loadingInvitations && (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Spinner /> Loading pending invitations...
          </div>
        )}
        {canManage && invitationError && (
          <ListReadError
            failure={invitationError}
            message="Could not load pending invitations."
            retry={refreshInvitations}
          />
        )}
        {canManage && pendingInvitations.length > 0 && (
          <section>
            <div className="mb-2.5 flex items-center gap-3">
              <span className="text-[10px] font-bold uppercase tracking-[0.18em] text-muted-foreground">
                Pending
              </span>
              <span className="h-px flex-1 bg-gradient-to-r from-border/70 to-transparent" />
              <span className="text-[10px] font-semibold text-muted-foreground">
                {pendingInvitations.length}
              </span>
            </div>
            <ul className="space-y-2">
              {pendingInvitations.map((inv) => (
                <PendingInvitationRow key={inv.id} inv={inv} />
              ))}
            </ul>
          </section>
        )}
      </div>

      {data.my_membership.status === "ACTIVE" && data.my_membership.role === "MEMBER" && !isTerminal && (
        <div className="border-t pt-3">
          <LeaveTrip key={tripId} />
        </div>
      )}

      {showLink && canManage && (
        <InviteLinkDialog key={trip.id} tripId={trip.id} onClose={() => setShowLink(false)} />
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
            <AlertDialogTitle>
              Remove {memberToRemove?.user.display_name}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              They will lose access to this trip immediately. You can invite
              them back later.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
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
    </div>
  );
}
