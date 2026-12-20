from collections import Counter
from datetime import time
from decimal import Decimal

from django.db import connection
from django.db.models.signals import post_init
from django.test import TestCase, override_settings
from django.test.utils import CaptureQueriesContext
from django.utils import timezone

from ai.agent.context import build_agent_context_bundle
from expenses.models import (
    Expense, ExpenseContribution, ExpenseParticipant, SettlementStatus,
    SettlementTransfer, SplitMode, TripSettlement,
)
from expenses.serializers import serialize_dashboard_response
from expenses.services import build_expense_dashboard, expense_rows, list_dashboard_expenses
from test_helpers import create_completed_user
from trips.models import (
    MemberStatus, TimelineActivity, TimelineActivityAssigneeScope,
    TimelineActivityReminder, TimelineActivityTimeMode, TripMember, TripRole,
)
from trips.serializers import build_timeline_response
from trips.services import TripNotFoundError, create_trip, get_trip_timeline


@override_settings(GOPLAN_AI_CONTEXT_TIMELINE_ACTIVITY_LIMIT=120, GOPLAN_AI_CONTEXT_EXPENSE_LIMIT=80)
class BoundedContextTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.captain, cls.member, cls.former = [
            create_completed_user(f"bounded{i}@example.com", f"bounded{i}", f"CAP00{i}")
            for i in range(3)
        ]
        cls.trip = create_trip(
            captain=cls.captain, name="Bounded", destination="Hue",
            start_date="2026-07-01", end_date="2026-07-03",
        )
        cls.trip.refresh_from_db()
        for user, status in [(cls.member, MemberStatus.ACTIVE), (cls.former, MemberStatus.LEFT)]:
            TripMember.objects.create(trip=cls.trip, user=user, role=TripRole.MEMBER, status=status)
        cls.trip.timeline_sections.create(section_date=cls.trip.end_date, label="Day 3")
        cls.days = list(cls.trip.timeline_sections.all())
        cls.participants = [
            {
                "membership_id": str(cls.trip.memberships.get(user=user).pk),
                "user_id": str(user.pk),
                "label": f"{user.display_name} ({user.identify_tag})",
            }
            for user in (cls.captain, cls.member)
        ]

    def add_rows(self, day, activity_count, expense_count):
        activities = TimelineActivity.objects.bulk_create([
            TimelineActivity(
                trip=self.trip, section=day, position=i, title=f"Stop {i}",
                time_mode=TimelineActivityTimeMode.AT_TIME, start_time=time(9),
                assignee_scope=TimelineActivityAssigneeScope.USER, assignee_user=self.member,
            )
            for i in range(activity_count)
        ])
        now = timezone.now()
        TimelineActivityReminder.objects.bulk_create([
            TimelineActivityReminder(activity=a, offset_minutes_before=30, due_at_utc=now)
            for a in activities
        ])
        expenses = Expense.objects.bulk_create([
            Expense(
                trip=self.trip, title=f"Bill {i}", total_amount=100, currency_code=self.trip.currency_code,
                collector=self.captain, created_by=self.captain, split_mode=SplitMode.AMOUNT,
            )
            for i in range(expense_count)
        ])
        ExpenseParticipant.objects.bulk_create([
            ExpenseParticipant(expense=e, user=user, share_amount=amount, display_name_snapshot=user.display_name)
            for e in expenses for user, amount in [(self.captain, 35), (self.member, 65)]
        ])
        ExpenseContribution.objects.bulk_create([
            ExpenseContribution(expense=e, user=self.member, amount=75, updated_by=self.captain)
            for e in expenses
        ])

    def measured_bundle(self, actor=None):
        counts = Counter()

        def record(sender, **kwargs):
            counts[sender] += 1

        post_init.connect(record)
        try:
            with CaptureQueriesContext(connection) as queries:
                bundle = build_agent_context_bundle(trip=self.trip, actor=actor or self.member)
        finally:
            post_init.disconnect(record)
        return bundle, counts, len(queries)

    def test_reads_are_bounded_across_days_and_expenses(self):
        self.add_rows(self.days[0], 2, 2)
        _, _, small_queries = self.measured_bundle()
        self.add_rows(self.days[1], 118, 79)
        self.add_rows(self.days[2], 1, 0)
        bundle, counts, large_queries = self.measured_bundle()
        self.assertEqual(large_queries, small_queries)
        self.assertEqual(counts[TimelineActivity], 120)
        self.assertEqual(counts[TimelineActivityReminder], 120)
        self.assertEqual(counts[Expense], 80)
        self.assertEqual(counts[ExpenseParticipant], 0)
        self.assertEqual(counts[ExpenseContribution], 0)
        self.assertEqual([len(s["activities"]) for s in bundle.context["timeline"]["sections"]], [2, 118, 0])

    @override_settings(GOPLAN_AI_CONTEXT_TIMELINE_ACTIVITY_LIMIT=1, GOPLAN_AI_CONTEXT_EXPENSE_LIMIT=1)
    def test_ties_at_the_cutoff_use_stable_ids(self):
        self.add_rows(self.days[0], 2, 2)
        now = timezone.now()
        self.trip.timeline_activities.update(created_at=now, position=0)
        self.trip.expenses.update(created_at=now)
        bundle = build_agent_context_bundle(trip=self.trip, actor=self.member)
        first = self.trip.timeline_activities.order_by("id").first()
        newest = self.trip.expenses.order_by("-id").first()
        self.assertEqual(list(bundle.target_versions["timeline_activity"]), [str(first.id)])
        self.assertEqual(list(bundle.target_versions["expense"]), [str(newest.id)])

    @override_settings(GOPLAN_AI_CONTEXT_TIMELINE_ACTIVITY_LIMIT=0, GOPLAN_AI_CONTEXT_EXPENSE_LIMIT=0)
    def test_zero_limits_keep_section_metadata_and_full_totals(self):
        self.add_rows(self.days[0], 1, 1)
        bundle = build_agent_context_bundle(trip=self.trip, actor=self.member)
        self.assertEqual(bundle.target_versions, {
            "timeline_activity": {}, "expense": {}, "expense_participants": self.participants,
        })
        self.assertEqual(len(bundle.context["sections"]), 3)
        self.assertEqual(bundle.context["expenses"]["summary"]["total_amount"], "100")
        self.assertEqual(bundle.context["expenses"]["my_balance"]["balance"], "10")

    @override_settings(GOPLAN_AI_CONTEXT_TIMELINE_ACTIVITY_LIMIT=1, GOPLAN_AI_CONTEXT_EXPENSE_LIMIT=1)
    def test_capped_context_matches_full_reads_for_both_roles(self):
        self.add_rows(self.days[0], 2, 2)
        self.add_rows(self.days[2], 1, 0)
        newest, oldest = self.trip.expenses.all()
        ExpenseParticipant.objects.filter(expense=oldest, user=self.member).update(user=self.former)
        ExpenseContribution.objects.filter(expense=oldest).update(user=self.former)
        ExpenseContribution.objects.create(expense=oldest, user=self.captain, amount=60, updated_by=self.captain)
        settlement = TripSettlement.objects.create(trip=self.trip, status=SettlementStatus.FINALIZED)
        SettlementTransfer.objects.create(
            settlement=settlement, payer=self.captain, recipient=self.member,
            amount=Decimal("25"), payer_marked_sent_at=timezone.now(),
        )
        sections, types = get_trip_timeline(self.trip)
        first = sections[0].activities.all()[0]
        for actor in (self.member, self.captain):
            with self.subTest(actor=actor.id):
                bundle = build_agent_context_bundle(trip=self.trip, actor=actor)
                timeline = build_timeline_response(
                    trip=self.trip, sections=sections, custom_types=types, is_captain=actor == self.captain,
                    is_terminal=False, viewer_user_id=actor.id,
                )
                for i, section in enumerate(timeline["sections"]):
                    section["activities"] = section["activities"][:1] if i == 0 else []
                full = build_expense_dashboard(trip_id=self.trip.id, actor=actor)
                full["expenses"] = expense_rows(list_dashboard_expenses(self.trip)[:1])
                dashboard = serialize_dashboard_response(full, request_user=actor)
                dashboard.pop("budget_estimate")
                self.assertEqual(bundle.context["timeline"], timeline)
                self.assertEqual(bundle.context["expenses"], dashboard)
                self.assertEqual(bundle.target_versions, {
                    "expense_participants": self.participants,
                    "expense": {str(newest.id): {
                        "type": "expense", "id": str(newest.id), "updated_at": newest.updated_at.isoformat(),
                        "title": newest.title, "total_amount": str(newest.total_amount),
                    }},
                    "timeline_activity": {str(first.id): {
                        "type": "timeline_activity", "id": str(first.id), "updated_at": first.updated_at.isoformat(),
                        "title": first.title, "status": first.status,
                    }},
                })
        with self.assertRaises(TripNotFoundError):
            build_agent_context_bundle(trip=self.trip, actor=self.former)

    def test_expense_context_matches_dashboard_at_every_limit(self):
        self.add_rows(self.days[0], 0, 4)
        exact, member_held, former_paid, missing = self.trip.expenses.order_by("created_at", "id")
        ExpenseContribution.objects.create(expense=exact, user=self.captain, amount=25, updated_by=self.captain)
        # A member collector holds this bill's surplus.
        Expense.objects.filter(pk=member_held.pk).update(collector=self.member)
        ExpenseContribution.objects.create(expense=member_held, user=self.captain, amount=60, updated_by=self.captain)
        # A former participant's snapshot and payment still count.
        ExpenseParticipant.objects.filter(expense=former_paid, user=self.member).update(user=self.former)
        ExpenseContribution.objects.filter(expense=former_paid).update(user=self.former)
        ExpenseContribution.objects.create(expense=former_paid, user=self.captain, amount=60, updated_by=self.captain)
        TripSettlement.objects.create(trip=self.trip, status=SettlementStatus.FINALIZED)
        # Newest first: the exact reverse of the (created_at, id) unpacking above.
        rows = [missing.id, former_paid.id, member_held.id, exact.id]
        for limit in (0, 1, 2, 80):
            for actor in (self.member, self.captain):
                with self.subTest(limit=limit, actor=actor.id), override_settings(GOPLAN_AI_CONTEXT_EXPENSE_LIMIT=limit):
                    bundle, counts, _ = self.measured_bundle(actor)
                    full = build_expense_dashboard(trip_id=self.trip.id, actor=actor)
                    full["expenses"] = expense_rows(list_dashboard_expenses(self.trip)[:limit])
                    dashboard = serialize_dashboard_response(full, request_user=actor)
                    dashboard.pop("budget_estimate")
                    self.assertEqual(bundle.context["expenses"], dashboard)
                    included = [str(pk) for pk in rows[:limit]]
                    self.assertEqual(list(bundle.target_versions["expense"]), included)
                    self.assertEqual(bundle.context["coverage"]["expenses"], {
                        "included": len(included), "total": 4, "summary_scope": "trip",
                    })
                    self.assertEqual(counts[Expense], len(included))
                    self.assertEqual(counts[ExpenseParticipant], 0)
                    self.assertEqual(counts[ExpenseContribution], 0)
        self.assertEqual(dashboard["summary"], {
            "total_amount": "400", "paid_amount": "445", "missing_amount": "25", "surplus_amount": "70",
        })
        self.assertEqual(dashboard["member_balances"], {
            str(self.captain.id): {"balance": "-30"},
            str(self.member.id): {"balance": "-5"},
            str(self.former.id): {"balance": "10"},
        })
