from datetime import date
from decimal import Decimal

from expenses.services import create_expense
from test_helpers import create_completed_user
from trips.models import TripRole
from trips.services import create_trip

LEDGER_EXPENSES = 60


def seed_expense_ledger(index, device):
    # More expenses than one dashboard page, so the list must load the rest on request.
    lead, member = [
        create_completed_user(
            f"ledger-{role}-{device}@example.test", role, f"LDG{index}{i}0", display_name=name,
        )
        for i, (role, name) in enumerate([("lead", "Kim Lake"), ("guest", "Bao Hill")])
    ]
    trip = create_trip(
        captain=lead, name="Long ledger", destination="Da Nang", currency_code="USD",
        start_date=date.today(), end_date=date.today(),
    )
    trip.memberships.create(user=member, role=TripRole.MEMBER)
    for number in range(1, LEDGER_EXPENSES + 1):
        create_expense(trip_id=trip.pk, actor=lead, title=f"Receipt {number:02d}", total_amount=Decimal("4.00"))
