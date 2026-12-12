import Link from "next/link";
import { ArrowUpRight, MapPin, UserRound, Wallet } from "lucide-react";
import { useAuth } from "@/features/auth/application/auth-context";
import { formatDateOnly } from "@/features/trips/domain/date-only";
import type { TimelineActivity, TimelineResponse } from "@/features/trips/domain/types";
import { cn } from "@/shared/lib/utils";
import { buildActivityHref } from "./timeline-url-state";
import { useTripContext } from "./trip-context";
import { activityTime, tripToday } from "./trip-today-model";

const linkStyle = "inline-flex min-h-11 items-center gap-1 rounded-sm font-medium underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2";

function TodayStop({ item, viewer, timeline }: {
  item: TimelineActivity;
  viewer: string;
  timeline: string;
}) {
  const { location, meeting_point: meeting, assignee } = item;
  const place = location.place?.title || location.location_label || location.place?.address;
  const directions = location.location_mode === "STRUCTURED" && location.open_url;
  const mine = assignee?.id === viewer;
  const assigned = item.assignee_scope === "EVERYONE" ? "Everyone"
    : mine ? "Assigned to you" : assignee?.display_name || "Unassigned";

  return (
    <li className="grid min-w-0 gap-x-4 py-2 text-sm wrap-anywhere sm:grid-cols-[7rem_1fr]">
      <span className="font-medium tabular-nums text-foreground/75 sm:pt-3">{activityTime(item)}</span>
      <div className="min-w-0">
        <Link
          className={cn(linkStyle, "font-semibold", item.status === "CANCELLED" && "line-through")}
          href={buildActivityHref(timeline, "", item.id)}
          prefetch={false}
        >
          {item.title}<ArrowUpRight className="size-4 shrink-0" aria-hidden="true" />
        </Link>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-foreground/75">
          <span className={cn("flex items-center gap-1", mine && "font-semibold text-emerald-800 dark:text-emerald-300")}>
            <UserRound className="size-4 shrink-0" aria-hidden="true" />{assigned}
          </span>
          {place && (directions ? (
            <a className={cn(linkStyle, "text-sky-800 dark:text-sky-300")} href={directions}
              target="_blank" rel="noreferrer" aria-label={`Open directions to ${place}`}>
              <MapPin className="size-4 shrink-0" aria-hidden="true" />{place}<ArrowUpRight className="size-4 shrink-0" aria-hidden="true" />
            </a>
          ) : (
            <span className="flex items-center gap-1"><MapPin className="size-4 shrink-0" aria-hidden="true" />{place}</span>
          ))}
        </div>
        {meeting && <p className="mt-1"><span className="font-medium">Meet at</span> {meeting}</p>}
        {location.location_note && <p className="mt-1 text-muted-foreground">{location.location_note}</p>}
        {(item.contact_name || item.contact_phone) && (
          <p className="mt-1 text-muted-foreground">Contact · {[item.contact_name, item.contact_phone].filter(Boolean).join(" · ")}</p>
        )}
      </div>
    </li>
  );
}

export function TripToday({ data, now }: { data: TimelineResponse; now: Date }) {
  const { user } = useAuth();
  const { data: detail, tripId } = useTripContext();
  if (!user || detail?.my_membership.status !== "ACTIVE") return null;

  const { date, displayTime, outside, groups } = tripToday(data, detail.trip, now);
  return (
    <section id="trip-today" aria-labelledby="today-heading" className="min-w-0 rounded-xl border bg-card px-4 py-3 shadow-xs sm:px-5">
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <div>
          <h2 id="today-heading" className="text-lg font-semibold">
            Today · {formatDateOnly(date, { weekday: "short", month: "short", day: "numeric" })}
          </h2>
          <p className="text-sm tabular-nums text-muted-foreground wrap-anywhere">{displayTime} · {data.trip_timezone}</p>
        </div>
        <Link href={`/trips/${tripId}/expenses`} prefetch={false} className={cn(linkStyle, "text-sm")}>
          <Wallet aria-hidden="true" className="size-4" /> View expenses
        </Link>
      </div>
      {groups.length === 0 && (
        <p className="mt-4 text-sm">{outside ? "Today is outside the trip dates." : "No activities planned for today."}</p>
      )}
      {groups.map(([label, rows]) => (
        <div key={label} className="mt-4">
          <h3 className={cn("rounded-md bg-muted px-2 py-1 text-xs font-semibold",
            label === "Now" && "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200")}>{label}</h3>
          <ol className="divide-y">
            {rows.map((item) => (
              <TodayStop key={item.id} item={item} viewer={user.id} timeline={`/trips/${tripId}/timeline`} />
            ))}
          </ol>
        </div>
      ))}
    </section>
  );
}
