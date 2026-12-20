"""Pin the exact error response each expense endpoint returns for each service error.

Each case replaces one service call in ``expenses.views`` with a stub that
raises, then checks the status and the whole JSON body. Errors a view does not
map must still reach Django unchanged, so the test client re-raises them.
"""
from __future__ import annotations

import uuid
from collections import defaultdict
from contextlib import ExitStack
from types import SimpleNamespace
from unittest.mock import patch

from django.core.cache import cache
from rest_framework.test import APITestCase
from rest_framework.throttling import ScopedRateThrottle

from expenses.services import (
    CollectorNotParticipantError,
    ContributionUserNotParticipantError,
    ExpenseLockedError,
    ExpenseNotFoundError,
    ExpenseServiceError,
    NotTransferPayerError,
    NotTransferRecipientError,
    ParticipantConflictError,
    SettlementAlreadyFinalizedError,
    SettlementEmptyError,
    SettlementNotFinalizedError,
    SettlementTransferActivityError,
    SettlementUnderfundedError,
    TransferNotFoundError,
    TransferNotSentError,
)
from test_helpers import create_completed_user
from trips.services import (
    InvitationNotFoundError,
    NotTripCaptainError,
    NotTripMemberError,
    StatusTransitionError,
    TripNotFoundError,
    TripPermissionError,
    TripTerminalError,
)

MESSAGE = "Synthetic service message."
HIDDEN_TRIP = {"detail": "Trip not found.", "error_code": "TRIP_NOT_FOUND"}

REQUEST_SERIALIZERS = (
    "CreateExpenseSerializer",
    "DeleteExpenseSerializer",
    "FinalizeSettlementSerializer",
    "SetContributionSerializer",
    "UpdateExpenseSerializer",
)


class ValidInput:
    """Stands in for a request serializer so every case reaches its service call."""

    def __init__(self, *args, **kwargs):
        self.validated_data = defaultdict(lambda: None)
        self.errors = {}

    def is_valid(self, raise_exception=False):
        return True


def own(error, status):
    return error, status, {"detail": str(error), "error_code": error.error_code}


def hidden(error):
    return error, 404, HIDDEN_TRIP


def not_captain(error):
    return error, 403, {"detail": str(error), "error_code": "NOT_CAPTAIN"}


TRIP = f"/api/trips/{uuid.uuid4()}"
EXPENSE = f"{TRIP}/expenses/{uuid.uuid4()}"
TRANSFER = f"{TRIP}/settlement/transfers/{uuid.uuid4()}"

