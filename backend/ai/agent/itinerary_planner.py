"""Single-day suggestions. All times are local wall times on a checked, complete day."""

import math
import re
from dataclasses import dataclass
from datetime import datetime, time
from html import escape
from itertools import pairwise

from trips.models import TimelineActivity

from .itinerary_request import Request


BUFFER = 15  # A planning preference in minutes, never a journey duration.


@dataclass(frozen=True)
class Advice:
    message: str
    target: TimelineActivity | None = None
    start: time | None = None
    end: time | None = None


def _movable(item):
    # Conservatively preserve free-text constraints and activities tied to a reservation.
    return (
        item.status == "UPCOMING"
        and item.system_type in {"FOOD", "SIGHTSEEING", "FREE_TIME", "SHOPPING"}
        and not item.constrained
        and not re.search(
            r"\b(booked|booking|reserved|reservation|tickets?|fixed|flight|train|đặt|vé|cố định|chuyến bay)\b"
            r"|\d+:\d+|\b\d{1,2}\s*(?:h(?:\d{1,2}p?)?|[ap]\.?\s*m|giờ)\b",
            item.title, re.I,
        )
    )


def _point(item):
    if (item.location_mode != "STRUCTURED" or not item.place_provider_id
            or not item.place_provider or item.place_lat is None or item.place_lng is None):
        return None
    lat, lng = float(item.place_lat), float(item.place_lng)
    if -90 <= lat <= 90 and -180 <= lng <= 180:
        return math.radians(lat), math.radians(lng)
    return None


def _km(a, b):
    lat, lng = a
    other_lat, other_lng = b
    chord = (math.sin((other_lat - lat) / 2) ** 2
             + math.cos(lat) * math.cos(other_lat) * math.sin((other_lng - lng) / 2) ** 2)
    return 12742 * math.asin(min(1, math.sqrt(chord)))


def _label(item):
    # AI messages render Markdown. A title must not inject a link or raw HTML.
    label = escape(" ".join(item.title.split()), quote=False)
    return re.sub(r"([\\`*_\[\]~])", r"\\\1", label)


def _route(request, stops):
    say = request.say
    if len(stops) < 3:
        return say("I need at least three flexible stops to compare orders.",
                   "Cần ít nhất ba điểm linh hoạt để so sánh thứ tự.")
    if len(stops) > 6 or not all(map(_movable, stops)):
        return say("Which three to six flexible stops can change order?",
                   "Bạn muốn đổi thứ tự của ba đến sáu điểm linh hoạt nào?")
    points = [_point(item) for item in stops]
    if None in points:
        return say("Add saved places with coordinates to compare routes.",
                   "Hãy chọn địa điểm có tọa độ cho từng điểm để so sánh lộ trình.")

    def length(order):
        return sum(_km(points[i], points[j]) for i, j in pairwise(order))

    # Keep the first stop and try one swap. The listed order wins near ties.
    original = list(range(len(stops)))
    best = original
    for i in range(1, len(stops) - 1):
        for j in range(i + 1, len(stops)):
            candidate = original.copy()
            candidate[i], candidate[j] = candidate[j], candidate[i]
            if length(candidate) < length(best) - 0.1:
                best = candidate
    if best == original:
        return say("No single swap after the first stop saves over 100 m straight-line.",
                   "Giữ điểm đầu, không có lần đổi cặp nào giảm hơn 100 m đường thẳng.")

    def describe(order):
        return " → ".join(_label(stops[i]) for i in order) + f" (~{length(order):.1f} km)"

    return say(
        f"Flexible stops now: {describe(original)}. Try: {describe(best)}. "
        "Approximate straight-line distances only. Check actual routes. No automatic reordering.",
        f"Các điểm linh hoạt hiện tại: {describe(original)}. Gợi ý: {describe(best)}. "
        "Khoảng cách đường thẳng ước tính. Cần kiểm tra đường thực tế. Không tự đổi thứ tự.",
    )


def _minute(clock):
    return clock.hour * 60 + clock.minute


def _clock(minute):
    return time(*divmod(minute, 60))


def _transfer_warning(items, say, change=None):
    # Flag a high required speed, without assuming a transport mode or an ETA.
    for left, right in pairwise(items):
        if not left.end_time:
            continue
        end = change.end if change and change.target == left else left.end_time
        start = change.start if change and change.target == right else right.start_time
        gap = _minute(start) - _minute(end)
        a, b = _point(left), _point(right)
        if gap > 0 and a and b:
            distance = _km(a, b)
            if distance * 60 / gap >= 100:
                leg = f"{_label(left)} → {_label(right)}"
                return say(
                    f"{leg}: ~{distance:.1f} km straight-line in {gap} min would require "
                    "at least 100 km/h. How will you travel?",
                    f"{leg}: ~{distance:.1f} km đường thẳng trong {gap} phút cần tốc độ "
                    "ít nhất 100 km/h. Bạn sẽ đi bằng gì?",
                )
    return None


def _shift(items, index, now, day):
    """Fit one unchanged duration between its original neighbors, in the same order."""
    item = items[index]
    if not _movable(item) or item.time_mode != "TIME_RANGE":
        return None
    start, end = _minute(item.start_time), _minute(item.end_time)
    earliest = _minute(now.time()) + 1 if day == now.date() else 0
    if start < earliest:
        return None
    if index:
        previous = items[index - 1]
        if previous.end_time is None:
            return None
        earliest = max(earliest, _minute(previous.end_time) + BUFFER)
    latest = 1439
    if index + 1 < len(items):
        latest = _minute(items[index + 1].start_time) - BUFFER
    duration = end - start
    proposed = max(earliest, min(start, latest - duration))
    if proposed + duration > latest or proposed == start or abs(proposed - start) > 120:
        return None
    return _clock(proposed), _clock(proposed + duration)


