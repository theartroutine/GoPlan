from datetime import date
from decimal import Decimal
from uuid import uuid4

from django.utils import timezone

from checklists.models import Task
from expenses.proposals import submit_proposal
from expenses.services import create_expense, set_contribution
from test_helpers import create_completed_user
from trips.models import TimelineActivity, TripInvitation, TripRole
from trips.services import create_trip, start_trip


def seed_close_out(index, device):
    for kind, name in enumerate(["Hill retreat", "River retreat"]):
        lead, guest, invitee = [
            create_completed_user(
                f"finish{kind}-{role}-{device}@example.test", role, f"CLS{index}{kind}{i}", display_name=who,
            )
            for i, (role, who) in enumerate([("lead", "Minh Bay"), ("guest", "Linh Park"), ("other", "Sam West")])
        ]
        trip = create_trip(
            captain=lead, name=name, destination="Hue", start_date=date.today(), end_date=date.today(),
        )
        member = trip.memberships.create(user=guest, role=TripRole.MEMBER)
        start_trip(trip.id, lead)
        if kind:
            expense = create_expense(trip_id=trip.pk, actor=lead, title="Ferry", total_amount=Decimal("80000"))
            set_contribution(trip_id=trip.pk, expense_id=expense.pk, actor=lead, target_user_id=lead.pk,
                             amount=Decimal("10000"))
            continue
        TripInvitation.objects.create(trip=trip, inviter=lead, invitee=invitee)
        for status in ["UPCOMING", "DONE", "CANCELLED"]:
            TimelineActivity.objects.create(trip=trip, section=trip.timeline_sections.first(),
                                            title=status.title(), status=status, time_mode="FLEXIBLE")
        Task.objects.create(trip=trip, title="Pack", request_id=uuid4(), completed_at=timezone.now())
        Task.objects.create(trip=trip, title="Return keys", request_id=uuid4(), assignee=member)
        submit_proposal(trip_id=trip.pk, actor=guest, request_id=uuid4(), title="Tea", description="",
                        currency_code="VND", total_amount=Decimal("25000"), participant_ids=[guest.pk, lead.pk])
