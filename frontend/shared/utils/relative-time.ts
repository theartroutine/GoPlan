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
  return formatTripInstant(date, ABSOLUTE_FIELDS, tripTimeZone, "en") ?? "";
}
