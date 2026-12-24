import { ChevronRight, UserPlus } from "lucide-react";
import Link from "next/link";
import { useId } from "react";

import type { TripMemberItem } from "@/features/trips/domain/types";
import { UserAvatar } from "@/shared/ui/user-avatar";

type Props = {
  canEdit: boolean;
  tripId: string;
  members: TripMemberItem[];
};

const MAX_FEATURED_MEMBERS = 3;
const MAX_VISIBLE_AVATARS = 5;

export function OverviewMembersCard({ canEdit, tripId, members }: Props) {
  const captain = members.find((member) => member.role === "CAPTAIN");
  const others = members.filter((member) => member.membership_id !== captain?.membership_id);
  const featured = members.length <= 5 ? others : others.slice(0, MAX_FEATURED_MEMBERS);
  const crew = others.slice(featured.length, featured.length + MAX_VISIBLE_AVATARS);
  const overflow = others.length - featured.length - crew.length;
  const crewNames = useId();
  const href = `/trips/${tripId}/members`;

  return (
    <section className="min-w-0 space-y-2 [&_[data-slot=avatar-fallback]]:bg-card! dark:[&_[data-slot=avatar-fallback]]:bg-muted! [&_[data-slot=avatar-fallback]]:bg-none! [&_[data-slot=avatar-fallback]]:text-foreground!">
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-3">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          {members.length} {members.length === 1 ? "member" : "members"}
        </h2>
        {canEdit && (
          <Link href={href} className="inline-flex min-h-11 items-center gap-1.5 text-sm font-medium underline-offset-4 hover:underline">
            <UserPlus aria-hidden="true" className="size-4" />
            Invite
          </Link>
        )}
      </div>
      <ul className="grid gap-x-4 @min-[18rem]/overview:grid-cols-2 gap-y-2.5">
        {(captain ? [captain, ...featured] : featured).map(({ membership_id, role, user }) => (
          <li
            key={membership_id}
            data-member-row
            data-role={role === "CAPTAIN" ? "captain" : "featured"}
            className="flex min-w-0 items-center gap-2 text-sm"
          >
            <span aria-hidden="true" className="shrink-0"><UserAvatar user={user} className="size-8 text-xs" /></span>
            <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 wrap-anywhere">
              <span className="font-medium">{user.display_name}</span>
              {user.identify_tag && members.some((other) => other.user.id !== user.id && other.user.display_name === user.display_name) && (
                <span className="text-[0.8125rem] text-muted-foreground">@{user.identify_tag}</span>
              )}
              {role === "CAPTAIN" && <span className="text-[0.8125rem] text-muted-foreground">Captain</span>}
            </span>
          </li>
        ))}
      </ul>
      {crew.length > 0 && (
        <Link
          href={href}
          aria-describedby={crewNames}
          className="inline-flex min-h-11 max-w-full flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium underline-offset-4 hover:underline"
        >
          <span aria-hidden="true" className="flex flex-wrap gap-1">
            {crew.map(({ membership_id, user }) => (
              <span key={membership_id} data-member-row data-role="cluster" title={user.display_name}>
                <UserAvatar user={user} size="sm" />
              </span>
            ))}
          </span>
          <span id={crewNames} hidden>{crew.map(({ user }) => user.display_name).join(", ")}</span>
          <span className="inline-flex items-center gap-1">
            {overflow > 0 ? <>+{overflow} more<span className="sr-only"> members</span></> : "View all members"}
            <ChevronRight aria-hidden="true" className="size-4 shrink-0" />
          </span>
        </Link>
      )}
    </section>
  );
}
