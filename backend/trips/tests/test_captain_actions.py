from datetime import date
from decimal import Decimal
from functools import partial
from unittest.mock import AsyncMock, call, patch

from django.db import connection, transaction
from django.test.utils import CaptureQueriesContext
from rest_framework.test import APITestCase

from accounts.models import User
from expenses.services import create_expense, finalize_settlement, reopen_settlement, set_contribution
from notifications.models import Notification, NotificationType
from notifications.services import build_ws_notification_message
from test_helpers import auth_headers as _auth, create_completed_user, create_trip_with_captain
from trips.models import (
    InvitationStatus, MemberStatus, TimelineActivityAssigneeScope,
    TimelineSection, TripInvitation, TripMember,
    TripRole, TripStatus,
)
from trips.services import cancel_trip
from trips.tests.timeline_helpers import make_timeline_activity


_make_trip = partial(create_trip_with_captain, name="T", destination="D")


def _add_member(trip, user):
    return TripMember.objects.create(trip=trip, user=user, role=TripRole.MEMBER, status=MemberStatus.ACTIVE)


def _make_invitation(trip, captain, invitee):
    return TripInvitation.objects.create(
        trip=trip, inviter=captain, invitee=invitee, status=InvitationStatus.PENDING
    )


class StartTripTests(APITestCase):

    def setUp(self):
        self.captain = create_completed_user("cap@example.com", "captain", "CAP001")
        self.member = create_completed_user("mem@example.com", "member", "MEM001")
        self.trip = _make_trip(self.captain)
        _add_member(self.trip, self.member)

    def test_start_200(self):
        res = self.client.post(f"/api/trips/{self.trip.id}/start", **_auth(self.captain))
        self.assertEqual(res.status_code, 200)
        self.trip.refresh_from_db()
        self.assertEqual(self.trip.status, TripStatus.ONGOING)

    def test_only_captain_403(self):
        res = self.client.post(f"/api/trips/{self.trip.id}/start", **_auth(self.member))
        self.assertEqual(res.status_code, 403)

    def test_start_ongoing_trip_409(self):
        self.trip.status = TripStatus.ONGOING
        self.trip.save()
        res = self.client.post(f"/api/trips/{self.trip.id}/start", **_auth(self.captain))
        self.assertEqual(res.status_code, 409)
        self.assertIn("error_code", res.data)
        self.assertEqual(res.data["error_code"], "INVALID_STATUS_TRANSITION")

    def test_start_completed_trip_409(self):
        self.trip.status = TripStatus.COMPLETED
        self.trip.save()
        res = self.client.post(f"/api/trips/{self.trip.id}/start", **_auth(self.captain))
        self.assertEqual(res.status_code, 409)


