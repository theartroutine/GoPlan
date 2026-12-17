from concurrent.futures import ThreadPoolExecutor
from datetime import date
from decimal import Decimal
from queue import Queue
from time import monotonic, sleep
from unittest.mock import patch
from uuid import uuid4

from django.db import IntegrityError, connection, connections, transaction
from django.test import TestCase, TransactionTestCase
from django.urls import reverse
from rest_framework.test import APITestCase
from rest_framework.throttling import ScopedRateThrottle

from accounts.models import User
from expenses.proposals import decide_proposal, submit_proposal
from expenses.services import create_expense
from notifications.models import Notification, NotificationType
from test_helpers import create_completed_user, create_verified_user
from trips.models import MemberStatus, Trip, TripInvitation, TripMember, TripRole, TripStatus
from trips.tests.timeline_helpers import make_timeline_activity
from trips.services import (
    CaptainCannotLeaveError, TripPermissionError, accept_invitation, cancel_trip, create_trip,
    decline_invitation, get_captaincies_blocking_user_deletion,
    leave_trip, manage_invite_link, remove_member, send_trip_invitations, transfer_captaincy,
    update_trip, use_invite_link,
)


def make_trip(captain):
    return create_trip(
        captain=captain, name="Lake", destination="Da Nang",
        start_date=date.today(), end_date=date.today(),
    )


RESPONSES = {
    "accept": (accept_invitation, NotificationType.TRIP_INVITATION_ACCEPTED),
    "decline": (decline_invitation, NotificationType.TRIP_INVITATION_DECLINED),
}


def make_handed_off_invitation(key):
    """An inviter who handed captaincy to a successor while a direct invitation is pending."""
    inviter, successor, invitee = (
        create_completed_user(f"{role}-{key}@example.test", f"{role}{key}", f"{code}{key:05d}")
        for role, code in (("inviter", "R"), ("successor", "S"), ("invitee", "E"))
    )
    trip = make_trip(inviter)
    captain = trip.memberships.get()
    target = trip.memberships.create(user=successor, role=TripRole.MEMBER)
    invitation = TripInvitation.objects.create(trip=trip, inviter=inviter, invitee=invitee)
    trip.refresh_from_db()
    transfer_captaincy(trip.id, inviter, captain_membership_id=captain.pk,
                       target_membership_id=target.pk, trip_updated_at=trip.updated_at)
    return trip, invitation, inviter, successor, invitee


def response_recipients(notification_type, invitee):
    return list(Notification.objects.filter(type=notification_type, actor=invitee).values_list("recipient_id", flat=True))


class InvitationResponseRecipientTests(TestCase):
    def test_responses_reach_an_active_inviter_or_else_the_current_captain(self):
        departures = {
            "active former captain": (None, "inviter"),
            "inviter left": (lambda trip, inviter, successor: leave_trip(trip.id, inviter), "successor"),
            "inviter removed": (lambda trip, inviter, successor: remove_member(trip.id, inviter.id, successor), "successor"),
        }
        key = 0
        for response, (respond, notification_type) in RESPONSES.items():
            for case, (depart, expected) in departures.items():
                key += 1
                with self.subTest(response=response, case=case):
                    trip, invitation, inviter, successor, invitee = make_handed_off_invitation(key)
                    if depart:
                        depart(trip, inviter, successor)
                    respond(invitation.id, invitee)
                    invitation.refresh_from_db()
                    self.assertEqual(invitation.inviter, inviter)
                    recipient = {"inviter": inviter, "successor": successor}[expected]
                    self.assertEqual(response_recipients(notification_type, invitee), [recipient.pk])

    def test_responses_reach_the_inviter_who_is_still_the_current_captain(self):
        for key, (response, (respond, notification_type)) in enumerate(RESPONSES.items(), start=100):
            with self.subTest(response=response):
                captain, invitee = (
                    create_completed_user(f"{role}-{key}@example.test", f"{role}{key}", f"{code}{key:05d}")
                    for role, code in (("captain", "C"), ("invitee", "E"))
                )
                trip = make_trip(captain)
                invitation = TripInvitation.objects.create(trip=trip, inviter=captain, invitee=invitee)
                respond(invitation.id, invitee)
                self.assertEqual(response_recipients(notification_type, invitee), [captain.pk])


