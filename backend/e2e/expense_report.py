from datetime import date
from decimal import Decimal

from expenses.services import create_expense, set_contribution
from test_helpers import create_completed_user
from trips.models import TripRole
from trips.services import create_trip, leave_trip


def seed_expense_report(index, device):
    lead, member, former = [
        create_completed_user(
            f"report-{role}-{device}@example.test", role, f"REP{index}{i}0", display_name=name,
        )
        for i, (role, name) in enumerate([("lead", "Minh Lake"), ("guest", "An Park"), ("former", "Sơn Hill")])
    ]
    trip = create_trip(
        captain=lead, name="Report weekend", destination="Hue", currency_code="USD",
        start_date=date.today(), end_date=date.today(),
    )
    for user in [member, former]:
        trip.memberships.create(user=user, role=TripRole.MEMBER)
    expense = create_expense(
        trip_id=trip.pk, actor=lead, title='=Taxi, "Huế"', total_amount=Decimal("10.01"),
        split_mode="AMOUNT", split_values={
            lead.id: Decimal("3.33"), member.id: Decimal("5.67"), former.id: Decimal("1.01"),
        },
    )
    set_contribution(trip_id=trip.pk, expense_id=expense.pk, actor=lead,
                     target_user_id=lead.id, amount=Decimal("11.51"))
    leave_trip(trip.pk, former)