class CompleteTripTests(APITestCase):

    def setUp(self):
        self.captain = create_completed_user("cap@example.com", "captain", "CAP001")
        self.trip = _make_trip(self.captain, status=TripStatus.ONGOING)
        self.url = f"/api/trips/{self.trip.id}/complete"

    def _add_expense(self, *, funded=False):
        expense = create_expense(
            trip_id=self.trip.id, actor=self.captain, title="Hotel", total_amount=Decimal("200")
        )
        if funded:
            set_contribution(
                trip_id=self.trip.id, expense_id=expense.id, actor=self.captain,
                target_user_id=self.captain.id, amount=expense.total_amount,
            )

    def _assert_settlement_required(self):
        response = self.client.post(self.url, **_auth(self.captain))
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.data, {
            "error_code": "SETTLEMENT_REQUIRED",
            "detail": "Finalize the settlement before completing this trip.",
        })

    def test_underfunded_trip_rejected_without_changes(self):
        invitee = create_completed_user("inv@example.com", "invitee", "INV001")
        invitation = _make_invitation(self.trip, self.captain, invitee)
        self._add_expense(funded=True)
        self._add_expense()
        expenses = list(self.trip.expenses.order_by("id").values())
        ledger = list(self.trip.expense_ledger_entries.order_by("id").values())
        updated_at = self.trip.updated_at

        self._assert_settlement_required()

        self.trip.refresh_from_db()
        invitation.refresh_from_db()
        self.assertEqual(self.trip.status, TripStatus.ONGOING)
        self.assertEqual(self.trip.updated_at, updated_at)
        self.assertEqual(invitation.status, InvitationStatus.PENDING)
        self.assertEqual(list(self.trip.expenses.order_by("id").values()), expenses)
        self.assertEqual(list(self.trip.expense_ledger_entries.order_by("id").values()), ledger)
        self.assertFalse(self.trip.settlements.exists())

    def test_funded_trip_requires_active_settlement_even_without_transfers(self):
        self._add_expense(funded=True)
        self._assert_settlement_required()
        finalize_settlement(trip_id=self.trip.id, actor=self.captain)
        reopen_settlement(trip_id=self.trip.id, actor=self.captain)
        self._assert_settlement_required()

        settlement = finalize_settlement(trip_id=self.trip.id, actor=self.captain)
        self.assertFalse(settlement.transfers.exists())
        response = self.client.post(self.url, **_auth(self.captain))
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data, {"status": "COMPLETED"})

    def test_pending_transfer_can_be_confirmed_after_completion(self):
        member = create_completed_user("mem@example.com", "member", "MEM001")
        _add_member(self.trip, member)
        self._add_expense(funded=True)
        settlement = finalize_settlement(trip_id=self.trip.id, actor=self.captain)
        transfer = settlement.transfers.get()
        url = f"/api/trips/{self.trip.id}/settlement/transfers/{transfer.id}"

        response = self.client.post(self.url, **_auth(self.captain))
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.client.post(f"{url}/sent", **_auth(member)).status_code, 200)
        self.assertEqual(self.client.post(f"{url}/received", **_auth(self.captain)).status_code, 200)
        transfer.refresh_from_db()
        self.assertIsNotNone(transfer.recipient_confirmed_at)

    def test_unsettled_expenses_do_not_override_permissions_or_prevent_cancellation(self):
        other = create_completed_user("other@example.com", "other", "OTH001")
        self._add_expense()
        self.assertEqual(self.client.post(self.url, **_auth(other)).status_code, 404)
        _add_member(self.trip, other)
        self.assertEqual(self.client.post(self.url, **_auth(other)).status_code, 403)

        response = self.client.post(f"/api/trips/{self.trip.id}/cancel", **_auth(self.captain))
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["status"], "CANCELLED")
        response = self.client.post(self.url, **_auth(self.captain))
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.data["error_code"], "INVALID_STATUS_TRANSITION")

    def test_complete_200(self):
        res = self.client.post(f"/api/trips/{self.trip.id}/complete", **_auth(self.captain))
        self.assertEqual(res.status_code, 200)
        self.trip.refresh_from_db()
        self.assertEqual(self.trip.status, TripStatus.COMPLETED)

    def test_complete_planning_trip_409(self):
        self.trip.status = TripStatus.PLANNING
        self.trip.save()
        res = self.client.post(f"/api/trips/{self.trip.id}/complete", **_auth(self.captain))
        self.assertEqual(res.status_code, 409)
        self.assertEqual(res.data["error_code"], "INVALID_STATUS_TRANSITION")

    def test_only_captain_403(self):
        other = create_completed_user("other@example.com", "other", "OTH001")
        _add_member(self.trip, other)
        res = self.client.post(f"/api/trips/{self.trip.id}/complete", **_auth(other))
        self.assertEqual(res.status_code, 403)

    def test_complete_cancels_pending_invitations(self):
        # Regression: completing a trip must close out stale PENDING invitations
        # so they cannot be accepted into a terminal trip.
        invitee = create_completed_user("inv@example.com", "invitee", "INV001")
        inv = _make_invitation(self.trip, self.captain, invitee)
        res = self.client.post(f"/api/trips/{self.trip.id}/complete", **_auth(self.captain))
        self.assertEqual(res.status_code, 200)
        inv.refresh_from_db()
        self.assertEqual(inv.status, InvitationStatus.CANCELLED)