class CaptaincyTests(APITestCase):
    def setUp(self):
        self.old = create_completed_user("old@example.test", "old", "OLD001")
        self.new = create_completed_user("new@example.test", "new", "NEW001")
        self.other = create_completed_user("other@example.test", "other", "OTH001")
        self.trip = make_trip(self.old)
        self.captain = self.trip.memberships.get()
        self.member = self.trip.memberships.create(user=self.new, role=TripRole.MEMBER)
        self.path = f"/api/trips/{self.trip.id}"
        self.client.force_authenticate(self.old)
        self.payload = {
            "captain_membership_id": str(self.captain.pk),
            "target_membership_id": str(self.member.pk),
            "trip_updated_at": self.client.get(self.path).data["trip"]["updated_at"],
        }

    def post(self, **changes):
        return self.client.post(f"{self.path}/transfer-captaincy", self.payload | changes, format="json")

    def test_only_roles_change_and_a_handback_does_not_revive_an_old_confirmation(self):
        expense = create_expense(trip_id=self.trip.pk, actor=self.old, title="Bus", total_amount=Decimal("80"))
        shares = list(expense.participants.order_by("id").values())
        activity = make_timeline_activity(
            trip=self.trip, section=self.trip.timeline_sections.get(), assignee_user=self.old,
        )
        before = list(self.trip.memberships.values("id", "status", "user_id", "joined_at", "left_at"))
        with self.captureOnCommitCallbacks() as callbacks:
            response = self.post()
        self.assertEqual(len(callbacks), 1)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data, {"captain_membership_id": str(self.member.pk)})
        self.assertEqual(self.post().status_code, 403)
        self.trip.refresh_from_db()
        self.assertEqual(self.trip.created_by, self.old)
        activity.refresh_from_db()
        self.assertEqual(activity.assignee_user, self.old)
        self.assertEqual(self.trip.memberships.get(role="CAPTAIN"), self.member)
        self.assertEqual(list(self.trip.memberships.values("id", "status", "user_id", "joined_at", "left_at")), before)
        self.assertEqual(list(expense.participants.order_by("id").values()), shares)
        self.assertEqual(self.client.patch(self.path, {"name": "Denied"}).status_code, 403)
        self.client.force_authenticate(self.new)
        self.assertEqual(self.client.post(f"{self.path}/leave").data["error_code"], "CAPTAIN_CANNOT_LEAVE")
        self.assertEqual(self.client.post(f"{self.path}/start").status_code, 200)
        self.assertEqual(self.post(
            captain_membership_id=str(self.member.pk), target_membership_id=str(self.captain.pk),
            trip_updated_at=self.client.get(self.path).data["trip"]["updated_at"],
        ).status_code, 200)
        self.client.force_authenticate(self.old)
        self.assertEqual(self.post().status_code, 409)

    def test_rejects_unavailable_targets_and_unauthorized_or_terminal_actions(self):
        incomplete = create_verified_user("incomplete@example.test")
        invalid = [
            self.captain, make_trip(self.other).memberships.get(),
            self.trip.memberships.create(user=incomplete, role="MEMBER"),
            *[self.trip.memberships.create(user=self.new, role="MEMBER", status=s) for s in ("REMOVED", "LEFT")],
        ]
        eligible = [m["membership_id"] for m in self.client.get(self.path).data["members"] if m["can_receive_captaincy"]]
        self.assertEqual(eligible, [str(self.member.pk)])
        for target in invalid:
            self.assertEqual(self.post(target_membership_id=str(target.pk)).status_code, 409)
        self.assertEqual(self.post(target_membership_id="bad").status_code, 400)
        self.assertEqual(self.post(captain_membership_id=str(uuid4())).status_code, 409)
        for actor, expected in [(None, 401), (incomplete, 403), (self.new, 403), (self.other, 404)]:
            self.client.force_authenticate(actor)
            self.assertEqual(self.post().status_code, expected)
        self.client.force_authenticate(self.old)
        for status in (TripStatus.COMPLETED, TripStatus.CANCELLED):
            self.trip.status = status
            self.trip.save(update_fields=["status"])
            self.assertEqual(self.post().data["error_code"], "TRIP_TERMINAL")
        self.assertEqual(self.trip.memberships.get(role="CAPTAIN"), self.captain)
        with self.assertRaises(IntegrityError), transaction.atomic():
            TripMember.objects.filter(pk=self.member.pk).update(role="CAPTAIN")

    def test_failed_promotion_rolls_back_both_roles_and_does_not_publish(self):
        with self.captureOnCommitCallbacks() as callbacks:
            with patch("trips.models.Trip.save", side_effect=IntegrityError), self.assertRaises(IntegrityError):
                transfer_captaincy(
                    self.trip.id, self.old, captain_membership_id=self.captain.pk,
                    target_membership_id=self.member.pk, trip_updated_at=self.trip.updated_at,
                )
        self.assertEqual(callbacks, [])
        self.assertEqual(self.trip.memberships.get(role="CAPTAIN"), self.captain)
        self.assertEqual(self.trip.memberships.get(role="MEMBER"), self.member)

    def test_throttle_blocks_a_second_request_before_writing(self):
        rates = {**ScopedRateThrottle.THROTTLE_RATES, "trips_transfer_captaincy": "1/hour"}
        with patch.object(ScopedRateThrottle, "THROTTLE_RATES", rates):
            self.assertEqual(self.post(target_membership_id=str(uuid4())).status_code, 409)
            self.assertEqual(self.post().status_code, 429)
        self.assertEqual(self.trip.memberships.get(role="CAPTAIN"), self.captain)

    def test_existing_link_and_pending_invitation_have_distinct_attribution(self):
        direct = create_completed_user("direct@example.test", "direct", "DIR001")
        invitation = TripInvitation.objects.create(trip=self.trip, inviter=self.old, invitee=direct)
        link = manage_invite_link(self.trip.id, self.old, action="replace")
        self.assertEqual(self.post().status_code, 200)
        self.assertEqual(manage_invite_link(self.trip.id, self.new)["version"], link["version"])
        with self.assertRaises(TripPermissionError):
            manage_invite_link(self.trip.id, self.old, action="revoke", version=link["version"])
        accept_invitation(invitation.id, direct)
        leave_trip(self.trip.pk, self.old)
        use_invite_link(self.other, credential=link["credential"], action="accept", user_id=self.other.pk)
        self.assertCountEqual(
            Notification.objects.filter(type=NotificationType.TRIP_INVITATION_ACCEPTED)
            .values_list("actor_id", "recipient_id"),
            [(direct.pk, self.old.pk), (self.other.pk, self.new.pk)],
        )

    def test_pending_proposal_review_follows_captaincy(self):
        self.trip.memberships.create(user=self.other, role=TripRole.MEMBER)
        other = submit_proposal(
            trip_id=self.trip.pk, actor=self.other, request_id=uuid4(), title="Taxi", description="",
            currency_code="VND", total_amount=Decimal("100"), participant_ids=[self.old.id, self.other.id],
        )
        self.assertEqual(self.post().status_code, 200)
        with self.assertRaises(TripPermissionError):
            decide_proposal(trip_id=self.trip.pk, proposal_id=other.pk, actor=self.old, decision="APPROVED")
        approved = decide_proposal(trip_id=self.trip.pk, proposal_id=other.pk, actor=self.new, decision="APPROVED")
        self.assertEqual(approved.decided_by, self.new)
        self.assertEqual(self.trip.expenses.count(), 1)


