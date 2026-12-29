import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from threading import Barrier

from django.db import connections
from django.test import TestCase, TransactionTestCase
from rest_framework.test import APIClient

from test_helpers import create_completed_user
from trips.models import TripInvitation, TripMember, TripRole, TripStatus
from trips.services import accept_invitation, cancel_trip, create_trip, leave_trip, remove_member

from .models import Task
from .services import MAX_TASKS, _snapshot


def group():
    captain, member, other = [
        create_completed_user(f"{role}@example.test", role, f"TSK00{i}")
        for i, role in enumerate(["lead", "member", "other"])
    ]
    trip = create_trip(captain=captain, name="Camp", destination="Lake",
                       start_date=date.today(), end_date=date.today())
    assigned = TripMember.objects.create(trip=trip, user=member, role=TripRole.MEMBER)
    return trip, captain, assigned, other


class ChecklistTests(TestCase):
    def setUp(self):
        self.trip, self.lead, self.assigned, self.other = group()
        self.member = self.assigned.user
        self.url = f"/api/trips/{self.trip.id}/checklist"
        self.client = APIClient()
        self.client.force_authenticate(self.lead)
        self.payload = {"title": "  Pack  ", "request_id": str(uuid.uuid4()), "assignee_id": str(self.assigned.id)}

    def create(self):
        response = self.client.post(self.url, self.payload, format="json")
        self.assertEqual(response.status_code, 201)
        task = response.json()["tasks"][0]
        self.assertEqual(task["title"], "Pack")
        return f"{self.url}/{task['id']}"

    def test_snapshot_reads_only_roster_details_and_tasks(self):
        captain = self.trip.memberships.get(user=self.lead)
        self.member.display_name = "Guest"
        self.member.save(update_fields=["display_name"])
        with self.assertNumQueries(2) as queries:
            result = _snapshot(self.trip, captain)
        self.assertEqual(result["members"], [
            {"id": captain.pk, "name": self.lead.display_name, "tag": self.lead.identify_tag},
            {"id": self.assigned.pk, "name": "Guest", "tag": self.member.identify_tag},
        ])
        for query in queries:
            self.assertNotIn('"password"', query["sql"])
            self.assertNotIn('"email"', query["sql"])

    def test_roster_tag_matches_incomplete_profiles(self):
        self.member.is_profile_completed = False
        for name, code in [(None, "TSK001"), ("", "TSK001"), ("member", None), ("member", "")]:
            with self.subTest(name=name, code=code):
                self.member.identify_name = name
                self.member.identify_code = code
                self.member.save(update_fields=["is_profile_completed", "identify_name", "identify_code"])
                members = self.client.get(self.url).json()["members"]
                self.assertEqual(members[1]["tag"], self.member.identify_tag)

    def test_input_scope_and_limits(self):
        self.client.force_authenticate(None)
        self.assertEqual(self.client.get(self.url).status_code, 401)
        self.client.force_authenticate(self.other)
        self.assertEqual(self.client.get(self.url).status_code, 404)
        self.assertEqual(self.client.post(self.url, self.payload, format="json").status_code, 404)
        another = create_trip(captain=self.other, name="Away", destination="Bay",
                              start_date=date.today(), end_date=date.today())
        foreign = TripMember.objects.get(trip=another)
        self.client.force_authenticate(self.lead)
        for invalid in [{"title": " "}, {"title": "x" * 201}, {"assignee_id": str(foreign.id)}, {"done": True}]:
            response = self.client.post(self.url, {**self.payload, **invalid}, format="json")
            self.assertEqual(response.status_code, 400)
        item = self.create()
        for invalid in [{}, {"title": "Name", "done": True}, {"assignee_id": str(foreign.id)}]:
            self.assertEqual(self.client.patch(item, {"version": 1, **invalid}, format="json").status_code, 400)
        self.client.force_authenticate(self.other)
        wrong = item.replace(str(self.trip.pk), str(another.pk))
        self.assertEqual(self.client.delete(wrong, {"version": 1}, format="json").status_code, 404)
        self.client.force_authenticate(self.lead)
        Task.objects.bulk_create([
            Task(trip=self.trip, title="Extra", request_id=uuid.uuid4()) for _ in range(MAX_TASKS - 1)
        ])
        self.assertEqual(self.client.post(self.url, {**self.payload, "request_id": str(uuid.uuid4())},
                                          format="json").status_code, 409)
        self.assertEqual(Task.objects.count(), MAX_TASKS)

    def test_completion_requires_a_json_boolean(self):
        item = self.create()
        for value in ["yes", "false", 0, 1, None]:
            with self.subTest(value=value):
                response = self.client.patch(item, {"version": 1, "done": value}, format="json")
                self.assertEqual(response.status_code, 400)
                self.assertIn("done", response.json())
        self.assertEqual(Task.objects.get().version, 1)

    def test_retries_do_not_duplicate_overwrite_or_restore(self):
        item = self.create()
        self.assertEqual(self.create(), item)
        self.assertEqual(Task.objects.count(), 1)
        change = {"version": 1, "title": "Reserve", "assignee_id": None}
        self.assertEqual(self.client.patch(item, change, format="json").status_code, 200)
        self.assertEqual(self.client.delete(item, {"version": 1}, format="json").status_code, 409)
        self.assertEqual(self.client.post(self.url, self.payload, format="json").status_code, 409)
        self.assertEqual(Task.objects.get().title, "Reserve")
        self.assertEqual(self.client.delete(item, {"version": 2}, format="json").json()["tasks"], [])
        self.assertEqual(self.client.post(self.url, self.payload, format="json").status_code, 409)
        self.assertEqual(self.client.get(self.url).json()["tasks"], [])

    def test_current_roles_and_assignment(self):
        item = self.create()
        self.client.force_authenticate(self.member)
        self.assertEqual(self.client.post(self.url, self.payload, format="json").status_code, 403)
        self.assertEqual(self.client.delete(item, {"version": 1}, format="json").status_code, 403)
        for changes in [{"title": "No"}, {"assignee_id": None}]:
            self.assertEqual(self.client.patch(item, {"version": 1, **changes}, format="json").status_code, 403)
        self.assertEqual(self.client.patch(item, {"version": 1, "done": True}, format="json").status_code, 200)
        self.assertEqual(Task.objects.get().completed_by, self.member)
        self.assertEqual(self.client.patch(item, {"version": 2, "done": False}, format="json").status_code, 200)
        self.assertIsNone(Task.objects.get().completed_at)
        TripMember.objects.filter(trip=self.trip, user=self.lead).update(role=TripRole.MEMBER)
        TripMember.objects.filter(pk=self.assigned.pk).update(role=TripRole.CAPTAIN)
        self.assertTrue(self.client.get(self.url).json()["can_manage"])
        self.assertEqual(self.client.patch(item, {"version": 3, "assignee_id": None}, format="json").status_code, 200)
        self.client.force_authenticate(self.lead)
        self.assertFalse(self.client.get(self.url).json()["can_manage"])
        for change in [{"done": True}, {"title": "No"}]:
            self.assertEqual(self.client.patch(item, {"version": 4, **change}, format="json").status_code, 403)
        self.client.force_authenticate(self.member)
        self.assertEqual(self.client.patch(item, {"version": 4, "done": True}, format="json").status_code, 200)

    def test_departure_preserves_completion_and_rejoin_does_not_restore(self):
        item = self.create()
        self.client.force_authenticate(self.member)
        self.client.patch(item, {"version": 1, "done": True}, format="json")
        completed = Task.objects.get().completed_at
        self.assertIsNotNone(completed)
        remove_member(self.trip.pk, self.member.pk, self.lead)
        self.assertEqual(self.client.get(self.url).status_code, 404)
        self.client.force_authenticate(self.lead)
        roster = self.client.get(self.url).json()
        self.assertEqual([m["id"] for m in roster["members"]], [roster["membership_id"]])
        self.client.force_authenticate(self.member)
        invitation = TripInvitation.objects.create(trip=self.trip, inviter=self.lead, invitee=self.member)
        joined = accept_invitation(invitation.pk, self.member)
        task = Task.objects.get()
        self.assertEqual((task.assignee, task.version, task.completed_at, task.completed_by),
                         (None, 3, completed, self.member))
        self.assertEqual(self.client.patch(item, {"version": 3, "done": False}, format="json").status_code, 403)
        self.client.force_authenticate(self.lead)
        self.assertEqual(self.client.patch(item, {"version": 3, "assignee_id": self.payload["assignee_id"]},
                                           format="json").status_code, 400)
        self.assertEqual(self.client.patch(item, {"version": 3, "assignee_id": str(joined.pk)},
                                           format="json").status_code, 200)
        leave_trip(self.trip.pk, self.member)
        task.refresh_from_db()
        self.assertEqual((task.assignee, task.version, task.completed_at), (None, 5, completed))

    def test_terminal_read_only(self):
        item = self.create()
        for status in [TripStatus.COMPLETED, TripStatus.CANCELLED]:
            self.trip.status = status
            self.trip.save()
            for user in [self.member, self.lead]:
                self.client.force_authenticate(user)
                result = self.client.get(self.url).json()
                self.assertFalse(result["writable"] or result["can_manage"])
                self.assertEqual(len(result["tasks"]), 1)
                self.assertEqual(self.client.post(self.url, self.payload, format="json").status_code, 409)
                self.assertEqual(self.client.patch(item, {"version": 1, "done": True}, format="json").status_code, 409)
                self.assertEqual(self.client.delete(item, {"version": 1}, format="json").status_code, 409)


