import Link from "next/link";
import { useEffect, useMemo, useState } from "react";

import { cn } from "@/shared/lib/utils";
import { localDateParts } from "@/features/trips/presentation/timeline-view-model";

export type TimelineNow = ReturnType<typeof useTimelineNow>;

export function useTimelineNow(timeZone: string) {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(timer);
  }, []);

  return useMemo(() => ({ instant: now, ...localDateParts(timeZone, now) }), [now, timeZone]);
}

export function NowDivider({
  label,
  displayTime,
  href,
}: {
  label?: string;
  displayTime: string;
  href?: string;
}) {
  const text = label ? `Now · ${label} · ${displayTime}` : `Now · ${displayTime}`;
  const pillClassName =
    "mx-2 shrink-0 whitespace-nowrap rounded-full bg-primary px-3 py-0.5 text-xs font-semibold text-primary-foreground transition-colors";

  return (
    <div
      className="relative my-1 flex items-center pl-7"
      role="separator"
      aria-label={label ? `Current time: ${label} ${displayTime}` : `Current time: ${displayTime}`}
    >
      <span className="absolute left-0 size-4 animate-pulse rounded-full bg-primary ring-2 ring-primary/20" />
      <span className="h-0.5 flex-1 bg-primary/70" />
      {href ? (
        <Link
          href={href}
          className={cn(
            pillClassName,
            "hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
          )}
        >
          {text}
        </Link>
      ) : (
        <span className={pillClassName}>{text}</span>
      )}
      <span className="h-0.5 flex-1 bg-primary/70" />
    </div>
  );
}