class AdminUserDeletionTests(TestCase):
    """The admin must not delete a user who is the only captain of a live trip."""

    def setUp(self):
        self.creator = create_completed_user("creator@example.test", "creator", "CRE001")
        self.captain = create_completed_user("captain@example.test", "captain", "CAP001")
        self.ordinary = create_completed_user("ordinary@example.test", "ordinary", "ORD001")
        self.trip = make_trip(self.creator)
        old = self.trip.memberships.get()
        new = self.trip.memberships.create(user=self.captain, role=TripRole.MEMBER)
        self.trip.memberships.create(user=self.ordinary, role=TripRole.MEMBER)
        transfer_captaincy(
            self.trip.pk, self.creator, captain_membership_id=old.pk,
            target_membership_id=new.pk, trip_updated_at=self.trip.updated_at,
        )
        self.trip.refresh_from_db()
        admin = create_completed_user("admin@example.test", "admin", "ADM001")
        admin.is_staff = admin.is_superuser = True
        admin.save()
        self.client.force_login(admin)

    def delete_url(self, user):
        return reverse("admin:accounts_user_delete", args=[user.pk])

    def assert_one_active_captain(self, expected_user):
        self.assertEqual(self.trip.memberships.get(status=MemberStatus.ACTIVE, role=TripRole.CAPTAIN).user, expected_user)

    def test_admin_delete_view_refuses_active_captain_of_a_live_trip(self):
        for status in (TripStatus.PLANNING, TripStatus.ONGOING):
            with self.subTest(status):
                Trip.objects.filter(pk=self.trip.pk).update(status=status)
                page = self.client.get(self.delete_url(self.captain))
                self.assertContains(page, "Transfer captaincy to another member")
                response = self.client.post(self.delete_url(self.captain), {"post": "yes"})
                self.assertEqual(response.status_code, 200)
                self.assertTrue(User.objects.filter(pk=self.captain.pk).exists())
                self.assert_one_active_captain(self.captain)

    def test_admin_bulk_delete_refuses_the_whole_batch_when_one_user_is_a_captain(self):
        response = self.client.post(
            reverse("admin:accounts_user_changelist"),
            {
                "action": "delete_selected",
                "_selected_action": [str(self.captain.pk), str(self.ordinary.pk)],
                "post": "yes",
            },
        )
        self.assertContains(response, "Transfer captaincy to another member")
        self.assertEqual(User.objects.filter(pk__in=[self.captain.pk, self.ordinary.pk]).count(), 2)
        self.assert_one_active_captain(self.captain)

    def test_admin_deletes_an_ordinary_member(self):
        response = self.client.post(self.delete_url(self.ordinary), {"post": "yes"})
        self.assertRedirects(response, reverse("admin:accounts_user_changelist"))
        self.assertFalse(User.objects.filter(pk=self.ordinary.pk).exists())
        self.assert_one_active_captain(self.captain)

    def test_admin_deletes_a_user_after_captaincy_was_handed_off(self):
        old = self.trip.memberships.get(user=self.captain)
        target = self.trip.memberships.get(user=self.ordinary)
        transfer_captaincy(
            self.trip.pk, self.captain, captain_membership_id=old.pk,
            target_membership_id=target.pk, trip_updated_at=self.trip.updated_at,
        )
        response = self.client.post(self.delete_url(self.captain), {"post": "yes"})
        self.assertRedirects(response, reverse("admin:accounts_user_changelist"))
        self.assert_one_active_captain(self.ordinary)

    def test_a_captain_of_a_terminal_trip_stays_deletable(self):
        # Captaincy cannot be transferred on a terminal trip, so blocking here would be a dead end.
        for status in (TripStatus.COMPLETED, TripStatus.CANCELLED):
            with self.subTest(status):
                Trip.objects.filter(pk=self.trip.pk).update(status=status)
                self.assertEqual(get_captaincies_blocking_user_deletion([self.captain.pk]), [])
        response = self.client.post(self.delete_url(self.captain), {"post": "yes"})
        self.assertRedirects(response, reverse("admin:accounts_user_changelist"))
        self.assertFalse(User.objects.filter(pk=self.captain.pk).exists())


