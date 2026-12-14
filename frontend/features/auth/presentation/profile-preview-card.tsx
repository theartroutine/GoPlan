"use client";

import { UserAvatar } from "@/shared/ui/user-avatar";

type ProfilePreviewCardProps = {
  firstName: string;
  lastName: string;
  identifyName: string;
};

export function ProfilePreviewCard({ firstName, lastName, identifyName }: ProfilePreviewCardProps) {
  const trimmedFirst = firstName.trim();
  const trimmedLast = lastName.trim();
  const displayName = [trimmedFirst, trimmedLast].filter(Boolean).join(" ");
  const identifyTag = `${identifyName || "yourname"}#••••••`;

  return (
    <div className="space-y-2 border-t pt-4">
      <p className="text-sm font-medium">How friends will see you</p>
      <div className="flex items-center gap-3">
        <UserAvatar
          user={{ avatar_url: null, display_name: displayName || "Your name", identify_tag: identifyTag }}
          size="lg"
        />
        <div className="min-w-0 wrap-anywhere">
          <p className="font-semibold leading-snug">{displayName || "Your name"}</p>
          <p className="text-sm text-muted-foreground">{identifyTag}</p>
        </div>
      </div>
      <p className="text-[0.8125rem] text-muted-foreground">
        Share your full tag, including the code GoPlan adds.
      </p>
    </div>
  );
}