class CancelTripTests(APITestCase):

    def setUp(self):
        self.captain = create_completed_user("cap@example.com", "captain", "CAP001")
        self.invitee = create_completed_user("inv@example.com", "invitee", "INV001")

    def test_cancel_from_planning_200(self):
        trip = _make_trip(self.captain, status=TripStatus.PLANNING)
        res = self.client.post(f"/api/trips/{trip.id}/cancel", **_auth(self.captain))
        self.assertEqual(res.status_code, 200)
        trip.refresh_from_db()
        self.assertEqual(trip.status, TripStatus.CANCELLED)
        self.assertIsNotNone(trip.cancelled_at)

    def test_cancel_from_ongoing_200(self):
        trip = _make_trip(self.captain, status=TripStatus.ONGOING)
        res = self.client.post(f"/api/trips/{trip.id}/cancel", **_auth(self.captain))
        self.assertEqual(res.status_code, 200)
        trip.refresh_from_db()
        self.assertEqual(trip.status, TripStatus.CANCELLED)

    def test_cancel_completed_trip_409(self):
        trip = _make_trip(self.captain, status=TripStatus.COMPLETED)
        res = self.client.post(f"/api/trips/{trip.id}/cancel", **_auth(self.captain))
        self.assertEqual(res.status_code, 409)
        self.assertEqual(res.data["error_code"], "TRIP_TERMINAL")

    def test_cancel_cancels_pending_invitations(self):
        trip = _make_trip(self.captain)
        inv = _make_invitation(trip, self.captain, self.invitee)
        self.client.post(f"/api/trips/{trip.id}/cancel", **_auth(self.captain))
        inv.refresh_from_db()
        self.assertEqual(inv.status, InvitationStatus.CANCELLED)

    def test_cancel_batches_active_members_and_publishes_in_join_order_after_commit(self):
        trip = _make_trip(self.captain, timezone="Asia/Tokyo")
        members = [
            create_completed_user(f"mem{i}@example.com", f"member{i}", f"MEM{i:03}")
            for i in range(4)
        ]
        for member in members:
            _add_member(trip, member)
        TripMember.objects.filter(user=members[1]).update(status=MemberStatus.LEFT)
        TripMember.objects.filter(user=members[2]).update(status=MemberStatus.REMOVED)
        _make_invitation(trip, self.captain, self.invitee)

        captain = User.objects.only("id").get(pk=self.captain.pk)
        send = AsyncMock(side_effect=[RuntimeError("offline"), None])
        with (
            patch("notifications.services.get_channel_layer") as layer,
            patch("notifications.services.stage_push") as stage,
            patch("realtime.trip_tabs.get_channel_layer", return_value=AsyncMock()),
            self.assertLogs("notifications.services", level="ERROR"),
            self.captureOnCommitCallbacks(execute=True),
        ):
            layer.return_value.group_send = send
            with CaptureQueriesContext(connection) as queries:
                cancel_trip(trip.pk, captain)
            send.assert_not_awaited()

        notes = list(Notification.objects.order_by("created_at"))
        self.assertEqual([n.recipient_id for n in notes], [members[0].pk, members[3].pk])
        for note in notes:
            self.assertEqual(note.type, NotificationType.TRIP_CANCELLED)
            self.assertEqual(note.actor_id, self.captain.pk)
            self.assertEqual(note.payload, {
                "trip_id": str(trip.pk), "trip_name": trip.name, "trip_timezone": trip.timezone,
            })
        self.assertEqual(send.await_args_list, [
            call(f"notifications_{n.recipient_id}", {
                "type": "notification_push", "data": build_ws_notification_message(n),
            })
            for n in notes
        ])
        self.assertEqual(sum('INSERT INTO "notifications_notification"' in q["sql"] for q in queries), 1)
        stage.assert_not_called()

    def test_cancel_rollback_discards_notifications_and_callbacks(self):
        trip = _make_trip(self.captain)
        _add_member(trip, create_completed_user("mem@example.com", "member", "MEM001"))
        invitation = _make_invitation(trip, self.captain, self.invitee)
        with self.captureOnCommitCallbacks() as callbacks:
            with transaction.atomic():
                cancel_trip(trip.pk, self.captain)
                self.assertEqual(Notification.objects.count(), 1)
                transaction.set_rollback(True)
        self.assertEqual(callbacks, [])
        trip.refresh_from_db()
        invitation.refresh_from_db()
        self.assertEqual(trip.status, TripStatus.PLANNING)
        self.assertIsNone(trip.cancelled_at)
        self.assertEqual(invitation.status, InvitationStatus.PENDING)
        self.assertFalse(Notification.objects.exists())

    def test_only_captain_403(self):
        trip = _make_trip(self.captain)
        other = create_completed_user("other@example.com", "other", "OTH001")
        _add_member(trip, other)
        res = self.client.post(f"/api/trips/{trip.id}/cancel", **_auth(other))
        self.assertEqual(res.status_code, 403)


