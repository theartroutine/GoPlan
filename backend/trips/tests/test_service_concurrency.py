from __future__ import annotations

import threading
import time
from decimal import Decimal
from functools import partial
from queue import Queue
from unittest.mock import AsyncMock, patch

from django.db import IntegrityError, close_old_connections, connection, connections, transaction
from django.test import TransactionTestCase

from expenses.services import create_expense, finalize_settlement, reopen_settlement, set_contribution
from friends.models import Friendship
from notifications.models import Notification, NotificationType
from notifications.services import create_notification
from test_helpers import create_completed_user, create_trip_with_captain
from trips.models import InvitationStatus, MemberStatus, Trip, TripInvitation, TripMember, TripRole, TripStatus
from trips.services import (
    InviteError,
    InvitationError,
    StatusTransitionError,
    TripTerminalError,
    accept_invitation,
    cancel_trip,
    complete_trip,
    send_trip_invitations,
    update_trip,
)


def _make_friendship(user_a, user_b):
    low, high = (user_a, user_b) if str(user_a.pk) < str(user_b.pk) else (user_b, user_a)
    return Friendship.objects.create(user_low=low, user_high=high)


_make_trip = partial(create_trip_with_captain, name="T", destination="D")


def _make_invitation(trip, captain, invitee):
    return TripInvitation.objects.create(
        trip=trip,
        inviter=captain,
        invitee=invitee,
        status=InvitationStatus.PENDING,
    )