# (method, path, service patched in expenses.views, mapped rows, unmapped errors)
CASES = (
    ("get", f"{TRIP}/expenses", "get_expense_dashboard_access", (
        own(TripNotFoundError(MESSAGE), 404),
        own(InvitationNotFoundError(MESSAGE), 404),
        hidden(NotTripMemberError(MESSAGE)),
    ), (TripPermissionError(MESSAGE), TripTerminalError(MESSAGE), ExpenseServiceError(MESSAGE))),
    ("post", f"{TRIP}/expenses", "create_expense", (
        own(TripNotFoundError(MESSAGE), 404),
        hidden(NotTripMemberError(MESSAGE)),
        not_captain(TripPermissionError(MESSAGE)),
        not_captain(NotTripCaptainError(MESSAGE)),
        own(TripTerminalError(MESSAGE), 409),
        own(SettlementAlreadyFinalizedError(MESSAGE), 409),
        own(ParticipantConflictError(MESSAGE), 409),
        own(ExpenseServiceError(MESSAGE), 400),
        own(CollectorNotParticipantError(MESSAGE), 400),
        own(ExpenseLockedError(MESSAGE), 400),
        own(ExpenseNotFoundError(MESSAGE), 400),
        own(ContributionUserNotParticipantError(MESSAGE), 400),
    ), (StatusTransitionError(MESSAGE), RuntimeError(MESSAGE))),
    ("get", f"{TRIP}/expenses/report", "build_expense_report", (
        hidden(TripNotFoundError(MESSAGE)),
    ), (NotTripMemberError(MESSAGE), ExpenseServiceError(MESSAGE))),
    ("get", EXPENSE, "build_expense_detail", (
        own(TripNotFoundError(MESSAGE), 404),
        own(ExpenseNotFoundError(MESSAGE), 404),
        hidden(NotTripMemberError(MESSAGE)),
    ), (TripPermissionError(MESSAGE), ExpenseServiceError(MESSAGE), ExpenseLockedError(MESSAGE))),
    ("patch", EXPENSE, "update_expense", (
        own(TripNotFoundError(MESSAGE), 404),
        own(ExpenseNotFoundError(MESSAGE), 404),
        hidden(NotTripMemberError(MESSAGE)),
        not_captain(TripPermissionError(MESSAGE)),
        own(ExpenseLockedError(MESSAGE), 409),
        own(TripTerminalError(MESSAGE), 409),
        own(CollectorNotParticipantError(MESSAGE), 409),
        own(ParticipantConflictError(MESSAGE), 409),
        own(ExpenseServiceError(MESSAGE), 400),
        own(SettlementAlreadyFinalizedError(MESSAGE), 400),
        own(ContributionUserNotParticipantError(MESSAGE), 400),
    ), (StatusTransitionError(MESSAGE), RuntimeError(MESSAGE))),
    ("delete", EXPENSE, "delete_expense", (
        own(TripNotFoundError(MESSAGE), 404),
        own(ExpenseNotFoundError(MESSAGE), 404),
        hidden(NotTripMemberError(MESSAGE)),
        not_captain(TripPermissionError(MESSAGE)),
        own(ExpenseLockedError(MESSAGE), 409),
        own(TripTerminalError(MESSAGE), 409),
        own(ParticipantConflictError(MESSAGE), 409),
        own(ExpenseServiceError(MESSAGE), 400),
        own(CollectorNotParticipantError(MESSAGE), 400),
        own(SettlementAlreadyFinalizedError(MESSAGE), 400),
    ), (StatusTransitionError(MESSAGE), RuntimeError(MESSAGE))),
    ("patch", f"{EXPENSE}/contributions/{uuid.uuid4()}", "set_contribution", (
        own(ExpenseNotFoundError(MESSAGE), 404),
        own(TripNotFoundError(MESSAGE), 404),
        hidden(NotTripMemberError(MESSAGE)),
        not_captain(TripPermissionError(MESSAGE)),
        own(ExpenseLockedError(MESSAGE), 409),
        own(TripTerminalError(MESSAGE), 409),
        own(ParticipantConflictError(MESSAGE), 409),
        own(ContributionUserNotParticipantError(MESSAGE), 409),
        own(ExpenseServiceError(MESSAGE), 400),
        own(CollectorNotParticipantError(MESSAGE), 400),
        own(SettlementAlreadyFinalizedError(MESSAGE), 400),
    ), (StatusTransitionError(MESSAGE), RuntimeError(MESSAGE))),
    ("post", f"{TRIP}/settlement/finalize", "finalize_settlement", (
        own(TripNotFoundError(MESSAGE), 404),
        hidden(NotTripMemberError(MESSAGE)),
        not_captain(TripPermissionError(MESSAGE)),
        own(TripTerminalError(MESSAGE), 409),
        own(SettlementAlreadyFinalizedError(MESSAGE), 409),
        own(SettlementUnderfundedError(MESSAGE), 409),
        own(SettlementEmptyError(MESSAGE), 409),
        own(SettlementNotFinalizedError(MESSAGE), 409),
        own(ExpenseServiceError(MESSAGE), 409),
    ), (StatusTransitionError(MESSAGE), RuntimeError(MESSAGE))),
    ("post", f"{TRIP}/settlement/reopen", "reopen_settlement", (
        own(TripNotFoundError(MESSAGE), 404),
        hidden(NotTripMemberError(MESSAGE)),
        not_captain(TripPermissionError(MESSAGE)),
        own(TripTerminalError(MESSAGE), 409),
        own(SettlementNotFinalizedError(MESSAGE), 409),
        own(SettlementTransferActivityError(MESSAGE), 409),
    ), (ExpenseServiceError(MESSAGE), SettlementAlreadyFinalizedError(MESSAGE), StatusTransitionError(MESSAGE))),
    ("post", f"{TRANSFER}/sent", "mark_transfer_sent", (
        own(TripNotFoundError(MESSAGE), 404),
        own(TransferNotFoundError(MESSAGE), 404),
        hidden(NotTripMemberError(MESSAGE)),
        own(NotTransferPayerError(MESSAGE), 403),
        own(NotTransferRecipientError(MESSAGE), 409),
        own(TransferNotSentError(MESSAGE), 409),
        own(ExpenseServiceError(MESSAGE), 409),
    ), (TripPermissionError(MESSAGE), TripTerminalError(MESSAGE))),
    ("post", f"{TRANSFER}/received", "confirm_transfer_received", (
        own(TripNotFoundError(MESSAGE), 404),
        own(TransferNotFoundError(MESSAGE), 404),
        hidden(NotTripMemberError(MESSAGE)),
        own(NotTransferRecipientError(MESSAGE), 403),
        own(NotTransferPayerError(MESSAGE), 409),
        own(TransferNotSentError(MESSAGE), 409),
        own(ExpenseServiceError(MESSAGE), 409),
    ), (TripPermissionError(MESSAGE), TripTerminalError(MESSAGE))),
)


