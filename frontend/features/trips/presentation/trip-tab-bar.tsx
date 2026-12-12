"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";

import { bffLeaveTrip } from "@/features/trips/infrastructure/trips-api";
import { useTripContext } from "@/features/trips/presentation/trip-context";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/shared/ui/alert-dialog";
import { Button } from "@/shared/ui/button";

const TABS = [
  { label: "Overview", path: "overview" },
  { label: "Member", path: "members" },
  { label: "Timeline", path: "timeline" },
  { label: "Expenses", path: "expenses" },
  { label: "Photos", path: "photos" },
  { label: "Memories", path: "memories" },
  { label: "Chat", path: "chat" },
] as const;

// A direct link can open a tab beyond the visible part of the strip.
function revealItem(item: Element | null) {
  item?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
}

export function TripTabBar() {
  const { tripId, data } = useTripContext();
  const pathname = usePathname();
  const router = useRouter();
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [leaveError, setLeaveError] = useState<string | null>(null);

  if (!data) return null;

  const { trip, my_membership } = data;
  const isCaptain = my_membership.role === "CAPTAIN";
  const isTerminal = trip.status === "COMPLETED" || trip.status === "CANCELLED";
  const canLeave = !isCaptain && !isTerminal;

  async function handleLeave() {
    if (leaving) return;
    setLeaving(true);
    setLeaveError(null);
    try {
      await bffLeaveTrip(tripId);
      router.push("/");
    } catch {
      setLeaveError("Could not leave trip.");
      setLeaving(false);
    }
  }

  return (
    <nav
      aria-label="Trip"
      className="flex h-full w-full items-center overflow-x-auto pr-1"
      onFocus={(event) => {
        if (event.currentTarget.contains(event.target)) {
          revealItem(event.target);
        }
      }}
    >
      <div className="flex h-full flex-1">
        {TABS.map((tab) => {
          const href = `/trips/${tripId}/${tab.path}`;
          const isActive = pathname.startsWith(href);
          return (
            <Link
              key={tab.path}
              ref={isActive ? revealItem : undefined}
              href={href}
              aria-current={isActive ? "page" : undefined}
              className={`flex h-full scroll-mx-1 items-center whitespace-nowrap border-b-2 px-3 text-sm font-medium transition-colors ${
                isActive
                  ? "border-primary text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              }`}
            >
              {tab.label}
            </Link>
          );
        })}
      </div>

      {canLeave && (
        <AlertDialog
          open={confirmLeave}
          onOpenChange={(open) => {
            if (leaving) return;
            setLeaveError(null);
            setConfirmLeave(open);
          }}
        >
          <AlertDialogTrigger asChild>
            <button
              type="button"
              className="ml-auto h-full shrink-0 border-b-2 border-transparent px-3 text-sm font-medium text-destructive hover:underline"
            >
              Leave Trip
            </button>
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
      )}
    </nav>
  );
}
