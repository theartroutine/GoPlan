"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Check, ChevronDown, ChevronRight, House, LogOut, Settings, UserRound } from "lucide-react";
import { Popover as RadixPopover } from "radix-ui";

import { useAuth } from "@/features/auth/application/auth-context";
import { NotificationBell } from "@/features/notifications/presentation/notification-bell";
import { useDashboardTrips } from "@/features/trips/application/use-dashboard-trips";
import { formatDateOnly } from "@/features/trips/domain/date-only";
import { cn } from "@/shared/lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";

import { SidebarLogo } from "./sidebar-logo";

type TripGlobalHeaderProps = {
  tripId: string;
  name: string;
  status: string;
  secondaryLabel?: string;
  startDate?: string;
  endDate?: string;
  management?: ReactNode;
};

const control = "min-h-11 items-center gap-2 rounded-lg hover:bg-accent active:bg-muted aria-expanded:bg-accent";
const menuItem = cn(control, "flex w-full px-3 py-2 text-sm font-medium");
const panel = "max-w-(--radix-popover-content-available-width) max-h-[min(60dvh,var(--radix-popover-content-available-height))] overflow-y-auto overscroll-contain rounded-xl p-2";

function statusLabel(status: string) {
  return status.charAt(0) + status.slice(1).toLowerCase();
}

function tripDates(start: string, end: string) {
  const fullDate = { month: "short", day: "numeric", year: "numeric" } as const;
  if (start === end) return formatDateOnly(start, fullDate);
  const sameYear = start.slice(0, 4) === end.slice(0, 4);
  const sameMonth = start.slice(0, 7) === end.slice(0, 7);
  const first = formatDateOnly(start, { ...fullDate, year: sameYear ? undefined : "numeric" });
  const last = sameMonth ? `${Number(end.slice(8))}, ${end.slice(0, 4)}` : formatDateOnly(end, fullDate);
  return first + (sameMonth ? "–" : " – ") + last;
}

function TripChoices({ tripId, onSelect }: { tripId: string; onSelect: () => void }) {
  const { trips, loading, error, unavailable, hasMore, loadPage } = useDashboardTrips(null, "");

  return (
    <>
      {trips.map((trip) => (
        <Link
          key={trip.id}
          href={`/trips/${trip.id}/overview`}
          prefetch={false}
          onNavigate={onSelect}
          aria-current={trip.id === tripId ? "true" : undefined}
          className={cn(menuItem, "justify-between aria-[current=true]:bg-muted")}
        >
          <span className="wrap-anywhere">
            {trip.name}
            <small className="block truncate text-[0.8125rem] font-normal text-muted-foreground">
              {statusLabel(trip.status)}
            </small>
          </span>
          {trip.id === tripId && <Check aria-hidden className="size-4 shrink-0" />}
        </Link>
      ))}
      {loading && <p role="status" className="p-3 text-sm">Loading trips...</p>}
      {error && <p role="alert" className="p-3 text-sm text-destructive">{error}</p>}
      {(hasMore || error) && !unavailable && (
        <button type="button" className={menuItem} disabled={loading} onClick={loadPage}>
          {error ? "Try again" : "Load more trips"}
        </button>
      )}
      <Link href="/" prefetch={false} className={cn(menuItem, "justify-between")}>
        View all trips <ChevronRight aria-hidden className="size-4" />
      </Link>
    </>
  );
}

function TripSwitcher({ tripId, name, status, secondaryLabel }: TripGlobalHeaderProps) {
  const [open, setOpen] = useState(false);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        className={cn(control, "group flex min-w-0 flex-1 justify-center px-1 text-left @rail/trip:flex-initial @rail/trip:px-2")}
      >
        <span className="min-w-0">
          <span className="sr-only">Switch trip, </span>
          <span className="block truncate text-[0.9375rem] font-semibold tracking-tight @rail/trip:text-base">{name}</span>
          <small className="block truncate text-[0.8125rem] font-normal text-muted-foreground @rail/trip:hidden">
            {secondaryLabel ?? statusLabel(status)}
          </small>
        </span>
        <ChevronDown aria-hidden className="size-4 shrink-0 group-aria-expanded:rotate-180 motion-safe:transition-transform" />
      </PopoverTrigger>
      <PopoverContent aria-label="Switch trip" align="start" collisionPadding={16} className={panel}>
        {open && <TripChoices tripId={tripId} onSelect={() => setOpen(false)} />}
      </PopoverContent>
    </Popover>
  );
}