class ChecklistRaceTests(TransactionTestCase):
    def test_duplicate_create_competing_edits_and_close(self):
        trip, captain, assigned, _ = group()
        url = f"/api/trips/{trip.pk}/checklist"
        payload = {"title": "Pack", "request_id": str(uuid.uuid4()), "assignee_id": str(assigned.pk)}

        def race(first, second):
            barrier = Barrier(2, timeout=10)

            def run(action):
                try:
                    client = APIClient()
                    client.force_authenticate(captain)
                    barrier.wait()
                    return action(client)
                finally:
                    connections.close_all()

            with ThreadPoolExecutor(2) as pool:
                return list(pool.map(run, [first, second]))

        def add(client):
            return client.post(url, payload, format="json").status_code

        self.assertEqual(race(add, add), [201, 201])
        item = f"{url}/{Task.objects.get().pk}"

        def edit(title, version):
            return lambda client: client.patch(item, {"version": version, "title": title}, format="json").status_code

        self.assertCountEqual(race(edit("A", 1), edit("B", 1)), [200, 409])
        self.assertEqual(Task.objects.get().version, 2)
        result, _ = race(edit("C", 2), lambda _: cancel_trip(trip.pk, captain))
        self.assertIn(result, [200, 409])
        self.assertEqual(Task.objects.get().version, 3 if result == 200 else 2)
        self.assertEqual(race(edit("D", 3), add), [409, 409])