def _valid_slot(item):
    if not item.start_time:
        return False
    if item.time_mode == "TIME_RANGE":
        if not item.end_time or item.end_time <= item.start_time:
            return False
    elif item.end_time:
        return False
    return not any(t and (t.second or t.microsecond) for t in (item.start_time, item.end_time))


def plan_day(request: Request, activities: list[TimelineActivity], now: datetime) -> Advice:
    say = request.say
    if request.unclear:
        return Advice(say(
            "Which times must stay fixed? I can check one day with a 15-minute buffer. "
            "Keep custom constraints in the activity notes.",
            "Giờ nào cần giữ nguyên? Mình có thể kiểm tra từng ngày với khoảng đệm 15 phút. "
            "Hãy ghi ràng buộc riêng vào ghi chú hoạt động.",
        ))
    active = [a for a in activities if a.status not in {"DONE", "CANCELLED"}]
    timed = [a for a in active if a.time_mode in {"TIME_RANGE", "AT_TIME"}]
    if not all(map(_valid_slot, timed)):
        return Advice(say("Check the start and end times to the minute first.",
                          "Hãy kiểm tra giờ bắt đầu và kết thúc đến từng phút."))
    assignees = {a.assignee_user_id for a in active if a.assignee_scope == "USER"}
    if len(assignees) > 1:
        return Advice(say("Do the different travelers need to follow the same schedule?",
                          "Các thành viên được phân công có cần đi cùng lịch không?"))
    timed.sort(key=lambda a: a.start_time)
    issues = []
    for index, (left, right) in enumerate(pairwise(timed)):
        gap = _minute(right.start_time) - _minute(left.end_time or left.start_time)
        if gap < BUFFER and (left.end_time or gap == 0):
            issues.append((index, gap))

    if issues:
        index, gap = min(issues, key=lambda pair: pair[1])
        left, right = timed[index:index + 2]
        pair = f"{_label(left)} / {_label(right)}"
        if gap < 0 and right.end_time:
            overlap = _minute(min(left.end_time, right.end_time)) - _minute(right.start_time)
            reason = say(f"{pair} overlap by {overlap} min.", f"{pair} trùng giờ {overlap} phút.")
        elif gap < 0 or not left.end_time:
            reason = say(f"{pair} conflict at {right.start_time:%H:%M}.",
                         f"{pair} trùng giờ lúc {right.start_time:%H:%M}.")
        else:
            reason = say(f"{pair} have only {gap} min between them.",
                         f"{pair} chỉ cách nhau {gap} phút.")
        a, b = _point(left), _point(right)
        if a and b:
            distance = _km(a, b)
            reason += say(f" ~{distance:.1f} km straight-line.", f" ~{distance:.1f} km đường thẳng.")
        if any(item.end_time is None for item in timed[:-1]):
            return Advice(reason + say(" When do the start-only activities end?",
                                       " Hoạt động chỉ có giờ bắt đầu kết thúc khi nào?"))
        if len(issues) == 1:
            for candidate in (index + 1, index):
                change = _shift(timed, candidate, now, request.day)
                if change:
                    item = timed[candidate]
                    start, end = change
                    slot = (f"{_label(item)} {item.start_time:%H:%M}-{item.end_time:%H:%M}"
                            f" → {start:%H:%M}-{end:%H:%M}.")
                    proposal = Advice(reason + say(
                        f" Try {slot} Same duration, 15 min of breathing room. Check travel separately.",
                        f" Gợi ý {slot} Giữ thời lượng, chừa 15 phút. Cần kiểm tra thời gian di chuyển.",
                    ), item, start, end)
                    warning = _transfer_warning(timed, say, proposal)
                    if warning:
                        return Advice(reason + say(" Even with the buffer: ", " Dù đã chừa giờ: ") + warning)
                    return proposal
        return Advice(reason + say(
            " I can't safely fix the schedule in one move. Which times are flexible?",
            " Một lần đổi giờ chưa đủ an toàn. Bạn có thể linh động giờ nào?",
        ))

    warning = _transfer_warning(timed, say)
    if warning:
        return Advice(warning)
    flexible = [a for a in active if a.time_mode == "FLEXIBLE"]
    lines = []
    if any(a.time_mode == "AT_TIME" for a in timed):
        lines.append(say("When do the start-only activities end? I can't verify those gaps.",
                         "Các hoạt động chỉ có giờ bắt đầu sẽ kết thúc lúc nào để mình kiểm tra?"))
    elif len(timed) >= 2:
        lines.append(say("Timed stops already have at least 15 min apart. Check actual travel.",
                         "Các khung giờ đã cách nhau ít nhất 15 phút. Hãy kiểm tra đường đi thực tế."))
    if flexible:
        if len({_label(item) for item in flexible}) < len(flexible):
            lines.append(say("Which stops are which? Some names repeat.",
                             "Một số điểm trùng tên. Bạn có thể phân biệt từng điểm không?"))
        else:
            lines.append(_route(request, flexible))
    if not lines:
        lines.append(say("Too few timed stops to compare. Keep the schedule as it is.",
                         "Chưa đủ khung giờ để so sánh. Nên giữ nguyên lịch."))
    return Advice(" ".join(lines))
