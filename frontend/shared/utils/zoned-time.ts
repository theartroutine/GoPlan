/**
 * Formats a trip-specific instant in the trip's IANA zone. Without a usable
 * zone (old payloads, data still loading) the viewer's zone is used and named,
 * so the result is never mistaken for trip-local time. Returns null for an
 * unparsable instant.
 */
export function formatTripInstant(
  value: string | Date,
  options: Intl.DateTimeFormatOptions,
  timeZone: string | null | undefined,
  locale?: string,
): string | null {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  if (timeZone) {
    try {
      return new Intl.DateTimeFormat(locale, { ...options, timeZone }).format(date);
    } catch {
      // An unknown zone falls back to the labelled viewer zone below.
    }
  }
  return new Intl.DateTimeFormat(locale, { ...options, timeZoneName: "short" }).format(date);
}

/** The fields `Date#toLocaleString()` shows by default, for callers that keep its format. */
export const DATE_TIME_FIELDS: Intl.DateTimeFormatOptions = {
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "numeric",
  second: "numeric",
};
