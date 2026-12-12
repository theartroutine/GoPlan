"""Recognize a single-day request without inferring dates or consent from chat history."""

import re
from dataclasses import dataclass
from datetime import date

from .itinerary_priority import single_day


_INTENT = re.compile(
    r"\b(?:optimi[sz](?:e|ation)|less rushed|less hectic|reduce backtracking|avoid backtracking|"
    r"avoid overlaps?|fix overlaps?|resolve conflicts?|reduce detours?|tối ưu(?: hóa)?|"
    r"(?:bớt|đỡ) (?:vội vàng|vội|gấp|đi vòng)|tránh trùng giờ)\b"
)
_SCOPE = re.compile(
    r"\b(?:itinerary|plan|schedule|route|stops?|activities|day|today|tomorrow|"
    r"lịch(?: trình)?|lộ trình|ngày|hôm nay|mai|hoạt động|\d{4}-\d{2}-\d{2})\b"
)
# Any residue (including a second number, named stop or negation) needs clarification.
_WORDS = re.compile(
    r"\b(?:can|could|you|please|help|me|make|my|our|the|a|for|on|and|to|with|"
    r"suggest|improve|avoid|overlaps?|backtracking|less|rushed|hectic|"
    r"hãy|bạn|giúp|mình|tôi|cho|gợi ý|để|và|với|nhé|được không|"
    r"apply|draft|suggestion|áp dụng|đề xuất)\b"
)
_APPLY = re.compile(
    r"(?:please )?(?:apply|draft|áp dụng) (?:the )?"
    r"(?:optimi[sz]ation|tối ưu|đề xuất tối ưu|optimization suggestion)"
    r"(?: (?:for|cho|lịch|lịch trình))? DATE"
    r"|(?:please )?apply DATE optimi[sz]ation"
)


@dataclass(frozen=True)
class Request:
    vi: bool
    day: date | None
    apply: bool = False
    unclear: bool = False

    def say(self, en, vi):
        return vi if self.vi else en


def is_itinerary_request(prompt: str) -> bool:
    text = prompt.casefold()
    if not _INTENT.search(text):
        return False
    if re.search(r"\b(?:expenses?|budget|costs?|settlement|chi phí|ngân sách|quyết toán)\b", text):
        return False
    return bool(_SCOPE.search(text) or re.search(r"\b(?:apply|áp dụng)\b", text))


def is_ambiguous_apply(prompt: str) -> bool:
    return bool(re.fullmatch(
        r"(?:please )?apply(?: (?:it|that|this|the|your))?(?: (?:suggestion|changes?|plan))?"
        r"|(?:hãy )?áp dụng(?: (?:gợi ý|đề xuất|lịch))?(?: (?:đó|này|đi|luôn))?",
        prompt.casefold().strip(" .!?"),
    ))


def parse_request(prompt: str, trip, today: date) -> Request:
    text = " ".join(prompt.casefold().split()).strip(" .!?")
    vi = bool(re.search(r"\b(?:lịch|ngày|mai|hôm|tối ưu|bớt|tránh|lộ trình|áp dụng)\b", text))
    # In general chat "cho Mai" could name a person. Keep this shorthand local.
    text = re.sub(r"\bcho mai\b", "cho ngày mai", text)
    day, template = single_day(prompt=text, start=trip.start_date, end=trip.end_date, today=today)
    if not day:
        return Request(vi, None)
    if re.search(r"\b(?:tonight|(?:sáng|trưa|chiều|tối) (?:nay|mai))\b", text):
        return Request(vi, day, unclear=True)
    apply = bool(_APPLY.fullmatch(template)) and "?" not in prompt
    rest = template.replace("DATE", " ").replace("’s", "").replace("'s", "")
    for pattern in (_INTENT, _SCOPE, _WORDS):
        rest = pattern.sub(" ", rest)
    return Request(vi, day, apply, bool(rest.strip(" ,.!?")))
