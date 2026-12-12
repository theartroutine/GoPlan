from datetime import date
from decimal import Decimal
from uuid import uuid4

from checklists.models import Task
from expenses.proposals import submit_proposal
from polls.services import create_poll
from test_helpers import create_completed_user
from trips.models import TripRole
from trips.services import create_trip


def seed_attention(index, device):
    captain, traveler, payer = [
        create_completed_user(f"pending-{role}-{device}@example.test", role, f"ACT{index}{i}0")
        for i, role in enumerate(("lead", "member", "payer"))
    ]
    trip = create_trip(captain=captain, name="Pier weekend", destination="Da Nang",
                       start_date=date.today(), end_date=date.today())
    member = trip.memberships.create(user=traveler, role=TripRole.MEMBER)
    trip.memberships.create(user=payer, role=TripRole.MEMBER)
    Task.objects.create(trip=trip, request_id=uuid4(), title="Pack raincoats", assignee=member)
    Task.objects.create(trip=trip, request_id=uuid4(), title="Buy snacks")
    create_poll(trip.pk, captain, request_id=uuid4(), question="Breakfast?", choices=["Cafe", "Pier"])
    submit_proposal(trip_id=trip.pk, actor=payer, request_id=uuid4(), title="Ferry", description="",
                    currency_code=trip.currency_code, total_amount=Decimal("40000"),
                    participant_ids=[payer.pk, captain.pk])
