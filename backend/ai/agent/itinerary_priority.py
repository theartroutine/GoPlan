"""Select activity prefixes by trip date without changing their display order."""

import re
from datetime import date, timedelta

from ai.agent.intent import ISO_DATE_RE, trip_day_date

_RANGE = r"\s*(?:[-–]|to\b|through\b|đến\b|tới\b)\s*"
_ISO = re.compile(rf"{ISO_DATE_RE.pattern}(?:{_RANGE}(?:ngày\s+)?{ISO_DATE_RE.pattern})?", re.I)
_DAY = r"(?:days?|ngày(?:\s+thứ)?)\s*"
# Do not read the first part of a clock, amount or slash date as a trip day.
_NUMBER = (
    r"(\d{1,3})\b(?![:.,]\d|\s*/\s*\d|\s*[-–]\s*\d+\s*[-–]\s*\d)"
    r"(?!\s*(?:người|khách|đêm|nights?|people|guests?|pax|tháng|vnd|usd|eur|đồng|triệu|nghìn|ngàn|đ|giờ|am|pm)\b)"
)
_DAYS = re.compile(
    rf"(?<!per )(?<!mỗi )\b{_DAY}{_NUMBER}(?:{_RANGE}(?:{_DAY})?{_NUMBER})?", re.I,
)
_RELATIVE = re.compile(
    r"\b(?P<after>day after tomorrow|ngày kia|ngày mốt)\b"
    r"|\b(?P<tomorrow>tomorrow|(?:ngày|sáng|trưa|chiều|tối) mai|^\s*mai(?= (?:mình |chúng ta )?(?:có|đi|làm|ăn)\b))\b"
    r"|\b(?:today|tonight|(?:hôm|sáng|trưa|chiều|tối) nay)\b",
    re.I,
)


def requested_dates(
    *, prompt: str, start: date, end: date, today: date, available: set[date],
) -> set[date]:
    """Keep explicit dates even without a section. Only expand ranges over existing days."""
    targets = set()

    def include(first: date | None, last: date | None) -> None:
        if first and last and start <= first <= last <= end:
            targets.update((first, last))
            if first != last:
                targets.update(day for day in available if first < day < last)

    for first, last in _ISO.findall(prompt):
        try:
            include(date.fromisoformat(first), date.fromisoformat(last or first))
        except ValueError:
            continue

    for first, last in _DAYS.findall(prompt):
        include(trip_day_date(start, int(first)), trip_day_date(start, int(last or first)))

    for match in _RELATIVE.finditer(prompt):
        offset = 2 if match["after"] else 1 if match["tomorrow"] else 0
        day = today + timedelta(days=offset)
        include(day, day)
    return targets