class RemoveMemberTests(APITestCase):

    def setUp(self):
        self.captain = create_completed_user("cap@example.com", "captain", "CAP001")
        self.member = create_completed_user("mem@example.com", "member", "MEM001")
        self.trip = _make_trip(self.captain)
        _add_member(self.trip, self.member)

    def _url(self, user_id=None):
        uid = user_id or self.member.id
        return f"/api/trips/{self.trip.id}/members/{uid}"

    def test_remove_200(self):
        res = self.client.delete(self._url(), **_auth(self.captain))
        self.assertEqual(res.status_code, 200)
        membership = TripMember.objects.get(trip=self.trip, user=self.member)
        self.assertEqual(membership.status, MemberStatus.REMOVED)
        self.assertIsNotNone(membership.left_at)

    def test_remove_clears_member_activity_assignees(self):
        section = TimelineSection.objects.create(
            trip=self.trip,
            section_date=date(2026, 6, 1),
            label="Day 1",
            position=0,
        )
        activity = make_timeline_activity(
            trip=self.trip,
            section=section,
            assignee_user=self.member,
        )

        res = self.client.delete(self._url(), **_auth(self.captain))

        self.assertEqual(res.status_code, 200)
        activity.refresh_from_db()
        self.assertEqual(activity.assignee_scope, TimelineActivityAssigneeScope.NONE)
        self.assertIsNone(activity.assignee_user_id)

    def test_only_captain_403(self):
        other = create_completed_user("other@example.com", "other", "OTH001")
        _add_member(self.trip, other)
        res = self.client.delete(self._url(self.member.id), **_auth(other))
        self.assertEqual(res.status_code, 403)

    def test_cannot_remove_self_400(self):
        res = self.client.delete(self._url(self.captain.id), **_auth(self.captain))
        self.assertEqual(res.status_code, 400)
        self.assertEqual(res.data["error_code"], "CANNOT_REMOVE_SELF")

    def test_remove_non_member_404(self):
        stranger = create_completed_user("stranger@example.com", "stranger", "STR001")
        res = self.client.delete(self._url(stranger.id), **_auth(self.captain))
        self.assertEqual(res.status_code, 404)
        self.assertEqual(res.data["error_code"], "MEMBER_NOT_FOUND")

    def test_remove_member_who_just_left_keeps_captain_access(self):
        left = self.client.post(f"/api/trips/{self.trip.id}/leave", **_auth(self.member))
        self.assertEqual(left.status_code, 200)

        res = self.client.delete(self._url(), **_auth(self.captain))

        self.assertEqual(res.status_code, 404)
        self.assertEqual(res.data["error_code"], "MEMBER_NOT_FOUND")
        membership = TripMember.objects.get(trip=self.trip, user=self.member)
        self.assertEqual(membership.status, MemberStatus.LEFT)
        self.assertFalse(
            Notification.objects.filter(
                recipient=self.member, type=NotificationType.TRIP_MEMBER_REMOVED,
            ).exists()
        )
        trip = self.client.get(f"/api/trips/{self.trip.id}", **_auth(self.captain))
        self.assertEqual(trip.status_code, 200)

    def test_remove_already_removed_member_404_member_not_found(self):
        self.assertEqual(self.client.delete(self._url(), **_auth(self.captain)).status_code, 200)
        res = self.client.delete(self._url(), **_auth(self.captain))
        self.assertEqual(res.status_code, 404)
        self.assertEqual(res.data["error_code"], "MEMBER_NOT_FOUND")

    def test_departed_target_does_not_mask_actor_access_checks(self):
        TripMember.objects.filter(trip=self.trip, user=self.member).update(status=MemberStatus.LEFT)
        outsider = create_completed_user("outsider@example.com", "outsider", "OUT001")
        res = self.client.delete(self._url(), **_auth(outsider))
        self.assertEqual(res.status_code, 404)
        self.assertEqual(res.data["error_code"], "TRIP_NOT_FOUND")

        crew = create_completed_user("crew@example.com", "crew", "CRW001")
        _add_member(self.trip, crew)
        res = self.client.delete(self._url(), **_auth(crew))
        self.assertEqual(res.status_code, 403)
        self.assertEqual(res.data["error_code"], "PERMISSION_DENIED")

        former_captain = create_completed_user("former@example.com", "former", "FOR001")
        TripMember.objects.create(
            trip=self.trip, user=former_captain, role=TripRole.CAPTAIN, status=MemberStatus.LEFT,
        )
        res = self.client.delete(self._url(), **_auth(former_captain))
        self.assertEqual(res.status_code, 404)
        self.assertEqual(res.data["error_code"], "TRIP_NOT_FOUND")

        self.trip.status = TripStatus.COMPLETED
        self.trip.save()
        res = self.client.delete(self._url(), **_auth(self.captain))
        self.assertEqual(res.status_code, 409)
        self.assertEqual(res.data["error_code"], "TRIP_TERMINAL")

    def test_remove_from_missing_trip_404_trip_not_found(self):
        res = self.client.delete(
            f"/api/trips/00000000-0000-0000-0000-000000000000/members/{self.member.id}",
            **_auth(self.captain),
        )
        self.assertEqual(res.status_code, 404)
        self.assertEqual(res.data["error_code"], "TRIP_NOT_FOUND")

    def test_remove_in_terminal_trip_409(self):
        self.trip.status = TripStatus.CANCELLED
        self.trip.save()
        res = self.client.delete(self._url(), **_auth(self.captain))
        self.assertEqual(res.status_code, 409)
        self.assertEqual(res.data["error_code"], "TRIP_TERMINAL")
