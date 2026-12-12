"""Independent travelers and tool calls for the web draft review journey."""

import json
from datetime import date, timedelta

from ai.deepseek import DeepSeekToolResult, DeepSeekUsage, ToolCallParsed
from chat.models import ChatMessage
from test_helpers import create_completed_user
from trips.models import TripRole
from trips.services import create_trip

TRIP_NAME = "Draft review trip"


def seed_draft_review(index, device):
    captain, member = [
        create_completed_user(
            f"review-{role}-{device}@example.test", role, f"DRV{index}{i}0", display_name=name,
        )
        for i, (role, name) in enumerate([("lead", "Kim Lake"), ("rider", "Linh Hill")])
    ]
    day = date.today() + timedelta(days=7)
    trip = create_trip(
        captain=captain, name=TRIP_NAME, destination="Hue", start_date=day, end_date=day,
    )
    trip.memberships.create(user=member, role=TripRole.MEMBER)
    # Move the editor beyond the virtual window when paging back in chat.
    ChatMessage.objects.bulk_create([
        ChatMessage(trip=trip, sender=captain, change_sequence=i, content=f"Route stop {i}")
        for i in range(1, 51)
    ])
    trip.chat_change_sequence = 50
    trip.save(update_fields=["chat_change_sequence"])


def review_actions(context):
    activity = {
        "section_id": context["sections"][0]["section_id"],
        "title": "Museum visit",
        "system_type": "SIGHTSEEING",
        "time_mode": "TIME_RANGE",
        "location_label": "Gallery " + "A" * 90,
    }
    return DeepSeekToolResult(
        text=None,
        tool_calls=[
            ToolCallParsed("visit", "create_timeline_activity", json.dumps(activity)),
            ToolCallParsed("taxi", "create_expense", json.dumps({"title": "ế" * 121, "total_amount": "50000"})),
            ToolCallParsed("reply", "respond_to_user", '{"message":"Review the details."}'),
        ],
        usage=DeepSeekUsage(10, 5, 15),
        finish_reason="tool_calls",
    )