class CaptaincyConcurrencyTests(TransactionTestCase):
    def test_waiting_writes_recheck_authority_after_the_handoff_commits(self):
        old = create_completed_user("old@example.test", "old", "OLD001")
        new = create_completed_user("new@example.test", "new", "NEW001")
        other = create_completed_user("other@example.test", "other", "OTH001")
        trip = make_trip(old)
        captain = trip.memberships.get()
        target = trip.memberships.create(user=new, role="MEMBER")
        writes = [
            (lambda: transfer_captaincy(trip.id, old, captain_membership_id=captain.id,
                                       target_membership_id=target.id, trip_updated_at=trip.updated_at), TripPermissionError),
            (lambda: remove_member(trip.id, new.id, old), TripPermissionError),
            (lambda: leave_trip(trip.id, new), CaptainCannotLeaveError),
            (lambda: cancel_trip(trip.id, old), TripPermissionError),
            (lambda: update_trip(trip, actor=old, name="Stale"), TripPermissionError),
            (lambda: send_trip_invitations(trip, old, [other.id]), TripPermissionError),
        ]
        pids = Queue()

        def run(write):
            try:
                with connection.cursor() as cursor:
                    cursor.execute("SELECT pg_backend_pid()")
                    pids.put(cursor.fetchone()[0])
                write()
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=len(writes)) as pool:
            with transaction.atomic():
                transfer_captaincy(trip.id, old, captain_membership_id=captain.id,
                                   target_membership_id=target.id, trip_updated_at=trip.updated_at)
                waiting = [(pool.submit(run, write), error) for write, error in writes]
                pending = {pids.get(timeout=5) for _ in waiting}
                deadline = monotonic() + 5
                with connection.cursor() as cursor:
                    while pending and monotonic() < deadline:
                        for pid in pending.copy():
                            cursor.execute("SELECT cardinality(pg_blocking_pids(%s))", [pid])
                            if cursor.fetchone()[0]:
                                pending.remove(pid)
                        sleep(0.01)
                self.assertFalse(pending)
            for future, error in waiting:
                with self.assertRaises(error):
                    future.result(timeout=5)
        trip.refresh_from_db()
        self.assertEqual((trip.status, trip.name), ("PLANNING", "Lake"))
        self.assertEqual(trip.memberships.get(status=MemberStatus.ACTIVE, role="CAPTAIN"), target)
        self.assertFalse(trip.invitations.exists())

    def test_a_response_waiting_on_the_inviter_departure_notifies_the_current_captain(self):
        for key, (response, (respond, notification_type)) in enumerate(RESPONSES.items(), start=200):
            with self.subTest(response=response):
                trip, invitation, inviter, successor, invitee = make_handed_off_invitation(key)
                pids = Queue()

                def run():
                    try:
                        with connection.cursor() as cursor:
                            cursor.execute("SELECT pg_backend_pid()")
                            pids.put(cursor.fetchone()[0])
                        respond(invitation.id, invitee)
                    finally:
                        connections.close_all()

                with ThreadPoolExecutor(max_workers=1) as pool:
                    with transaction.atomic():
                        leave_trip(trip.id, inviter)
                        future = pool.submit(run)
                        pid = pids.get(timeout=5)
                        blocked = False
                        deadline = monotonic() + 5
                        with connection.cursor() as cursor:
                            while not blocked and monotonic() < deadline:
                                cursor.execute("SELECT cardinality(pg_blocking_pids(%s))", [pid])
                                blocked = bool(cursor.fetchone()[0])
                                sleep(0.01)
                        self.assertTrue(blocked)
                    future.result(timeout=5)
                self.assertEqual(response_recipients(notification_type, invitee), [successor.pk])
