const DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000;

type DateOnlyParts = {
  year: number;
  month: number;
  day: number;
};

function parseDateOnlyParts(value: string): DateOnlyParts {
  const match = DATE_ONLY_PATTERN.exec(value);
  if (!match) {
    throw new RangeError(`Invalid date-only value: ${value}`);
  }

  return {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
  };
}

// One en-US formatter per combination of date fields. Creating one costs far more than using it.
const dateOnlyFormats = new Map<string, Intl.DateTimeFormat>();

export function formatDateOnly(
  value: string,
  options: Intl.DateTimeFormatOptions,
  locale = "en-US",
): string {
  const { year, month, day } = parseDateOnlyParts(value);
  const { weekday, year: yearStyle, month: monthStyle, day: dayStyle, ...other } = options;
  if (locale !== "en-US" || Object.keys(other).length > 0) {
    return new Intl.DateTimeFormat(locale, options).format(new Date(year, month - 1, day));
  }

  const key = `${weekday} ${yearStyle} ${monthStyle} ${dayStyle}`;
  let format = dateOnlyFormats.get(key);
  if (!format) {
    // A formatter keeps the zone it was created with. UTC on both sides holds the
    // calendar day when the device zone changes later.
    format = new Intl.DateTimeFormat("en-US", { ...options, timeZone: "UTC" });
    dateOnlyFormats.set(key, format);
  }
  return format.format(Date.UTC(year, month - 1, day));
}

export function getInclusiveDateOnlySpan(start: string, end: string): number {
  const startParts = parseDateOnlyParts(start);
  const endParts = parseDateOnlyParts(end);

  const startUtcTime = Date.UTC(startParts.year, startParts.month - 1, startParts.day);
  const endUtcTime = Date.UTC(endParts.year, endParts.month - 1, endParts.day);

  return Math.floor((endUtcTime - startUtcTime) / MILLISECONDS_PER_DAY) + 1;
}

export function getTodayDateOnly(timeZone: string, now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const values = new Map(parts.map((part) => [part.type, part.value]));

  return `${values.get("year") ?? "0000"}-${values.get("month") ?? "01"}-${values.get("day") ?? "01"}`;
}
