"""Pin the exact error response each expense endpoint returns for each service error."""
from __future__ import annotations

import uuid
from types import SimpleNamespace

from rest_framework.test import APITestCase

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
from service_error_contracts import MESSAGE, ServiceErrorContractMixin, hidden, not_captain, own
from trips.services import (
    InvitationNotFoundError,
    NotTripCaptainError,
    NotTripMemberError,
    StatusTransitionError,
    TripNotFoundError,
    TripPermissionError,
    TripTerminalError,
)

REQUEST_SERIALIZERS = (
    "CreateExpenseSerializer",
    "DeleteExpenseSerializer",
    "FinalizeSettlementSerializer",
    "SetContributionSerializer",
    "UpdateExpenseSerializer",
)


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


class ExpenseViewErrorContractTests(ServiceErrorContractMixin, APITestCase):
    views_module = "expenses.views"
    request_serializers = REQUEST_SERIALIZERS

    def test_service_errors_map_to_the_same_response_on_every_endpoint(self):
        self.check_cases(CASES)

    def test_errors_after_the_update_keep_the_update_mapping(self):
        # PATCH reloads the detail inside the same guarded block as the update.
        rows = (
            own(ExpenseNotFoundError(MESSAGE), 404),
            hidden(NotTripMemberError(MESSAGE)),
            own(ExpenseServiceError(MESSAGE), 400),
        )
        for error, status, body in rows:
            with self.subTest(error=type(error).__name__):
                with self.patch_view("update_expense"), \
                        self.patch_view("build_expense_detail", side_effect=error):
                    response = self.send("patch", EXPENSE)
                self.assertEqual(response.status_code, status)
                self.assertEqual(response.json(), body)

    def test_throttled_expense_write_still_returns_retry_after(self):
        with self.limit_scopes("settlement_reopen"), \
                self.patch_view("reopen_settlement", side_effect=TripNotFoundError(MESSAGE)):
            self.assert_second_post_throttled(f"{TRIP}/settlement/reopen", 404)

    def test_dashboard_invalid_cursor_keeps_its_local_body(self):
        # The dashboard GET maps its own pagination error inside the view.
        trip = SimpleNamespace(pk=uuid.uuid4())
        membership = SimpleNamespace()
        with self.patch_view("get_expense_dashboard_access", return_value=(trip, membership)), \
                self.patch_view("expense_dashboard_etag", return_value='"synthetic"'), \
                self.patch_view("list_dashboard_expenses", return_value=[]):
            response = self.client.get(f"{TRIP}/expenses", {"cursor": "not-a-cursor"})
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json(), {"detail": "Invalid cursor.", "error_code": "INVALID_CURSOR"})
