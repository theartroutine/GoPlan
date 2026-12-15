from __future__ import annotations

import re
from datetime import date, datetime

from ai.agent.itinerary_priority import single_day

FINALIZE_SETTLEMENT_RE = re.compile(
    r"\b(finali[sz]e|create|make|generate|ch[ốo]t|tạo|quyết toán|settle)\b"
    r".{0,80}\b(settlement|quyết toán|expenses?|chi phí)\b"
    r"|\b(settlement|quyết toán)\b.{0,80}\b(finali[sz]e|ch[ốo]t|tạo)\b",
    re.IGNORECASE,
)

CREATE_ACTIVITY_RE = re.compile(
    r"\b(create|add|tạo|thêm)\b.{0,80}\b(activity|activities|hoạt động|lịch trình)\b"
    r"|\b(activity|activities|hoạt động)\b.{0,80}\b(create|add|tạo|thêm)\b",
    re.IGNORECASE,
)

CREATE_EXPENSE_RE = re.compile(
    r"\b(create|add|tạo|thêm)\b.{0,80}\b(expense|expenses|cost|chi phí|khoản chi)\b"
    r"|\b(expense|expenses|cost|chi phí|khoản chi)\b.{0,80}\b(create|add|tạo|thêm)\b",
    re.IGNORECASE,
)

QUOTED_TITLE_RE = re.compile(r"['\"“”](.+?)['\"“”]")
# A word-final apostrophe can belong to the name ('James' taxi').
# Stop before another opening quote, e.g. a separately quoted note.
EXPENSE_TITLE_RE = re.compile(r"""(?:“[^”]*”|"[^"]*"|(?<!\w)'(?:[^']|(?<=\w)')*'(?!\w)|‘[^‘]*’(?!\w))""")
MONEY_AMOUNT_RE = re.compile(
    r"(?:\bsố\s*tiền\b|\bamount\b|\bcost\b|\bgiá\b)?\s*"
    # Grouped amounts with decimals first (1,234.56 and 1.234,56), so the plain
    # grouped form cannot stop early and drop the decimal part.
    r"(\d{1,3}(?:,\d{3})+\.\d{1,2}|\d{1,3}(?:\.\d{3})+,\d{1,2}"
    r"|\d{1,3}(?:[.,]\d{3})+(?![.,]\d)|\d+(?:[.,]\d{1,2})?)"
    r"\s*(VND|USD|EUR)?\b",
    re.IGNORECASE,
)
TIME_RANGE_RE = re.compile(
    r"(?:\bfrom|từ)\s*(\d{1,2}:\d{2})(?::\d{2})?"
    r".{0,20}?(?:\bto|đến|-)\s*(\d{1,2}:\d{2})(?::\d{2})?",
    re.IGNORECASE,
)
AT_TIME_RE = re.compile(
    r"(?:\bat|lúc|vào)\s*(\d{1,2}:\d{2})(?::\d{2})?",
    re.IGNORECASE,
)


def prompt_requests_settlement_finalization(prompt: str) -> bool:
    return bool(FINALIZE_SETTLEMENT_RE.search(prompt))


def prompt_requests_timeline_activity_creation(prompt: str) -> bool:
    return bool(CREATE_ACTIVITY_RE.search(prompt))


def prompt_requests_expense_creation(prompt: str) -> bool:
    return bool(CREATE_EXPENSE_RE.search(prompt))


def prompt_has_split_instructions(prompt: str) -> bool:
    # Both money fallbacks can match a request for a split. Neither can
    # distinguish a total from individual amounts, including "70k, 30k".
    if re.search(r"%|\b(chia|split|shares?|per person|mỗi người|t[ỷỉ] lệ|phần trăm|percent(?:ages?)?)\b",
                 prompt, re.IGNORECASE):
        return True
    return len(re.findall(r"\d+(?:[.,]\d+)*", prompt)) > 1


