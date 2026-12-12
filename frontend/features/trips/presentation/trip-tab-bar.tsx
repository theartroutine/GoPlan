"use client";

import {
  CalendarDays,
  Clapperboard,
  Images,
  LayoutDashboard,
  LogOut,
  MessageCircle,
  Users,
  Wallet,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { getApiErrorCode } from "@/shared/http/api-errors";

import { pendingAction, useTripAttention } from "./trip-attention";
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
  { label: "Overview", path: "overview", icon: LayoutDashboard },
  { label: "Member", path: "members", icon: Users },
  { label: "Timeline", path: "timeline", icon: CalendarDays },
  { label: "Expenses", path: "expenses", icon: Wallet },
  { label: "Photos", path: "photos", icon: Images },
  { label: "Memories", path: "memories", icon: Clapperboard },
  { label: "Chat", path: "chat", icon: MessageCircle },
] as const;

const itemClass =
  "flex min-h-11 min-w-11 flex-1 flex-col items-center justify-center gap-0.5 rounded-lg whitespace-nowrap focus-visible:outline-2 focus-visible:-outline-offset-2 transition-colors motion-reduce:transition-none @min-[32rem]:min-w-max @min-[51rem]:flex-none @min-[51rem]:flex-row @min-[51rem]:gap-1.5 @min-[51rem]:px-3";

// Keep direct links and keyboard focus visible even at extreme zoom.
function revealItem(item: Element | null) {
  item?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
}

export function TripTabBar() {
  const { tripId, data, refresh } = useTripContext();
  const attention = useTripAttention();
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
    } catch (error) {
      if (getApiErrorCode(error) === "CAPTAIN_CANNOT_LEAVE") {
        toast.error("You’re the captain. Transfer captaincy in Members before leaving.");
        router.push(`/trips/${tripId}/members`);
        await refresh();
        return;
      }
      setLeaveError("Could not leave trip.");
      setLeaving(false);
    }
  }

  return (
    <nav
      aria-label="Trip"
      className="grid grid-cols-[repeat(4,minmax(max-content,1fr))] overflow-x-auto py-1 text-[0.6875rem] @min-[16rem]:text-xs @min-[32rem]:flex @min-[51rem]:text-sm"
      onFocus={(event) => {
        if (event.currentTarget.contains(event.target)) {
          revealItem(event.target);
        }
      }}
    >
      {TABS.map((tab) => {
        const href = `/trips/${tripId}/${tab.path}`;
        const action = pendingAction(attention?.counts, tab.path);
        const isActive = pathname.startsWith(href);
        return (
          <Link
            key={tab.path}
            ref={isActive ? revealItem : undefined}
            href={href}
            aria-describedby={action ? `pending-${tab.path}` : undefined}
            aria-current={isActive ? "page" : undefined}
            className={`${itemClass} ${
              isActive
                ? "bg-accent font-semibold text-accent-foreground"
                : "font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
            }`}
          >
            <span className="relative">
              <tab.icon aria-hidden="true" className="size-4" />
              {action && (
                <>
                  <span aria-hidden="true" className="absolute -top-1 -right-1.5 size-2 rounded-full bg-emerald-700 ring-2 ring-background dark:bg-emerald-400" />
                  <span id={`pending-${tab.path}`} hidden>{action.description}: {action.count}</span>
                </>
              )}
            </span>
            {tab.label}
          </Link>
        );
      })}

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
              className={`${itemClass} font-medium text-destructive hover:bg-destructive/10 @min-[51rem]:ml-auto`}
            >
              <LogOut aria-hidden="true" className="size-4" />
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
