import { formatTripInstant } from "@/shared/utils/zoned-time";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;

const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
const ABSOLUTE_FIELDS: Intl.DateTimeFormatOptions = {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
};
const dtf = new Intl.DateTimeFormat("en", ABSOLUTE_FIELDS);
const MAX_TRIP_FORMATTERS = 16;
const tripFormatters = new Map<string, Intl.DateTimeFormat>();

function tripFormatter(timeZone: string): Intl.DateTimeFormat | null {
  const cached = tripFormatters.get(timeZone);
  if (cached) return cached;

  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en", { ...ABSOLUTE_FIELDS, timeZone });
  } catch {
    // A fallback formatter would capture the viewer's current zone.
    return null;
  }

  if (tripFormatters.size >= MAX_TRIP_FORMATTERS) {
    const oldest = tripFormatters.keys().next().value;
    if (oldest !== undefined) tripFormatters.delete(oldest);
  }
  tripFormatters.set(timeZone, formatter);
  return formatter;
}

/**
 * Elapsed label for the last week, then an absolute date and time.
 * Personal events omit `tripTimeZone` and use the viewer's zone. Trip events
 * pass the trip zone, or null when it is unknown, which names the viewer zone.
 */
export function formatRelativeTime(
  dateString: string,
  tripTimeZone?: string | null,
  now = Date.now(),
): string {
  const date = new Date(dateString);
  const diff = now - date.getTime();

  if (diff < MINUTE) return "just now";
  if (diff < HOUR) return rtf.format(-Math.floor(diff / MINUTE), "minute");
  if (diff < DAY) return rtf.format(-Math.floor(diff / HOUR), "hour");
  if (diff < WEEK) return rtf.format(-Math.floor(diff / DAY), "day");

  if (tripTimeZone === undefined) return dtf.format(date);
  if (Number.isNaN(date.getTime())) return "";
  const formatter = tripTimeZone ? tripFormatter(tripTimeZone) : null;
  return formatter?.format(date) ?? formatTripInstant(date, ABSOLUTE_FIELDS, null, "en") ?? "";
}