class TripServiceConcurrencyTests(TransactionTestCase):

    def _run_in_thread(self, target):
        outcome = {}

        def runner():
            close_old_connections()
            try:
                outcome["value"] = target()
            except Exception as exc:  # pragma: no cover - asserted by caller
                outcome["error"] = exc
            finally:
                close_old_connections()
                connections.close_all()

        thread = threading.Thread(target=runner)
        thread.start()
        return thread, outcome

    def _start_blocked_worker(self, target):
        """Keep the transaction open until PostgreSQL confirms the worker is waiting for it."""
        worker_pid = Queue()

        def run():
            with connection.cursor() as cursor:
                cursor.execute("SELECT pg_backend_pid()")
                worker_pid.put(cursor.fetchone()[0])
            return target()

        thread, outcome = self._run_in_thread(run)
        pid = worker_pid.get(timeout=5)
        deadline = time.monotonic() + 5
        with connection.cursor() as cursor:
            while time.monotonic() < deadline:
                cursor.execute("SELECT pg_backend_pid() = ANY(pg_blocking_pids(%s))", [pid])
                if cursor.fetchone()[0]:
                    return thread, outcome
                time.sleep(0.01)
        self.fail("Worker did not wait for the current transaction.")

    def _assert_completion_waits_for_expense_change(self, trip, captain, change):
        with transaction.atomic():
            change()
            thread, outcome = self._start_blocked_worker(lambda: complete_trip(trip.id, captain))

        thread.join(timeout=5)
        self.assertFalse(thread.is_alive())
        self.assertIsInstance(outcome.get("error"), StatusTransitionError)
        self.assertEqual(outcome["error"].error_code, "SETTLEMENT_REQUIRED")
        trip.refresh_from_db()
        self.assertEqual(trip.status, TripStatus.ONGOING)

    def test_completion_sees_concurrent_first_expense(self):
        captain = create_completed_user("cap@example.com", "captain", "CAP001")
        trip = _make_trip(captain, status=TripStatus.ONGOING)
        self._assert_completion_waits_for_expense_change(
            trip, captain,
            lambda: create_expense(trip_id=trip.id, actor=captain, title="Hotel", total_amount=Decimal("200")),
        )

    def test_completion_sees_concurrent_reopen(self):
        captain = create_completed_user("cap@example.com", "captain", "CAP001")
        trip = _make_trip(captain, status=TripStatus.ONGOING)
        expense = create_expense(trip_id=trip.id, actor=captain, title="Hotel", total_amount=Decimal("200"))
        set_contribution(
            trip_id=trip.id, expense_id=expense.id, actor=captain,
            target_user_id=captain.id, amount=expense.total_amount,
        )
        finalize_settlement(trip_id=trip.id, actor=captain)
        self._assert_completion_waits_for_expense_change(
            trip, captain, lambda: reopen_settlement(trip_id=trip.id, actor=captain),
        )

    def test_invitation_and_notification_roll_back_together_before_retry(self):
        captain = create_completed_user("cap@example.com", "captain", "CAP001")
        invitee = create_completed_user("inv@example.com", "invitee", "INV001")
        trip = _make_trip(captain)
        _make_friendship(captain, invitee)

        def interrupt_after_notification(**kwargs):
            create_notification(**kwargs)
            raise RuntimeError("interrupted")

        with patch("notifications.services.get_channel_layer") as channel:
            push = channel.return_value.group_send = AsyncMock()
            with patch("trips.services.invitations.create_notification", side_effect=interrupt_after_notification):
                with self.assertRaisesRegex(RuntimeError, "interrupted"):
                    send_trip_invitations(trip, captain, [invitee.pk])
            self.assertFalse(TripInvitation.objects.filter(trip=trip).exists())
            self.assertFalse(Notification.objects.filter(recipient=invitee).exists())
            push.assert_not_awaited()

            with transaction.atomic():
                invitation, = send_trip_invitations(trip, captain, [invitee.pk])
                notification = Notification.objects.get(recipient=invitee)
                self.assertEqual(notification.payload["invitation_id"], str(invitation.pk))
                push.assert_not_awaited()
            push.assert_awaited_once()

    def test_send_trip_invitations_waits_for_terminal_trip_transition(self):
        captain = create_completed_user("cap@example.com", "captain", "CAP001")
        invitee = create_completed_user("inv@example.com", "invitee", "INV001")
        trip = _make_trip(captain)
        _make_friendship(captain, invitee)

        transition_started = threading.Event()
        allow_commit = threading.Event()

        def close_trip_worker():
            with transaction.atomic():
                locked_trip = Trip.objects.select_for_update().get(pk=trip.pk)
                locked_trip.status = TripStatus.CANCELLED
                locked_trip.save(update_fields=["status"])
                transition_started.set()
                if not allow_commit.wait(timeout=5):
                    raise AssertionError("Timed out waiting to commit terminal trip transition.")

        close_thread, close_outcome = self._run_in_thread(close_trip_worker)
        self.assertTrue(transition_started.wait(timeout=5))

        with patch("trips.services.invitations.create_notification") as notify:
            invite_thread, invite_outcome = self._run_in_thread(
                lambda: send_trip_invitations(trip=trip, captain=captain, invitee_ids=[invitee.pk])
            )

            time.sleep(0.2)
            self.assertTrue(invite_thread.is_alive())

            allow_commit.set()
            invite_thread.join(timeout=5)
            notify.assert_not_called()

        close_thread.join(timeout=5)

        self.assertFalse(close_thread.is_alive())
        self.assertIsNone(close_outcome.get("error"))
        self.assertFalse(invite_thread.is_alive())
        self.assertIsInstance(invite_outcome.get("error"), InviteError)
        self.assertIn("completed or cancelled", str(invite_outcome["error"]))
        self.assertFalse(TripInvitation.objects.filter(trip=trip).exists())

    def _assert_accept_loses_to_terminal_transition(
        self,
        *,
        transition,
        terminal_status,
    ):
        captain = create_completed_user("cap2@example.com", "captain2", "CAP002")
        invitee = create_completed_user("inv2@example.com", "invitee2", "INV002")
        trip = _make_trip(captain, status=TripStatus.ONGOING)
        invitation = _make_invitation(trip, captain, invitee)

        transition_started = threading.Event()
        allow_commit = threading.Event()
        original_save = Trip.save

        def blocking_terminal_save(instance, *args, **kwargs):
            result = original_save(instance, *args, **kwargs)
            if instance.pk == trip.pk and instance.status == terminal_status:
                transition_started.set()
                if not allow_commit.wait(timeout=5):
                    raise AssertionError("Timed out waiting to commit terminal trip transition.")
            return result

        with patch.object(Trip, "save", new=blocking_terminal_save), patch(
            "trips.services.invitations.create_notification"
        ) as notify:
            close_thread, close_outcome = self._run_in_thread(
                lambda: transition(trip.id, captain)
            )
            self.assertTrue(transition_started.wait(timeout=5))

            accept_thread, accept_outcome = self._run_in_thread(
                lambda: accept_invitation(invitation_id=invitation.pk, actor=invitee)
            )

            time.sleep(0.2)
            self.assertTrue(accept_thread.is_alive())

            allow_commit.set()
            accept_thread.join(timeout=5)
            close_thread.join(timeout=5)
            notify.assert_not_called()
            self.assertFalse(Notification.objects.exists())

        self.assertFalse(close_thread.is_alive())
        self.assertIsNone(close_outcome.get("error"))
        self.assertFalse(accept_thread.is_alive())
        self.assertIsInstance(accept_outcome.get("error"), InvitationError)
        self.assertIn("no longer pending", str(accept_outcome["error"]))
        self.assertFalse(TripMember.objects.filter(trip=trip, user=invitee, status=MemberStatus.ACTIVE).exists())
        invitation.refresh_from_db()
        self.assertEqual(invitation.status, InvitationStatus.CANCELLED)

    def test_accept_invitation_does_not_deadlock_with_complete_trip(self):
        self._assert_accept_loses_to_terminal_transition(
            transition=lambda trip_id, actor: complete_trip(trip_id, actor),
            terminal_status=TripStatus.COMPLETED,
        )

    def test_accept_invitation_does_not_deadlock_with_cancel_trip(self):
        self._assert_accept_loses_to_terminal_transition(
            transition=lambda trip_id, actor: cancel_trip(trip_id, actor),
            terminal_status=TripStatus.CANCELLED,
        )

    def test_concurrent_and_repeated_cancellation_publish_once_after_commit(self):
        captain = create_completed_user("cap@example.com", "captain", "CAP001")
        trip = _make_trip(captain)
        members = [
            create_completed_user(f"m{i}@example.com", f"member{i}", f"MEM{i:03}")
            for i in range(2)
        ]
        for member in members:
            trip.memberships.create(user=member, role=TripRole.MEMBER)

        with patch("notifications.services.get_channel_layer") as layer:
            send = layer.return_value.group_send = AsyncMock()
            with transaction.atomic():
                cancel_trip(trip.pk, captain)
                thread, outcome = self._start_blocked_worker(lambda: cancel_trip(trip.pk, captain))
                send.assert_not_awaited()
            thread.join(timeout=5)
            self.assertFalse(thread.is_alive())
            self.assertIsInstance(outcome.get("error"), TripTerminalError)
            with self.assertRaises(TripTerminalError):
                cancel_trip(trip.pk, captain)

        notes = list(Notification.objects.order_by("created_at"))
        self.assertEqual([note.recipient_id for note in notes], [member.pk for member in members])
        self.assertEqual(
            [(group, event["data"]["notification"]["id"]) for (group, event), _ in send.await_args_list],
            [(f"notifications_{note.recipient_id}", str(note.pk)) for note in notes],
        )

    def test_waiting_cancellation_includes_member_who_just_accepted(self):
        captain = create_completed_user("cap@example.com", "captain", "CAP001")
        invitee = create_completed_user("inv@example.com", "invitee", "INV001")
        trip = _make_trip(captain)
        invitation = _make_invitation(trip, captain, invitee)

        with transaction.atomic():
            accept_invitation(invitation.pk, invitee)
            thread, outcome = self._start_blocked_worker(lambda: cancel_trip(trip.pk, captain))
        thread.join(timeout=5)
        self.assertFalse(thread.is_alive())
        self.assertIsNone(outcome.get("error"))
        invitation.refresh_from_db()
        self.assertEqual(invitation.status, InvitationStatus.ACCEPTED)
        note = Notification.objects.get(type=NotificationType.TRIP_CANCELLED)
        self.assertEqual(note.recipient_id, invitee.pk)

    def test_update_trip_waits_for_terminal_trip_transition(self):
        captain = create_completed_user("cap-edit@example.com", "captain_edit", "CAP004")
        trip = _make_trip(captain, status=TripStatus.ONGOING)

        transition_started = threading.Event()
        allow_commit = threading.Event()

        def close_trip_worker():
            with transaction.atomic():
                locked_trip = Trip.objects.select_for_update().get(pk=trip.pk)
                locked_trip.status = TripStatus.COMPLETED
                locked_trip.save(update_fields=["status"])
                transition_started.set()
                if not allow_commit.wait(timeout=5):
                    raise AssertionError("Timed out waiting to commit terminal trip transition.")

        close_thread, close_outcome = self._run_in_thread(close_trip_worker)
        self.assertTrue(transition_started.wait(timeout=5))

        update_thread, update_outcome = self._run_in_thread(
            lambda: update_trip(trip, actor=captain, name="Edited after completion")
        )

        time.sleep(0.2)
        self.assertTrue(update_thread.is_alive())

        allow_commit.set()
        update_thread.join(timeout=5)
        close_thread.join(timeout=5)

        self.assertFalse(close_thread.is_alive())
        self.assertIsNone(close_outcome.get("error"))
        self.assertFalse(update_thread.is_alive())
        self.assertIsInstance(update_outcome.get("error"), TripTerminalError)

        trip.refresh_from_db()
        self.assertEqual(trip.status, TripStatus.COMPLETED)
        self.assertEqual(trip.name, "T")

    def test_send_trip_invitations_converts_integrity_error_to_business_error(self):
        captain = create_completed_user("cap3@example.com", "captain3", "CAP003")
        invitee = create_completed_user("inv3@example.com", "invitee3", "INV003")
        trip = _make_trip(captain)
        _make_friendship(captain, invitee)

        with patch("trips.services.invitations.create_notification") as notify, patch(
            "trips.services.invitations.TripInvitation.objects.create",
            side_effect=IntegrityError("duplicate key value violates unique constraint"),
        ):
            with self.assertRaises(InviteError) as exc_info:
                send_trip_invitations(trip=trip, captain=captain, invitee_ids=[invitee.pk])

        notify.assert_not_called()
        self.assertEqual(str(exc_info.exception), "Cannot invite this user.")
        self.assertEqual(exc_info.exception.error_code, "ALREADY_INVITED")
