from datetime import date, timedelta

from chat.models import ChatMessage
from test_helpers import create_completed_user
from trips.services import create_trip


def seed_chat_history(index, device):
    reader = create_completed_user(
        f"reader-{device}@example.test", "reader", f"LOG{index}00", display_name="Lee Brook",
    )
    day = date.today() + timedelta(days=7)
    trip = create_trip(captain=reader, name="Lake walk", destination="Hue",
                       start_date=day, end_date=day)
    messages = [
        ChatMessage(
            trip=trip, sender=reader, change_sequence=i,
            content=f"Stop {i}" + ("\nMeet at the bridge.\nBring water." if i % 5 == 0 else ""),
        )
        for i in range(1, 121)
    ]
    ChatMessage.objects.bulk_create(messages)
    trip.chat_change_sequence = len(messages)
    trip.save(update_fields=["chat_change_sequence"])