class ExpenseViewErrorContractTests(APITestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        suffix = uuid.uuid4().hex[:8]
        self.user = create_completed_user(f"expense-errors-{suffix}@example.com", f"experr{suffix}", "ERR002")
        self.client.force_authenticate(self.user)
        stack = ExitStack()
        self.addCleanup(stack.close)
        for name in REQUEST_SERIALIZERS:
            stack.enter_context(patch(f"expenses.views.{name}", ValidInput))

    def send(self, method, path):
        # Each request gets a fresh throttle budget; throttling has its own test.
        cache.clear()
        return getattr(self.client, method)(path, {}, format="json")

    def test_service_errors_map_to_the_same_response_on_every_endpoint(self):
        for method, path, target, rows, unmapped in CASES:
            for error, status, body in rows:
                with self.subTest(method=method, path=path, error=type(error).__name__):
                    with patch(f"expenses.views.{target}", side_effect=error):
                        response = self.send(method, path)
                    self.assertEqual(response.status_code, status)
                    self.assertEqual(response.json(), body)
            for error in unmapped:
                with self.subTest(method=method, path=path, unmapped=type(error).__name__):
                    with patch(f"expenses.views.{target}", side_effect=error):
                        with self.assertRaises(type(error)), self.assertLogs("goplan.http", "ERROR"):
                            self.send(method, path)

    def test_errors_after_the_update_keep_the_update_mapping(self):
        # PATCH reloads the detail inside the same guarded block as the update.
        rows = (
            own(ExpenseNotFoundError(MESSAGE), 404),
            hidden(NotTripMemberError(MESSAGE)),
            own(ExpenseServiceError(MESSAGE), 400),
        )
        for error, status, body in rows:
            with self.subTest(error=type(error).__name__):
                with patch("expenses.views.update_expense"), \
                        patch("expenses.views.build_expense_detail", side_effect=error):
                    response = self.send("patch", EXPENSE)
                self.assertEqual(response.status_code, status)
                self.assertEqual(response.json(), body)

    def test_throttled_expense_write_still_returns_retry_after(self):
        rates = {**ScopedRateThrottle.THROTTLE_RATES, "settlement_reopen": "1/hour"}
        with patch.object(ScopedRateThrottle, "THROTTLE_RATES", rates), \
                patch("expenses.views.reopen_settlement", side_effect=TripNotFoundError(MESSAGE)):
            path = f"{TRIP}/settlement/reopen"
            self.assertEqual(self.client.post(path, {}, format="json").status_code, 404)
            response = self.client.post(path, {}, format="json")
        self.assertEqual(response.status_code, 429)
        self.assertEqual(set(response.json()), {"detail"})
        self.assertGreater(int(response["Retry-After"]), 0)

    def test_dashboard_reads_keep_cache_headers_and_invalid_cursor_body(self):
        # The dashboard GET maps its own pagination error inside the view.
        trip = SimpleNamespace(pk=uuid.uuid4())
        membership = SimpleNamespace()
        with patch("expenses.views.get_expense_dashboard_access", return_value=(trip, membership)), \
                patch("expenses.views.expense_dashboard_etag", return_value='"synthetic"'), \
                patch("expenses.views.list_dashboard_expenses", return_value=[]):
            response = self.client.get(f"{TRIP}/expenses", {"cursor": "not-a-cursor"})
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json(), {"detail": "Invalid cursor.", "error_code": "INVALID_CURSOR"})
