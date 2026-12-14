"use client";

import type { ReactNode } from "react";

import type { FriendUser } from "@/features/friends/domain/types";
import { UserAvatar } from "@/shared/ui/user-avatar";

type FriendCardProps = {
  user: FriendUser;
  actions?: ReactNode;
};

export function FriendCard({ user, actions }: FriendCardProps) {
  return (
    <div role="group" aria-label={user.display_name} className="flex flex-wrap items-center gap-3 py-4">
      <UserAvatar user={user} size="lg" />
      <div className="min-w-0 flex-[1_1_8rem] wrap-anywhere">
        <p className="font-semibold leading-snug">{user.display_name}</p>
        <p className="mt-1 text-sm text-muted-foreground">
          {user.identify_tag}
        </p>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2 max-sm:has-[button+button]:w-full max-sm:[&>button]:flex-1">{actions}</div>}
    </div>
  );
}
