import Link from "next/link";
import { ArrowRight, Images, MapPin, Route, Wallet, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { formatDateOnly } from "@/features/trips/domain/date-only";
import type { TripStatus } from "@/features/trips/domain/types";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import { nextOverviewActivity } from "@/features/trips/presentation/overview-next-activity";
import { buildActivityHref } from "@/features/trips/presentation/timeline-url-state";
import { useTimelineData } from "@/features/trips/presentation/trip-tab-data";

type StepProps = {
  title: string;
  detail?: ReactNode;
  icon: LucideIcon;
  href: string;
  action: string;
  label?: string;
  secondary?: { href: string; text: ReactNode };
};

function Step({ title, detail, icon: Icon, href, action, label, secondary }: StepProps) {
  return (
    <section className={cn(
      "flex min-w-0 flex-col gap-2 rounded-xl border bg-card px-4 py-3 shadow-xs sm:flex-row sm:items-center sm:gap-4 sm:px-5",
      label && "border-emerald-800/15 bg-emerald-50/60 dark:border-emerald-300/20 dark:bg-emerald-950/40",
    )}>
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <span className="hidden size-10 shrink-0 items-center justify-center rounded-full bg-background shadow-xs ring-1 ring-border sm:flex">
          <Icon aria-hidden="true" className="size-5" />
        </span>
        <div className="min-w-0 space-y-0.5" aria-live="polite">
          {label && <p className="text-xs font-semibold text-emerald-800 dark:text-emerald-300">{label}</p>}
          <h2 className="line-clamp-2 text-lg font-semibold leading-snug wrap-anywhere">{title}</h2>
          {detail && <p className="text-sm text-foreground/75">{detail}</p>}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 sm:max-w-[55%]">
        <Button asChild className="min-h-11 rounded-full focus-visible:ring-foreground focus-visible:ring-offset-2 motion-reduce:transition-none sm:min-h-9">
          <Link href={href} prefetch={false}>{action}<ArrowRight aria-hidden="true" /></Link>
        </Button>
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

function OngoingStep({ href, now }: { href: string; now: Date }) {
  const { data, loading, error, preview } = useTimelineData();
  const link = { icon: Route, href, action: "Open Timeline" };
  if (loading || preview) return <Step {...link} title="Checking the itinerary…" />;
  if (error || !data) return <Step {...link} title="Couldn’t load the itinerary" />;

  const next = nextOverviewActivity(data.sections, data.trip_timezone, now);
  if (!next) return <Step {...link} title="No upcoming activities" />;

  const { activity, day, current } = next;
  const place = activity.location.place?.title || activity.location.location_label || activity.meeting_point;
  const date = formatDateOnly(day, { weekday: "short", month: "short", day: "numeric" });
  const time = activity.time_mode === "ALL_DAY" ? "All day"
    : activity.time_mode === "FLEXIBLE" ? "Flexible"
    : [activity.start_time, activity.end_time].filter(Boolean).map((t) => t?.slice(0, 5)).join("–");

  return (
    <Step
      {...link}
      href={buildActivityHref(href, "", activity.id)}
      label={`${current ? "Now" : "Up next"} · ${date} · ${time} (${data.trip_timezone})`}
      title={activity.title}
      detail={place && (
        <span className="flex items-center gap-1">
          <MapPin aria-hidden="true" className="size-3.5 shrink-0" />
          <span className="truncate">{place}</span>
        </span>
      )}
    />
  );
}

export function OverviewNextStep({ tripId, status, canEdit, now }: {
  tripId: string;
  status: TripStatus;
  canEdit: boolean;
  now: Date;
}) {
  const timeline = `/trips/${tripId}/timeline`;
  const expenses = `/trips/${tripId}/expenses`;
  switch (status) {
    case "PLANNING":
      return (
        <Step
          icon={Route}
          title={canEdit ? "Plan your days" : "Review the itinerary"}
          detail={canEdit ? "Add activities and meeting points to the timeline." : "Check the daily plans and meeting points."}
          href={timeline}
          action="Open Timeline"
        />
      );
    case "ONGOING":
      return <OngoingStep href={timeline} now={now} />;
    case "COMPLETED":
      return (
        <Step
          icon={Wallet}
          title="Review the settlement"
          detail="Check your share and confirm any transfers."
          href={expenses}
          action="View expenses"
          secondary={{
            href: `/trips/${tripId}/memories`,
            text: <><Images aria-hidden="true" className="size-4" /> Open Memories</>,
          }}
        />
      );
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
