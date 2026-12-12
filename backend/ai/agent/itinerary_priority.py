"""Resolve trip-local date references for bounded reads and single-day requests."""

import re
from datetime import date, timedelta


_RANGE = r"\s*(?:[-–]|to\b|through\b|đến\b|tới\b)\s*"
_ISO = r"\d{4}-\d{2}-\d{2}"
_CALENDAR = (
    r"\d{1,2}(?:\s*/\s*\d{1,2}(?:\s*/\s*\d{4})?"
    r"|\s+tháng\s+\d{1,2}(?:\s+(?:năm\s+)?\d{4})?)\b"
    r"(?!\s*(?:/|năm\b|[.,-]?\s*\d{4}\b))"
)
_DAY = r"(?:days?|ngày(?:\s+thứ)?)\s*"
# Do not consume just the leading number of a date, clock, quantity or price.
_NUMBER = (
    r"\d{1,3}\b(?![:.,]\d|\s*/|\s+\d{3}\b|\s*[-–]\s*\d+\s*[-–/]\s*\d)"
    r"(?!\s*(?:người|khách|đêm|vé|nights?|people|guests?|pax|tickets?|tháng|"
    r"vnd|usd|eur|đồng|triệu|nghìn|ngàn|đ|giờ|tiếng|phút|hours?|minutes?|am|pm)\b)"
)
_REFERENCE = re.compile(
    rf"\b(?:ngày\s+)?(?P<iso>{_ISO})\b(?:{_RANGE}(?:ngày\s+)?(?P<iso_end>{_ISO})\b)?"
    rf"|\bngày\s*(?P<calendar>{_CALENDAR})(?:{_RANGE}(?:ngày\s*)?(?P<calendar_end>{_CALENDAR}))?"
    rf"|\b{_DAY}(?P<number>{_NUMBER})(?:{_RANGE}(?:{_DAY})?(?P<number_end>{_NUMBER}))?"
    r"|\b(?P<after>day after tomorrow|ngày kia|ngày mốt)\b"
    r"|\b(?P<tomorrow>tomorrow|(?:ngày|sáng|trưa|chiều|tối) mai|(?<=lịch )mai|"
    r"(?<=lịch trình )mai|(?<=tối ưu )mai|"
    r"^\s*mai(?= (?:mình |chúng ta )?(?:có|đi|làm|ăn)\b))\b"
    r"|\b(?P<today>today|tonight|(?:hôm|sáng|trưa|chiều|tối) nay)\b",
    re.I,
)
_QUOTED = re.compile(r'''"[^"]*"|“[^”]*”|(?<!\w)'[^']*'(?!\w)''')
_RECURRING = re.compile(r"\b(?:per|each|every|mỗi|hàng)\s+$", re.I)
_ALTERNATIVE = r"\b(?:or|(?:hay|hoặc)(?:\s+là)?)\b"
_JOIN = rf"\s*(?:[-–,]|and|và|{_ALTERNATIVE}|đến|tới|to|through)\s*"
_PARTIAL = re.compile(
    r"(?<!:)\b\d{1,2}\s*(?:[/.-]|tháng)\s*\d{1,2}\b(?!:)"
    rf"|(?:\bmai|(?<![:.,])\b\d{{1,3}}){_JOIN}DATE\b"
    rf"|\bDATE{_JOIN}(?:mai\b|{_NUMBER})", re.I,
)


def _calendar_date(text: str, start: date, end: date) -> date | None:
    day, month, *year = map(int, re.findall(r"\d+", text))
    years = year or range(start.year, end.year + 1)
    result = None
    for candidate in years:
        try:
            value = date(candidate, month, day)
        except ValueError:
            continue
        if start <= value <= end:
            if result is not None:
                return None
            result = value
    return result


def _is_range(match: re.Match) -> bool:
    return match.lastgroup in {"iso_end", "calendar_end", "number_end"}


def _resolve(match: re.Match, start: date, end: date, today: date, suffix="") -> date | None:
    try:
        if match["iso"]:
            day = date.fromisoformat(match["iso" + suffix])
        elif match["calendar"]:
            return _calendar_date(match["calendar" + suffix], start, end)
        elif match["number"]:
            day = start + timedelta(days=int(match["number" + suffix]) - 1)
        else:
            offset = 2 if match["after"] else 1 if match["tomorrow"] else 0
            day = today + timedelta(days=offset)
    except (ValueError, OverflowError):
        return None
    return day if start <= day <= end else None


def _references(prompt: str) -> list[re.Match]:
    # Preserve offsets for the planner's strict apply template. If any date
    # is only partly understood, do not scope coverage to the other dates.
    text = _QUOTED.sub(lambda m: " " * len(m[0]), prompt)
    rest = _REFERENCE.sub("DATE", text)
    # Bare "mai" can be a name. With alternatives it can also mean tomorrow,
    # even when a time separates the two choices.
    if _PARTIAL.search(rest) or (re.search(_ALTERNATIVE, rest, re.I) and re.search(r"\bmai\b", rest, re.I)):
        return []
    return [
        match for match in _REFERENCE.finditer(text)
        if not _RECURRING.search(text, 0, match.start())
    ]


def single_day(*, prompt: str, start: date, end: date, today: date) -> tuple[date | None, str]:
    """Keep invalid references and ranges from collapsing into one writable day."""
    matches = _references(prompt)
    if len(matches) != 1 or _is_range(matches[0]):
        return None, prompt
    match = matches[0]
    return _resolve(match, start, end, today), prompt[:match.start()] + "DATE" + prompt[match.end():]


def requested_dates(
    *, prompt: str, start: date, end: date, today: date, available: set[date],
) -> set[date]:
    """Keep explicit dates even without a section. Only expand ranges over existing days."""
    targets = set()
    for match in _references(prompt):
        first = _resolve(match, start, end, today)
        if not first:
            continue
        if _is_range(match):
            last = _resolve(match, start, end, today, "_end")
            if not last or last < first:
                continue
            targets.add(last)
            targets.update(day for day in available if first < day < last)
        targets.add(first)
    return targets
