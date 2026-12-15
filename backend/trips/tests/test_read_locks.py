from concurrent.futures import ThreadPoolExecutor
from datetime import date

from django.db import OperationalError, connection, connections, transaction
from django.test import TransactionTestCase
from django.test.utils import CaptureQueriesContext
from rest_framework.test import APIClient

from checklists.services import read_checklist
from expenses.services import build_expense_report
from test_helpers import create_completed_user
from trips.models import Trip, TripMember, TripRole, TripStatus
from trips.services import create_trip
from trips.services.close_out import get_trip_close_out


class TripReadLockTests(TransactionTestCase):
    """Reads share the trip row with each other but still wait for writers."""

    def setUp(self):
        self.captain, self.member, self.outsider = [
            create_completed_user(f"lock{i}@example.test", f"lock{i}", f"LCK00{i}") for i in range(3)
        ]
        self.trip = create_trip(captain=self.captain, name="Lake", destination="Lake",
                                start_date=date.today(), end_date=date.today())
        TripMember.objects.create(trip=self.trip, user=self.member, role=TripRole.MEMBER)
        Trip.objects.filter(pk=self.trip.pk).update(status=TripStatus.ONGOING)
        self.reads = {
            "checklist": lambda: read_checklist(self.trip.pk, self.member),
            "report": lambda: build_expense_report(trip_id=self.trip.pk, actor=self.member),
            "close-out": lambda: get_trip_close_out(self.trip.pk, self.captain),
        }

    def read_while_locked(self, mode, read):
        def attempt():
            try:
                with transaction.atomic():
                    with connection.cursor() as cursor:
                        cursor.execute("SET LOCAL lock_timeout = '300ms'")
                    read()
                return "read"
            except OperationalError as exc:
                # Only a lock timeout proves the read waited for the row.
                if getattr(exc.__cause__, "sqlstate", None) != "55P03":
                    raise
                return "blocked"
            finally:
                connections.close_all()

        with transaction.atomic():
            # Another session holding the trip row, like a concurrent reader or writer.
            list(Trip.objects.raw(f"SELECT * FROM trips_trip WHERE id = %s FOR {mode}", [self.trip.pk]))
            with ThreadPoolExecutor(max_workers=1) as pool:
                return pool.submit(attempt).result(timeout=10)

    def test_reads_do_not_wait_for_other_readers(self):
        for name, read in self.reads.items():
            with self.subTest(name):
                self.assertEqual(self.read_while_locked("SHARE", read), "read")

    def test_reads_still_wait_for_writers(self):
        for name, read in self.reads.items():
            with self.subTest(name):
                self.assertEqual(self.read_while_locked("UPDATE", read), "blocked")

    def test_outsiders_are_rejected_before_any_row_lock(self):
        client = APIClient()
        client.force_authenticate(self.outsider)
        for path in ["checklist", "expenses/report", "close-out"]:
            with self.subTest(path), CaptureQueriesContext(connection) as queries:
                self.assertEqual(client.get(f"/api/trips/{self.trip.pk}/{path}").status_code, 404)
                self.assertFalse([q["sql"] for q in queries if " FOR " in q["sql"]])

    def test_member_cannot_preview_close_out_and_takes_no_exclusive_lock(self):
        client = APIClient()
        client.force_authenticate(self.member)
        with CaptureQueriesContext(connection) as queries:
            self.assertEqual(client.get(f"/api/trips/{self.trip.pk}/close-out").status_code, 403)
        self.assertFalse([q["sql"] for q in queries if "FOR UPDATE" in q["sql"]])