def requested_activity_date(*, prompt: str, context: dict) -> date | None:
    trip = context["trip"]
    day, _ = single_day(
        prompt=prompt,
        start=date.fromisoformat(trip["start_date"]),
        end=date.fromisoformat(trip["end_date"]),
        today=datetime.fromisoformat(context["now"]).date(),
    )
    return day


def _format_clock(text: str) -> str:
    hour_text, minute_text = text.split(":", 1)
    return f"{int(hour_text):02d}:{minute_text}:00"


def _activity_section_arguments(*, requested_date: date | None, context: dict) -> dict:
    if requested_date is None:
        return {}
    requested_date_text = requested_date.isoformat()
    for section in context.get("sections", []):
        if not isinstance(section, dict):
            continue
        if section.get("section_date") == requested_date_text:
            section_id = section.get("section_id")
            return {"section_id": section_id} if section_id else {}
    return {"section_date": requested_date_text}


def _activity_title_arguments(prompt: str) -> dict:
    match = QUOTED_TITLE_RE.search(prompt)
    if not match:
        return {}
    title = match.group(1).strip()
    return {"title": title} if title else {}


def _activity_time_arguments(prompt: str) -> dict:
    range_match = TIME_RANGE_RE.search(prompt)
    if range_match:
        return {
            "time_mode": "TIME_RANGE",
            "start_time": _format_clock(range_match.group(1)),
            "end_time": _format_clock(range_match.group(2)),
        }
    at_match = AT_TIME_RE.search(prompt)
    if at_match:
        return {
            "time_mode": "AT_TIME",
            "start_time": _format_clock(at_match.group(1)),
        }
    return {}


def timeline_activity_repair_arguments(*, prompt: str, context: dict) -> dict | None:
    if not prompt_requests_timeline_activity_creation(prompt):
        return None
    requested_date = requested_activity_date(prompt=prompt, context=context)
    return {
        **_activity_section_arguments(
            requested_date=requested_date,
            context=context,
        ),
        **_activity_title_arguments(prompt),
        **_activity_time_arguments(prompt),
    }


def _normalize_money_amount(text: str) -> str:
    value = text.strip()
    if re.fullmatch(r"\d{1,3}(?:,\d{3})+\.\d{1,2}", value):
        return value.replace(",", "")
    if re.fullmatch(r"\d{1,3}(?:\.\d{3})+,\d{1,2}", value):
        return value.replace(".", "").replace(",", ".")
    if re.fullmatch(r"\d{1,3}(?:[.,]\d{3})+", value):
        return re.sub(r"[.,]", "", value)
    return value.replace(",", ".")


def _expense_amount_arguments(prompt: str, *, context: dict) -> dict:
    match = MONEY_AMOUNT_RE.search(prompt)
    if not match:
        return {}
    amount = _normalize_money_amount(match.group(1))
    currency = match.group(2)
    if not currency:
        trip = context.get("trip")
        if isinstance(trip, dict):
            currency = trip.get("currency_code")
    payload = {"total_amount": amount}
    if currency:
        payload["currency_code"] = str(currency).upper()
    return payload


def _expense_collector_arguments(*, prompt: str, context: dict) -> dict:
    if not re.search(
        r"(?:do\s+)?(?:tôi|mình)\s+thu\b|\bi\s+(?:collect|paid)\b",
        prompt,
        re.IGNORECASE,
    ):
        return {}
    actor = context.get("actor")
    if not isinstance(actor, dict) or not actor.get("id"):
        return {}
    return {"collector_id": actor["id"]}


def expense_create_repair_arguments(*, prompt: str, context: dict) -> dict | None:
    if not prompt_requests_expense_creation(prompt):
        return None
    quoted = EXPENSE_TITLE_RE.search(prompt)
    request = EXPENSE_TITLE_RE.sub(" ", prompt)
    return {
        **({"title": quoted[0][1:-1]} if quoted else {}),
        **_expense_amount_arguments(request, context=context),
        **_expense_collector_arguments(prompt=request, context=context),
    }
