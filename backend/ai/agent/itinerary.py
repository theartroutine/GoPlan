"""Local itinerary turns, isolated from provider-generated actions and chat history."""

from datetime import datetime, time
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from django.conf import settings
from django.db import transaction
from django.db.models import Q
from django.utils import timezone

from ai.agent.handlers import HandlerResult, update_timeline_activity
from ai.agent.schemas import UpdateTimelineActivityArgs
from ai.chat_changes import lock_active_trip_member_for_ai_action, lock_trip_for_ai_chat_change
from ai.models import AIActionDraftStatus, AIInteraction
from trips.models import TimelineActivity, TripMember, TripStatus

from .itinerary_planner import plan_day
from .itinerary_request import Request, is_ambiguous_apply, is_itinerary_request, parse_request


_ASK_DAY_EN = "Which upcoming trip day should I check?"
_ASK_DAY_VI = "Bạn muốn kiểm tra ngày nào trong chuyến đi?"


def _day_items(trip, day):
    limit = max(0, min(120, settings.GOPLAN_AI_CONTEXT_TIMELINE_ACTIVITY_LIMIT))
    rows = list(
        TimelineActivity.objects.filter(trip=trip, section__trip=trip, section__section_date=day)
        .only("title", "system_type", "time_mode", "start_time", "end_time", "status",
              "location_mode", "place_provider", "place_provider_id", "place_lat", "place_lng",
              "updated_at", "assignee_scope", "assignee_user_id")
        .annotate(constrained=~Q(booking_reference="", note="", location_note="", external_link="",
                                 meeting_point="", contact_name="", contact_phone=""))
        .order_by("position", "created_at", "id")[:limit + 1]
    )
    return rows if len(rows) <= limit else None


def _snapshot(trip, day, items):
    return {
        "day": day.isoformat(),
        "timezone": trip.timezone,
        "start": trip.start_date.isoformat(),
        "end": trip.end_date.isoformat(),
        "versions": {str(item.id): item.updated_at.isoformat() for item in items},
    }


def itinerary_is_current(draft, target):
    """Called under the trip lock, after the existing target version check."""
    expected = draft.preconditions["itinerary"]
    trip = draft.trip
    day = target.section.section_date
    items = _day_items(trip, day)
    if not items or expected != _snapshot(trip, day, items):
        return False
    now = timezone.now().astimezone(ZoneInfo(trip.timezone))
    if day < now.date():
        return False
    advice = plan_day(Request(vi=False, day=day), items, now)
    return advice.target == target and draft.payload["data"] == {
        "start_time": advice.start.isoformat(),
        "end_time": advice.end.isoformat(),
    }


def itinerary_reply(interaction):
    follow_up = is_ambiguous_apply(interaction.prompt)
    if not follow_up and not is_itinerary_request(interaction.prompt):
        return None

    with transaction.atomic():
        trip = lock_trip_for_ai_chat_change(trip_id=interaction.trip_id)
        try:
            lock_active_trip_member_for_ai_action(locked_trip=trip, actor=interaction.requested_by)
        except TripMember.DoesNotExist:
            return HandlerResult()
        if not trip.chat_messages.filter(
            pk=interaction.prompt_message_id, sender=interaction.requested_by,
            deleted_for_everyone_at__isnull=True,
        ).exclude(hidden_for_users__user=interaction.requested_by).exists():
            return HandlerResult()
        if follow_up:
            # Only classify the previous visible turn. Never replay its proposed updates.
            previous = (
                AIInteraction.objects.filter(
                    trip=trip, response_message__isnull=False,
                    response_message__deleted_for_everyone_at__isnull=True,
                    prompt_message__deleted_for_everyone_at__isnull=True,
                )
                .exclude(prompt_message__hidden_for_users__user=interaction.requested_by)
                .exclude(response_message__hidden_for_users__user=interaction.requested_by)
                .order_by("-response_message__created_at", "-id")
                .annotate(asked_day=(
                    Q(response_message__content__startswith=_ASK_DAY_EN)
                    | Q(response_message__content__startswith=_ASK_DAY_VI)
                ))
                .values_list("prompt", "asked_day").first()
            )
            if not previous or not (is_itinerary_request(previous[0]) or previous[1]):
                return None
        try:
            now = timezone.now().astimezone(ZoneInfo(trip.timezone))
        except (ZoneInfoNotFoundError, ValueError):
            return HandlerResult(message="Check the trip timezone. Hãy kiểm tra múi giờ chuyến đi.")
        request = parse_request(interaction.prompt, trip, now.date())
        day, say = request.day, request.say
        if trip.status in {TripStatus.COMPLETED, TripStatus.CANCELLED} or now.date() > trip.end_date:
            return HandlerResult(message=say(
                "There are no upcoming days to adjust on this trip.",
                "Chuyến đi này không còn ngày sắp tới để điều chỉnh.",
            ))
        if not day or day < now.date():
            number = max(1, (now.date() - trip.start_date).days + 1)
            return HandlerResult(message=say(
                f'{_ASK_DAY_EN} Try “Optimize day {number}”.',
                f'{_ASK_DAY_VI} Hãy nhắn “Tối ưu ngày {number}”.',
            ))
        # A wall-clock buffer is unreliable on days with an offset transition.
        if (datetime.combine(day, time.min, now.tzinfo).utcoffset()
                != datetime.combine(day, time.max, now.tzinfo).utcoffset()):
            return HandlerResult(message=say(
                "The clocks change that day. Please verify the local times manually.",
                "Ngày đó có đổi giờ. Hãy kiểm tra giờ địa phương thủ công.",
            ))
        items = _day_items(trip, day)
        if items is None:
            return HandlerResult(message=say(
                "Too many activities for a complete day check. Please review the timeline.",
                "Quá nhiều hoạt động để kiểm tra trọn ngày. Hãy xem lại lịch trình.",
            ))
        advice = plan_day(request, items, now)
        message = f"{day.isoformat()} · {advice.message}"
        if advice.target is None:
            return HandlerResult(message=message)
        if not request.apply:
            return HandlerResult(message=message + say(
                f' For a draft, ask “Apply optimization for {day}”.',
                f' Để tạo bản nháp, hãy nhắn “Áp dụng tối ưu {day}”.',
            ))

        args = UpdateTimelineActivityArgs(
            activity_id=advice.target.id, start_time=advice.start, end_time=advice.end,
        )
        with transaction.atomic():
            result = update_timeline_activity(
                trip=trip, interaction=interaction, actor=interaction.requested_by, args=args,
            )
            if result.draft.status != AIActionDraftStatus.READY:
                transaction.set_rollback(True)
                return HandlerResult(message=say(
                    "Check the activity details before drafting this change.",
                    "Hãy kiểm tra thông tin hoạt động trước khi tạo bản nháp.",
                ))
            result.draft.preconditions["itinerary"] = _snapshot(trip, day, items)
            result.draft.save(update_fields=["preconditions"])
        result.message = message + say(" The captain must confirm the draft.",
                                       " Trưởng nhóm cần xác nhận bản nháp.")
        return result
