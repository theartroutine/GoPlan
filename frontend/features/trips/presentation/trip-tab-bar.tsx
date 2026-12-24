"use client";

import {
  CalendarDays,
  ChartColumn,
  Clapperboard,
  FileText,
  Images,
  LayoutDashboard,
  ListChecks,
  Menu,
  MessageCircle,
  Users,
  Wallet,
  X,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";

import { cn } from "@/shared/lib/utils";
import { Dialog, DialogClose, DialogContent, DialogTitle, DialogTrigger } from "@/shared/ui/dialog";
import { pendingAction, useTripAttention } from "./trip-attention";
import { useTripContext } from "./trip-context";

const overview = { label: "Overview", path: "overview", icon: LayoutDashboard };
const timeline = { label: "Timeline", path: "timeline", icon: CalendarDays };
const frequent = [
  { label: "Expenses", path: "expenses", icon: Wallet },
  { label: "Chat", path: "chat", icon: MessageCircle },
];
const members = { label: "Members", path: "members", icon: Users };
const polls = { label: "Polls", path: "polls", icon: ChartColumn };
const timelineTools = [
  { label: "Checklist", path: "checklist", icon: ListChecks },
  { label: "Documents", path: "documents", icon: FileText },
];
const media = [
  { label: "Photos", path: "photos", icon: Images },
  { label: "Memories", path: "memories", icon: Clapperboard },
];
const organize = [polls, ...timelineTools, members];
const secondary = [...organize, ...media];

export function secondaryTripLabel(path: string) {
  return secondary.find((tab) => tab.path === path)?.label;
}

const itemClass =
  "relative flex items-center wrap-anywhere font-medium hover:bg-muted active:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 motion-safe:transition-colors";
// The non-interactive scroll region receives focus after navigation. Indicate
// the keyboard destination locally instead of outlining the entire workspace.
const activeClass = "font-semibold text-foreground group-has-[>main:focus-visible]/workspace:underline underline-offset-4";
// Labels keep their full requested size and stay whole. Only when five no longer
// fit does the row wrap, with fixed icons so the bar gets no taller.
const dockClass =
  "min-h-[60px] min-w-fit flex-1 flex-col justify-center gap-1 py-1.5 text-center text-xs leading-tight whitespace-nowrap @max-[18rem]/trip:tracking-tight @max-[15.5rem]/trip:gap-0.5 @max-[15.5rem]/trip:py-1 @max-[15.5rem]/trip:[&_svg]:size-[20px] @min-[28.125rem]/trip:text-[0.8125rem]";
const dockMarker =
  "after:absolute after:-top-px after:h-[3px] after:w-8 after:rounded-b-sm after:bg-current @rail/trip:after:hidden";
const railClass =
  "@rail/trip:min-h-11 @rail/trip:flex-none @rail/trip:flex-row @rail/trip:justify-start @rail/trip:gap-3 @rail/trip:rounded-lg @rail/trip:px-3 @rail/trip:py-1.5 @rail/trip:text-left @rail/trip:text-sm @rail/trip:whitespace-normal @rail/trip:aria-[current=page]:bg-muted";
const linkStyles = {
  primary: cn(dockClass, railClass),
  dock: cn(dockClass, "@rail/trip:hidden"),
  rail: cn(railClass, "hidden @rail/trip:flex"),
  child: "ml-6 min-h-11 rounded-lg pr-2 pl-[18px] text-sm aria-[current=page]:bg-muted",
  sheet: "min-h-12 gap-2.5 rounded-lg p-2 text-[0.9375rem] aria-[current=page]:bg-muted",
};

function revealItem(item: Element | null) {
  item?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
}

function TripNavigation({ tripId, pathname }: { tripId: string; pathname: string }) {
  const attention = useTripAttention();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const ownsEntry = useRef(false);
  const base = `/trips/${tripId}/`;
  const current = pathname.slice(base.length).split("/")[0];
  const inMenu = !!secondaryTripLabel(current);

  // Consume the same-URL entry once, even if Escape and a resize arrive
  // before the browser completes the asynchronous history traversal.
  const dismissMenu = useCallback(() => {
    setOpen(false);
    if (!ownsEntry.current) return;
    ownsEntry.current = false;
    if (window.history.state?.tripMenu === pathname && window.location.pathname === pathname) {
      window.history.back();
    }
  }, [pathname]);

  useEffect(() => {
    const onPop = (event: PopStateEvent) => {
      const button = trigger.current;
      const show = !!button && event.state?.tripMenu === pathname && getComputedStyle(button).display !== "none";
      ownsEntry.current = show;
      setOpen(show);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [pathname]);

  useEffect(() => {
    const button = trigger.current;
    const shell = button?.closest(".trip-shell");
    if (!open || !button || !shell) return;
    const observer = new ResizeObserver(() => {
      if (getComputedStyle(button).display === "none") dismissMenu();
    });
    observer.observe(shell);
    return () => observer.disconnect();
  }, [dismissMenu, open]);

  function destination(tab: typeof members, placement: keyof typeof linkStyles) {
    const sheet = placement === "sheet";
    const child = placement === "child";
    const active = current === tab.path;
    const action = pendingAction(attention?.counts, tab.path);
    const descriptionId = `pending-${placement}-${tab.path}`;
    return (
      <Link
        key={tab.path}
        ref={active && !sheet ? revealItem : undefined}
        href={base + tab.path}
        scroll={false}
        replace={sheet}
        onNavigate={sheet ? (event) => {
          if (pathname === base + tab.path) {
            event.preventDefault();
            dismissMenu();
          } else {
            // Link replaces the menu entry with the destination.
            ownsEntry.current = false;
            setOpen(false);
          }
        } : undefined}
        aria-current={active ? "page" : undefined}
        aria-describedby={action ? descriptionId : undefined}
        className={cn(
          itemClass,
          linkStyles[placement],
          active && activeClass,
          active && (placement === "primary" || placement === "dock") && dockMarker,
        )}
      >
        <span className={child ? "absolute left-1" : "relative shrink-0"}>
          {!child && <tab.icon aria-hidden="true" className="size-5 @rail/trip:size-[18px]" />}
          {action && (
            <>
              <span
                aria-hidden
                className={cn(
                  "block size-2 rounded-full bg-success ring-2 ring-background",
                  !child && "absolute -top-1 -right-1.5",
                )}
              />
              <span id={descriptionId} hidden>{action.description}: {action.count}</span>
            </>
          )}
        </span>
        {tab.label}
      </Link>
    );
  }

  return (
    <nav
      aria-label="Trip"
      className="order-last flex shrink-0 border-t bg-background px-1 @rail/trip:order-first @rail/trip:w-(--trip-rail-width) @rail/trip:flex-col @rail/trip:gap-3 @rail/trip:overflow-y-auto @rail/trip:border-t-0 @rail/trip:border-r @rail/trip:p-4"
    >
      <div className="flex min-w-0 flex-1 flex-wrap @max-[18rem]/trip:gap-x-[5px] @rail/trip:flex-none @rail/trip:flex-nowrap @rail/trip:flex-col @rail/trip:gap-0.5">
        {destination(overview, "primary")}
        {destination(timeline, "dock")}
        <div role="group" aria-labelledby="trip-timeline-heading" className="hidden flex-col gap-0.5 @rail/trip:flex">
          <h2 id="trip-timeline-heading" className="flex min-h-11 items-center gap-3 px-3 text-sm font-medium text-muted-foreground">
            <CalendarDays aria-hidden="true" className="size-[18px] shrink-0" />
            Timeline
          </h2>
          {destination({ ...timeline, label: "Schedule" }, "child")}
          {timelineTools.map((tab) => destination(tab, "child"))}
        </div>
        {frequent.map((tab) => destination(tab, "primary"))}
        {destination(members, "rail")}
        <Dialog open={open} onOpenChange={(next) => {
          if (next) {
            window.history.pushState({ tripMenu: pathname }, "");
            ownsEntry.current = true;
            setOpen(true);
          } else {
            dismissMenu();
          }
        }}>
          <DialogTrigger
            ref={trigger}
            aria-current={inMenu ? "true" : undefined}
            className={cn(itemClass, dockClass, "@rail/trip:hidden", inMenu && activeClass, inMenu && dockMarker)}
          >
            <Menu aria-hidden="true" className="size-5" />
            Menu
          </DialogTrigger>
          <DialogContent
            aria-describedby={undefined}
            showCloseButton={false}
            style={{
              top: "auto",
              bottom: "calc(100% - var(--window-top, 0px) - var(--window-height, 100dvh))",
              width: "calc(100% - var(--safe-left) - var(--safe-right))",
              maxHeight: "calc(var(--usable-height) + var(--safe-bottom) - 1rem)",
            }}
            className="max-w-[520px] translate-y-0 scroll-pt-16 overscroll-contain rounded-t-[18px] rounded-b-none border-0 px-4 pt-0 pb-[max(1.25rem,var(--safe-bottom))] sm:max-w-[520px] motion-reduce:animate-none!"
          >
            <header className="sticky top-0 z-10 flex items-center justify-between bg-background py-2 pl-2">
              <DialogTitle>Trip menu</DialogTitle>
              <DialogClose aria-label="Close menu" className="grid size-11 place-items-center rounded-lg hover:bg-muted active:bg-muted">
                <X aria-hidden="true" className="size-5" />
              </DialogClose>
            </header>
            {[
              { title: "Organize", tabs: organize },
              { title: "Media", tabs: media },
            ].map(({ title, tabs }) => (
              <section key={title}>
                <h3 className="mb-1 px-2 text-[0.8125rem] font-medium text-muted-foreground">{title}</h3>
                <div className="grid gap-x-2 gap-y-1 min-[21rem]:grid-cols-2">
                  {tabs.map((tab) => destination(tab, "sheet"))}
                </div>
              </section>
            ))}
          </DialogContent>
        </Dialog>
      </div>
      <div className="hidden flex-col gap-0.5 border-t pt-3 @rail/trip:flex">
        {[polls, ...media].map((tab) => destination(tab, "rail"))}
      </div>
    </nav>
  );
}

export function TripTabBar() {
  const { tripId, data } = useTripContext();
  const pathname = usePathname();
  if (data?.my_membership.status !== "ACTIVE" || data.trip.id !== tripId) return null;
  // The trip root redirects to Overview. A menu opened on that short-lived
  // entry would lose its history entry and close as the redirect resolves.
  if (pathname === `/trips/${tripId}`) return null;
  return <TripNavigation key={pathname} tripId={tripId} pathname={pathname} />;
}
