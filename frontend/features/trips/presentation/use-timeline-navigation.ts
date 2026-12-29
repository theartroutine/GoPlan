import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef } from "react";

import {
  isTimelineActivityFocusEvent,
  TIMELINE_ACTIVITY_FOCUS_EVENT,
} from "@/features/trips/presentation/timeline-focus-events";
import {
  buildDayHref,
  buildNowHref,
  buildOverviewHref,
  resolveTimelineUrlState,
  TIMELINE_NOW_FOCUS_QUERY_PARAM,
  TIMELINE_NOW_FOCUS_QUERY_VALUE,
} from "@/features/trips/presentation/timeline-url-state";
import type { useTimelineData } from "@/features/trips/presentation/trip-tab-data";
import { prefersReducedMotion } from "@/shared/hooks/browser-preferences";

export const TIMELINE_NOW_MARKER_ELEMENT_ID = "timeline-now-marker";

export function timelineActivityElementId(activityId: string): string {
  return `timeline-activity-${activityId}`;
}

function scrollTimelineElementIntoView(element: HTMLElement | null): boolean {
  if (typeof element?.scrollIntoView !== "function") return false;

  window.requestAnimationFrame(() => {
    if (!element.isConnected || document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
    element.focus({ preventScroll: true });
    element.scrollIntoView({
      behavior: prefersReducedMotion() ? "auto" : "smooth",
      block: "center",
    });
  });
  return true;
}

function scrollTimelineActivityIntoView(activityId: string): boolean {
  return scrollTimelineElementIntoView(document.getElementById(timelineActivityElementId(activityId)));
}

function scrollTimelineNowMarkerIntoView(): boolean {
  return scrollTimelineElementIntoView(document.getElementById(TIMELINE_NOW_MARKER_ELEMENT_ID));
}

export function useTimelineNavigation(
  tripId: string,
  { data, loading, preview, error }: ReturnType<typeof useTimelineData>,
  today: string,
) {
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const searchParamString = searchParams.toString();

  const sectionIds = useMemo(
    () => new Set(data?.sections.map((section) => section.id) ?? []),
    [data?.sections],
  );
  const activitySectionIds = useMemo(() => {
    const ids = new Map<string, string>();
    for (const section of data?.sections ?? []) {
      for (const activity of section.activities) {
        ids.set(activity.id, section.id);
      }
    }
    return ids;
  }, [data?.sections]);
  const timelineUrlState = useMemo(
    () => resolveTimelineUrlState({
      pathname,
      search: searchParamString,
      sectionIds,
      activitySectionIds,
    }),
    [pathname, searchParamString, sectionIds, activitySectionIds],
  );
  const targetActivityId = timelineUrlState.targetActivityId ?? null;
  const shouldFocusNowMarker =
    searchParams.get(TIMELINE_NOW_FOCUS_QUERY_PARAM) === TIMELINE_NOW_FOCUS_QUERY_VALUE;
  const lastNowMarkerFocusKeyRef = useRef<string | null>(null);
  const selectedSection = useMemo(
    () =>
      data && timelineUrlState.dayId
        ? data.sections.find((section) => section.id === timelineUrlState.dayId) ?? null
        : null,
    [data, timelineUrlState.dayId],
  );

  useEffect(() => {
    if (!data || loading || error || timelineUrlState.replacementHref === null) {
      return;
    }
    router.replace(timelineUrlState.replacementHref, { scroll: false });
  }, [data, error, loading, router, timelineUrlState.replacementHref]);

  const lastTarget = useRef<string | null>(null);
  useEffect(() => {
    if (!data || loading || preview || error) return;
    // A background refresh must not pull the reader back to an old deep link.
    const key = targetActivityId ? `activity:${targetActivityId}` : timelineUrlState.dayId;
    if (lastTarget.current === key) return;
    lastTarget.current = key;
    if (targetActivityId) {
      scrollTimelineActivityIntoView(targetActivityId);
    } else if (timelineUrlState.dayId && !shouldFocusNowMarker) {
      const heading = document.getElementById(`timeline-day-detail-${timelineUrlState.dayId}`);
      const viewport = heading?.closest("main");
      if (viewport) viewport.scrollTop = 0;
      heading?.focus({ preventScroll: true });
    }
  }, [data, loading, preview, error, targetActivityId, timelineUrlState.dayId, shouldFocusNowMarker]);

  useEffect(() => {
    function handleTimelineActivityFocus(event: Event) {
      if (!isTimelineActivityFocusEvent(event) || event.detail.tripId !== tripId) {
        return;
      }
      scrollTimelineActivityIntoView(event.detail.activityId);
    }

    window.addEventListener(TIMELINE_ACTIVITY_FOCUS_EVENT, handleTimelineActivityFocus);
    return () => {
      window.removeEventListener(TIMELINE_ACTIVITY_FOCUS_EVENT, handleTimelineActivityFocus);
    };
  }, [tripId]);

  useEffect(() => {
    if (preview || loading || error || !shouldFocusNowMarker || targetActivityId || !selectedSection) {
      lastNowMarkerFocusKeyRef.current = null;
      return;
    }

    if (selectedSection.section_date !== today) {
      lastNowMarkerFocusKeyRef.current = null;
      return;
    }

    const focusKey = `${selectedSection.id}:${searchParamString}`;
    if (lastNowMarkerFocusKeyRef.current === focusKey) {
      return;
    }

    if (scrollTimelineNowMarkerIntoView()) {
      lastNowMarkerFocusKeyRef.current = focusKey;
    }
  }, [today, preview, loading, error, searchParamString, selectedSection, shouldFocusNowMarker, targetActivityId]);

  const links = useMemo(() => ({
    overview: () => buildOverviewHref(pathname, searchParamString),
    day: (id: string) => buildDayHref(pathname, searchParamString, id),
    now: (id: string) => buildNowHref(pathname, searchParamString, id),
  }), [pathname, searchParamString]);

  return { selectedSection, targetActivityId, links };
}

export type TimelineLinks = ReturnType<typeof useTimelineNavigation>["links"];