function ManageTrip({ children }: { children: ReactNode }) {
  const [mode, setMode] = useState<"closed" | "hover" | "pinned">("closed");
  const group = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const id = useId();
  const open = mode !== "closed";

  useEffect(() => {
    if (!open) return;
    const root = group.current;
    // The action triggers own portaled confirmations. Let the active dialog
    // handle focus, outside clicks and Escape until it returns to its trigger.
    function confirming() {
      return root?.querySelector('[aria-haspopup="dialog"][aria-expanded="true"]');
    }
    function closeOutside(event: Event) {
      if (event.target instanceof Node && !root?.contains(event.target) && !confirming()) setMode("closed");
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || confirming() || event.defaultPrevented) return;
      setMode("closed");
      if (root?.contains(document.activeElement)) trigger.current?.focus();
    }
    document.addEventListener("pointerdown", closeOutside, true);
    document.addEventListener("focusin", closeOutside);
    document.addEventListener("keydown", escape);
    return () => {
      clearTimeout(closeTimer.current);
      document.removeEventListener("pointerdown", closeOutside, true);
      document.removeEventListener("focusin", closeOutside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  return (
    <div
      ref={group}
      className="relative hidden shrink-0 @rail/trip:block"
      onMouseEnter={() => {
        clearTimeout(closeTimer.current);
        setMode((current) => current === "closed" ? "hover" : current);
      }}
      onMouseLeave={() => {
        if (mode === "hover") {
          closeTimer.current = setTimeout(() => setMode((current) => current === "hover" ? "closed" : current), 180);
        }
      }}
    >
      <button
        ref={trigger}
        type="button"
        aria-controls={open ? id : undefined}
        aria-expanded={open}
        onClick={() => setMode(mode === "pinned" ? "closed" : "pinned")}
        className={cn(control, "group flex px-2")}
      >
        Manage trip <ChevronDown aria-hidden className="size-4 group-aria-expanded:rotate-180 motion-safe:transition-transform" />
      </button>
      {open && (
        <div
          id={id}
          className="absolute top-full right-0 z-40 w-52 pt-1"
          onFocusCapture={() => setMode("pinned")}
          onClickCapture={() => setMode("pinned")}
        >
          <div className="max-h-[calc(var(--usable-height)-5rem)] overflow-y-auto overscroll-contain rounded-xl border bg-card p-2 shadow-md">
            {children}
          </div>
        </div>
      )}
    </div>
  );
}

function PersonalLinks({ inAccount = false }: { inAccount?: boolean }) {
  const item = inAccount ? menuItem : cn(control, "flex px-3");
  return (
    <div className={inAccount ? "border-b @min-[72rem]/trip:hidden" : "hidden @min-[72rem]/trip:flex"}>
      <Link href="/friends" className={item}>Friends</Link>
      <Link href="/payments" className={item}>My payments</Link>
    </div>
  );
}

function AccountMenu() {
  const { logout } = useAuth();
  const router = useRouter();
  const [loggingOut, setLoggingOut] = useState(false);

  async function handleLogout() {
    setLoggingOut(true);
    await logout();
    router.replace("/login");
  }

  return (
    <Popover>
      <PopoverTrigger aria-label="Account" title="Account" className={cn(control, "hidden min-w-11 shrink-0 justify-center px-2 @rail/trip:flex")}>
        <UserRound aria-hidden className="size-5" />
        <span className="hidden items-center gap-2 @min-[78rem]/trip:flex">Account <ChevronDown aria-hidden className="size-4" /></span>
      </PopoverTrigger>
      {/* Keep the content inside the trip container so the same width query moves both links. */}
      <RadixPopover.Content aria-label="Account" align="end" sideOffset={4} collisionPadding={16}
        className={cn(panel, "z-50 hidden w-52 border bg-card shadow-md @rail/trip:block")}>
        <PersonalLinks inAccount />
        <Link href="/profile" className={menuItem}><UserRound aria-hidden className="size-4" /> Profile</Link>
        <Link href="/settings" className={menuItem}><Settings aria-hidden className="size-4" /> Settings</Link>
        <button type="button" className={cn(menuItem, "text-destructive")} onClick={handleLogout} disabled={loggingOut}>
          <LogOut aria-hidden className="size-4" /> {loggingOut ? "Logging out..." : "Log out"}
        </button>
      </RadixPopover.Content>
    </Popover>
  );
}

export function TripGlobalHeader(props: TripGlobalHeaderProps) {
  return (
    <header className="flex min-h-14 shrink-0 items-center gap-1 border-b bg-background px-3 @max-[18rem]/trip:px-1 py-1 text-sm font-medium @rail/trip:min-h-16 @rail/trip:py-0 @rail/trip:pl-0 @min-[64rem]/trip:gap-2 @min-[64rem]/trip:pr-6">
      <div className="flex shrink-0 items-center @rail/trip:w-(--trip-rail-width) @rail/trip:self-stretch @rail/trip:border-r @rail/trip:px-4">
        <Link href="/" prefetch={false} className={cn(control, "flex min-w-[44px] shrink-0 text-[0.8125rem] installed:hidden @rail/trip:px-3")}>
          <span className="flex items-center gap-1 @rail/trip:hidden"><ArrowLeft aria-hidden className="size-5" />
            {/* Enlarged text leaves room for the arrow or the trip name, not both labels. */}
            <span className="@max-[18rem]/trip:sr-only">My trips</span>
          </span>
          <SidebarLogo isCollapsed={false} className="hidden px-0 @rail/trip:flex" />
        </Link>
        <Link
          href="/" prefetch={false} aria-label="Back to dashboard" title="Back to dashboard"
          className={cn(control, "hidden size-11 shrink-0 justify-center installed:flex")}
        >
          <House aria-hidden className="size-5" />
        </Link>
      </div>
      <TripSwitcher {...props} />
      {props.startDate && props.endDate && (
        <span className="hidden shrink-0 text-[0.8125rem] font-normal text-muted-foreground tabular-nums @rail/trip:block">
          {tripDates(props.startDate, props.endDate)}
        </span>
      )}
      <span className="ml-auto hidden shrink-0 px-2 text-[0.8125rem] text-muted-foreground @rail/trip:block">
        {statusLabel(props.status)}
      </span>
      {props.management && <ManageTrip key={props.status}>{props.management}</ManageTrip>}
      <nav aria-label="Global" className="hidden shrink-0 items-center border-l @rail/trip:flex">
        <Link href="/" prefetch={false} className={cn(control, "flex px-3")}>My trips</Link>
        <PersonalLinks />
      </nav>
      <div className="shrink-0"><NotificationBell /></div>
      <AccountMenu />
    </header>
  );
}
