import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowRight, ChevronDown, Images, Route, Wallet, type LucideIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";

import { formatExpenseMoney } from "@/features/trips/domain/expenses-money";
import type { TripStatus } from "@/features/trips/domain/types";
import { Button } from "@/shared/ui/button";
import { OverviewDayRuler } from "./overview-day-ruler";
import { useTodayDisclosure } from "./overview-day-ruler-state";
import { useTimelineActions } from "./use-timeline-actions";
import { OverviewPlanning } from "./overview-planning";
import { useExpensesData, useTimelineData } from "@/features/trips/presentation/trip-tab-data";
import { TripToday } from "./trip-today";

type StepProps = {
  children?: ReactNode;
  title: string;
  detail?: ReactNode;
  icon: LucideIcon;
  href: string;
  action: string;
  secondary?: { href: string; text: ReactNode };
};

function Step({ title, detail, icon: Icon, href, action, secondary, children }: StepProps) {
  return (
    <section className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center sm:gap-4">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <span className="hidden size-10 shrink-0 items-center justify-center rounded-lg bg-muted sm:flex">
          <Icon aria-hidden="true" className="size-5" />
        </span>
        <div className="min-w-0 space-y-0.5" aria-live="polite">
          <h2 className="line-clamp-2 text-lg font-semibold leading-snug wrap-anywhere">{title}</h2>
          {detail && <p className="text-sm text-foreground/75">{detail}</p>}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 sm:max-w-[55%]">
        <Button asChild className="min-h-11 rounded-lg shadow-none">
          <Link href={href} prefetch={false}>{action}<ArrowRight aria-hidden="true" /></Link>
        </Button>
        {children}
        {secondary && (
          <Link
            className="inline-flex min-h-11 items-center gap-1 text-sm font-medium underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2"
            href={secondary.href}
            prefetch={false}
          >
            {secondary.text}
          </Link>
        )}
      </div>
    </section>
  );
}

// Keep an open day or activity draft alive if another device starts the trip.
function ActiveStep({ tripId, status, canEdit, now }: NextStepProps) {
  const read = useTimelineData();
  const actions = useTimelineActions(tripId, read);
  const area = useRef<HTMLDivElement>(null);
  const lastControl = useRef("");
  const height = useRef(0);
  const checking = read.loading || read.preview;

  // Retire the old schedule while permissions are rechecked, but preserve
  // its space and return keyboard users to a still-authorized control.
  useLayoutEffect(() => {
    const element = area.current;
    if (!element) return;
    if (checking) {
      element.style.minHeight = height.current ? `${height.current}px` : "";
      return;
    }
    element.style.minHeight = "";
    if (lastControl.current && document.activeElement === document.body && !read.error) {
      const target = document.getElementById(lastControl.current);
      if (target && element.contains(target)) target.focus({ preventScroll: true });
    }
    lastControl.current = "";
    const measure = () => { height.current = element.offsetHeight; };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [checking, read.error]);

  return (
    <div ref={area} onFocusCapture={(event) => {
      if (event.currentTarget.contains(event.target)) lastControl.current = event.target.id;
    }}>
      {status === "PLANNING" || (canEdit && actions.hasDraft) ? (
        <OverviewPlanning tripId={tripId} canEdit={canEdit} read={read} actions={actions} />
      ) : (
        <OngoingStep read={read} href={`/trips/${tripId}/timeline`} now={now} />
      )}
    </div>
  );
}

function OngoingStep({ read, href, now }: {
  read: ReturnType<typeof useTimelineData>; href: string; now: Date;
}) {
  const { data, loading, error, preview, reload } = read;
  const [expanded, setExpanded] = useTodayDisclosure();
  const requested = useSearchParams()?.get("today") === "1";
  const link = { icon: Route, href, action: "Open Timeline" };

  // An explicit link reopens a previously collapsed day for this trip visit.
  useLayoutEffect(() => {
    if (requested) setExpanded(true);
  }, [requested, setExpanded]);

  useEffect(() => {
    if (loading) return;
    function onVisibilityChange() {
      if (!document.hidden) void reload();
    }
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [loading, reload]);

  function toggleToday() {
    if (requested && expanded) {
      const url = new URL(window.location.href);
      url.searchParams.delete("today");
      window.history.replaceState(null, "", url);
    }
    setExpanded(!expanded);
  }

  if (loading || preview) return <Step {...link} title="Checking the itinerary…" />;
  if (error || !data) return (
    <Step {...link} title="Couldn’t load the itinerary">
      <Button type="button" variant="outline" className="min-h-11" onClick={() => void reload()}>Try again</Button>
    </Step>
  );

  return (
    <>
      <OverviewDayRuler data={data} now={now} href={href} />
      <button id="overview-today" type="button" className="group mt-5 inline-flex min-h-11 items-center gap-2 rounded-lg text-base font-semibold hover:text-muted-foreground"
        aria-expanded={expanded} aria-controls={expanded ? "trip-today" : undefined} onClick={toggleToday}>
        <ChevronDown aria-hidden className="size-4 group-aria-expanded:rotate-180 motion-safe:transition-transform" />
        Today
      </button>
      {expanded && <TripToday data={data} now={now} />}
    </>
  );
}

function CompletedStep({ tripId }: { tripId: string }) {
  const { data, loading, preview, error } = useExpensesData();
  const expenses = `/trips/${tripId}/expenses`;
  let detail = "Checking final expenses…";
  if (!loading && !preview) {
    if (error || !data) detail = "Open Expenses to review the final amounts.";
    else if (!data.expenses.length) detail = "No expenses recorded.";
    else {
      const cost = formatExpenseMoney(data.summary.total_amount, data.currency_code);
      const transfers = data.settlement?.transfers ?? [];
      const received = transfers.filter((row) => row.recipient_confirmed_at).length;
      const progress = !data.settlement ? "Settlement not finalized"
        : transfers.length ? `${received} of ${transfers.length} transfer${transfers.length === 1 ? "" : "s"} received`
          : "No transfers needed";
      detail = `${cost} spent · ${progress}`;
    }
  }
  return (
    <Step
      icon={Wallet}
      title="Trip summary"
      detail={detail}
      href={expenses}
      action="View expenses"
      secondary={{
        href: `/trips/${tripId}/memories`,
        text: <><Images aria-hidden="true" className="size-4" /> Open Memories</>,
      }}
    >
      <Link href={`${expenses}/report`} prefetch={false}
        className="inline-flex min-h-11 items-center text-sm font-medium underline-offset-4 hover:underline">
        Expense report
      </Link>
    </Step>
  );
}

type NextStepProps = {
  tripId: string;
  status: TripStatus;
  canEdit: boolean;

  now: Date;
};

export function OverviewNextStep(props: NextStepProps) {
  const { tripId, status } = props;
  const timeline = `/trips/${tripId}/timeline`;
  const expenses = `/trips/${tripId}/expenses`;
  switch (status) {
    case "PLANNING":
    case "ONGOING":
      return <ActiveStep {...props} />;
    case "COMPLETED":
      return <CompletedStep tripId={tripId} />;
    case "CANCELLED":
      return (
        <Step
          icon={Route}
          title="Plans are closed"
          detail="Trip details and the itinerary are locked. You can still confirm any transfers."
          href={timeline}
          action="View itinerary"
          secondary={{ href: expenses, text: "View expenses" }}
        />
      );
  }
}
