import { useEffect, useMemo, useState } from "react";

import { localDateParts } from "@/features/trips/presentation/timeline-view-model";

export type TimelineNow = ReturnType<typeof useTimelineNow>;

export function useMinuteClock() {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    function schedule() {
      timer = setTimeout(tick, 60_000 - Date.now() % 60_000);
    }
    function tick() {
      clearTimeout(timer);
      if (document.hidden) return;
      setNow(new Date());
      schedule();
    }
    schedule();
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);
  return now;
}

export function useTimelineNow(timeZone: string) {
  const now = useMinuteClock();

  return useMemo(() => ({ instant: now, ...localDateParts(timeZone, now) }), [now, timeZone]);
}

export function NowDivider({ displayTime }: { displayTime: string }) {
  return (
    <div className="flex min-h-8 items-center gap-3 text-[0.8125rem] font-medium tabular-nums text-[#b43c1e] dark:text-[#ff9778]">
      <span>Now · {displayTime}</span>
      <span role="separator" aria-label={`Current time: ${displayTime}`}
        className="h-px flex-1 bg-linear-to-r from-current/45 to-transparent" />
    </div>
  );
}
