"""Best-effort hints. Clients read the authorized snapshot through HTTP."""

from typing import Literal, get_args

from asgiref.sync import async_to_sync
from channels.layers import get_channel_layer
from django.db import transaction


TripDomain = Literal["timeline", "expenses", "trip", "polls", "checklist", "documents"]
TRIP_DOMAINS = get_args(TripDomain)


def trip_group(trip_id):
    return f"trip_tabs_{trip_id}"


def invalidate_trip_tab(trip_id, domain: TripDomain) -> None:
    def publish():
        async_to_sync(get_channel_layer().group_send)(
            trip_group(trip_id),
            {"type": "trip_tab_push", "trip_id": str(trip_id), "domain": domain},
        )

    # Includes the outer transaction of proposal approvals and AI batches.
    # A transport failure must never make a committed write look unsuccessful.
    transaction.on_commit(publish, robust=True)
