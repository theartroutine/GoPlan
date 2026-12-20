"""Pin the exact error response each trip endpoint returns for each service error.

Each case replaces one service call in ``trips.views`` with a stub that raises,
then checks the status and the whole JSON body. Errors a view does not map must
still reach Django unchanged, so the test client re-raises them.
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

from test_helpers import create_completed_user
from trips.models import TripRole, TripStatus
from trips.services import (
    AlreadyActiveTripMemberError,
    CannotRemoveSelfError,
    CaptainCannotLeaveError,
    CaptaincyChangedError,
    InvitationCancelledError,
    InvitationError,
    InvitationNotFoundError,
    InviteError,
    LinkChanged,
    LinkUnavailable,
    MemberNotFoundError,
    NotFriendError,
    NotTripCaptainError,
    NotTripMemberError,
    RequestAlreadyProcessedError,
    SettlementRequiredError,
    StatusTransitionError,
    TimelineActivityNotFoundError,
    TimelineCustomTypeDuplicateError,
    TimelineCustomTypeInUseError,
    TimelineCustomTypeNotFoundError,
    TimelineInvalidAssigneeError,
    TimelineInvalidCustomTypeError,
    TimelineSectionDateConflictError,
    TimelineSectionNotEmptyError,
    TimelineSectionNotFoundError,
    TripCurrencyLockedError,
    TripDateRangeError,
    TripNotFoundError,
    TripPermissionError,
    TripTerminalError,
)

MESSAGE = "Synthetic service message."
HIDDEN_TRIP = {"detail": "Trip not found.", "error_code": "TRIP_NOT_FOUND"}

REQUEST_SERIALIZERS = (
    "CompleteTripSerializer",
    "CreateCustomTypeSerializer",
    "CreateSpecialSectionSerializer",
    "CreateTimelineActivitySerializer",
    "CreateTripSerializer",
    "ManageInviteLinkSerializer",
    "PatchCustomTypeSerializer",
    "PatchSectionSerializer",
    "PatchTimelineActivitySerializer",
    "RetryKeySerializer",
    "SendInvitationsSerializer",
    "TransferCaptaincySerializer",
    "UpdateTimelineActivityStatusSerializer",
    "UpdateTripSerializer",
    "UseInviteLinkSerializer",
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


TRIP_ID = uuid.uuid4()
TRIP = f"/api/trips/{TRIP_ID}"
INVITATION = f"/api/trips/{TRIP_ID}/invitations/{uuid.uuid4()}/cancel"
SECTION = f"{TRIP}/timeline/sections/{uuid.uuid4()}"
ACTIVITY = f"{TRIP}/timeline/activities/{uuid.uuid4()}"
CUSTOM_TYPE = f"{TRIP}/timeline/custom-types/{uuid.uuid4()}"
INVITATION_ID = uuid.uuid4()

TRIP_ACCESS_ROWS = (
    own(TripNotFoundError(MESSAGE), 404),
    own(InvitationNotFoundError(MESSAGE), 404),
    hidden(NotTripMemberError(MESSAGE)),
)
TRIP_ACCESS_UNMAPPED = (TripPermissionError(MESSAGE), RuntimeError(MESSAGE))

TRIP_STATUS_ROWS = (
    own(TripNotFoundError(MESSAGE), 404),
    own(TripPermissionError(MESSAGE), 403),
    own(NotTripCaptainError(MESSAGE), 403),
    own(StatusTransitionError(MESSAGE), 409),
    own(SettlementRequiredError(MESSAGE), 409),
    own(TripTerminalError(MESSAGE), 409),
)
TRIP_STATUS_UNMAPPED = (InvitationError(MESSAGE), NotTripMemberError(MESSAGE))

INVITATION_ANSWER_ROWS = (
    own(TripNotFoundError(MESSAGE), 404),
    own(InvitationNotFoundError(MESSAGE), 404),
    own(TripPermissionError(MESSAGE), 403),
    own(InvitationError(MESSAGE), 409),
    own(AlreadyActiveTripMemberError(MESSAGE), 409),
    own(InvitationCancelledError(MESSAGE), 409),
)
INVITATION_ANSWER_UNMAPPED = (StatusTransitionError(MESSAGE), NotTripMemberError(MESSAGE))

TIMELINE_ROWS = (
    own(TripNotFoundError(MESSAGE), 404),
    hidden(NotTripMemberError(MESSAGE)),
    own(TripPermissionError(MESSAGE), 403),
    own(NotTripCaptainError(MESSAGE), 403),
    own(TripTerminalError(MESSAGE), 409),
    own(TimelineSectionNotFoundError(MESSAGE), 404),
    own(TimelineActivityNotFoundError(MESSAGE), 404),
    own(TimelineCustomTypeNotFoundError(MESSAGE), 404),
    own(TimelineSectionNotEmptyError(MESSAGE), 409),
    own(TimelineSectionDateConflictError(MESSAGE), 409),
    own(TimelineCustomTypeInUseError(MESSAGE), 409),
    own(TimelineCustomTypeDuplicateError(MESSAGE), 409),
    own(TimelineInvalidAssigneeError(MESSAGE), 400),
    own(TimelineInvalidCustomTypeError(MESSAGE), 400),
    own(StatusTransitionError(MESSAGE), 409),
    own(RequestAlreadyProcessedError(MESSAGE), 409),
)
TIMELINE_UNMAPPED = (CannotRemoveSelfError(MESSAGE), InvitationError(MESSAGE), RuntimeError(MESSAGE))

# (method, path, service patched in trips.views, mapped rows, unmapped errors)
CASES = (
    ("post", "/api/trips/", "create_trip", (own(RequestAlreadyProcessedError(MESSAGE), 409),),
     (TripNotFoundError(MESSAGE),)),
    ("get", TRIP, "get_trip_detail", TRIP_ACCESS_ROWS, TRIP_ACCESS_UNMAPPED),
    ("patch", TRIP, "get_trip_detail", TRIP_ACCESS_ROWS, TRIP_ACCESS_UNMAPPED),
    ("get", f"{TRIP}/invitations", "get_trip_detail", TRIP_ACCESS_ROWS, TRIP_ACCESS_UNMAPPED),
    ("post", f"{TRIP}/invitations", "get_trip_detail", TRIP_ACCESS_ROWS, TRIP_ACCESS_UNMAPPED),
    ("get", f"{TRIP}/invitations/invitable-friends", "get_trip_detail", TRIP_ACCESS_ROWS, TRIP_ACCESS_UNMAPPED),
    ("get", f"{TRIP}/timeline", "get_trip_detail", TRIP_ACCESS_ROWS, TRIP_ACCESS_UNMAPPED),
    ("post", INVITATION, "cancel_trip_invitation", (
        own(TripNotFoundError(MESSAGE), 404),
        own(InvitationNotFoundError(MESSAGE), 404),
        own(TripPermissionError(MESSAGE), 403),
        own(NotTripCaptainError(MESSAGE), 403),
        own(InvitationError(MESSAGE), 409),
        own(InvitationCancelledError(MESSAGE), 409),
        own(StatusTransitionError(MESSAGE), 409),
        own(TripTerminalError(MESSAGE), 409),
    ), (NotTripMemberError(MESSAGE), RuntimeError(MESSAGE))),
    ("post", f"/api/invitations/{INVITATION_ID}/accept", "accept_invitation",
     INVITATION_ANSWER_ROWS, INVITATION_ANSWER_UNMAPPED),
    ("post", f"/api/invitations/{INVITATION_ID}/decline", "decline_invitation",
     INVITATION_ANSWER_ROWS, INVITATION_ANSWER_UNMAPPED),
    ("post", "/api/invitations/link", "use_invite_link", (
        (LinkUnavailable(MESSAGE), 404,
         {"detail": "This invitation is unavailable.", "error_code": "INVITE_LINK_UNAVAILABLE"}),
    ), (LinkChanged(MESSAGE), TripNotFoundError(MESSAGE))),
    ("post", f"{TRIP}/start", "start_trip", TRIP_STATUS_ROWS, TRIP_STATUS_UNMAPPED),
    ("post", f"{TRIP}/complete", "complete_trip", TRIP_STATUS_ROWS, TRIP_STATUS_UNMAPPED),
    ("post", f"{TRIP}/cancel", "cancel_trip", TRIP_STATUS_ROWS, TRIP_STATUS_UNMAPPED),
    ("delete", f"{TRIP}/members/{uuid.uuid4()}", "remove_member", (
        own(TripNotFoundError(MESSAGE), 404),
        own(MemberNotFoundError(MESSAGE), 404),
        own(TripPermissionError(MESSAGE), 403),
        own(CannotRemoveSelfError(MESSAGE), 400),
        own(StatusTransitionError(MESSAGE), 409),
        own(TripTerminalError(MESSAGE), 409),
    ), (NotTripMemberError(MESSAGE), CaptainCannotLeaveError(MESSAGE))),
    ("post", f"{TRIP}/leave", "leave_trip", (
        own(TripNotFoundError(MESSAGE), 404),
        hidden(NotTripMemberError(MESSAGE)),
        own(CaptainCannotLeaveError(MESSAGE), 400),
        own(StatusTransitionError(MESSAGE), 409),
        own(TripTerminalError(MESSAGE), 409),
    ), (TripPermissionError(MESSAGE), CannotRemoveSelfError(MESSAGE))),
    ("get", f"{TRIP}/attention", "get_trip_attention", (
        hidden(TripNotFoundError(MESSAGE)),
        hidden(InvitationNotFoundError(MESSAGE)),
    ), (TripPermissionError(MESSAGE), NotTripMemberError(MESSAGE))),
    ("get", f"{TRIP}/close-out", "get_trip_close_out", (
        hidden(TripNotFoundError(MESSAGE)),
        hidden(InvitationNotFoundError(MESSAGE)),
        own(TripPermissionError(MESSAGE), 403),
        own(StatusTransitionError(MESSAGE), 409),
        own(TripTerminalError(MESSAGE), 409),
    ), (NotTripMemberError(MESSAGE), RuntimeError(MESSAGE))),
    ("post", f"{TRIP}/transfer-captaincy", "transfer_captaincy", (
        hidden(TripNotFoundError(MESSAGE)),
        own(TripPermissionError(MESSAGE), 403),
        own(NotTripCaptainError(MESSAGE), 403),
        own(TripTerminalError(MESSAGE), 409),
        own(CaptaincyChangedError(MESSAGE), 409),
    ), (StatusTransitionError(MESSAGE), NotTripMemberError(MESSAGE))),
    *(
        (method, f"{TRIP}/invite-link", "manage_invite_link", (
            hidden(TripNotFoundError(MESSAGE)),
            own(TripPermissionError(MESSAGE), 403),
            own(TripTerminalError(MESSAGE), 409),
            own(LinkChanged(MESSAGE), 409),
        ), (StatusTransitionError(MESSAGE), InvitationError(MESSAGE), NotTripMemberError(MESSAGE)))
        for method in ("get", "post")
    ),
    ("post", f"{TRIP}/timeline/sections", "create_timeline_day", TIMELINE_ROWS, TIMELINE_UNMAPPED),
    ("patch", SECTION, "patch_section", TIMELINE_ROWS, TIMELINE_UNMAPPED),
    ("delete", SECTION, "delete_section", TIMELINE_ROWS, TIMELINE_UNMAPPED),
    ("post", f"{SECTION}/activities", "create_timeline_activity", TIMELINE_ROWS, TIMELINE_UNMAPPED),
    ("patch", ACTIVITY, "patch_timeline_activity", TIMELINE_ROWS, TIMELINE_UNMAPPED),
    ("delete", ACTIVITY, "delete_timeline_activity", TIMELINE_ROWS, TIMELINE_UNMAPPED),
    ("post", f"{ACTIVITY}/status", "update_timeline_activity_status", TIMELINE_ROWS, TIMELINE_UNMAPPED),
    ("post", f"{TRIP}/timeline/custom-types", "create_custom_type", TIMELINE_ROWS, TIMELINE_UNMAPPED),
    ("patch", CUSTOM_TYPE, "patch_custom_type", TIMELINE_ROWS, TIMELINE_UNMAPPED),
    ("delete", CUSTOM_TYPE, "delete_custom_type", TIMELINE_ROWS, TIMELINE_UNMAPPED),
)

# Captain-only calls that run after the view has loaded the trip and role.
CAPTAIN_CASES = (
    ("patch", TRIP, "update_trip", (
        hidden(TripNotFoundError(MESSAGE)),
        hidden(InvitationNotFoundError(MESSAGE)),
        not_captain(TripPermissionError(MESSAGE)),
        not_captain(NotTripCaptainError(MESSAGE)),
        own(TimelineSectionDateConflictError(MESSAGE), 409),
        own(TripCurrencyLockedError(MESSAGE), 409),
        (TripDateRangeError(MESSAGE), 400, {"end_date": [MESSAGE]}),
        own(TripTerminalError(MESSAGE), 409),
    ), (NotTripMemberError(MESSAGE), StatusTransitionError(MESSAGE), RuntimeError(MESSAGE))),
    ("post", f"{TRIP}/invitations", "send_trip_invitations", (
        hidden(TripNotFoundError(MESSAGE)),
        own(RequestAlreadyProcessedError(MESSAGE), 409),
        not_captain(TripPermissionError(MESSAGE)),
        own(InviteError(MESSAGE), 400),
        own(NotFriendError(MESSAGE), 400),
    ), (NotTripMemberError(MESSAGE), StatusTransitionError(MESSAGE))),
)


class TripViewErrorContractTests(APITestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        suffix = uuid.uuid4().hex[:8]
        self.user = create_completed_user(f"errors-{suffix}@example.com", f"errors{suffix}", "ERR001")
        self.client.force_authenticate(self.user)
        stack = ExitStack()
        self.addCleanup(stack.close)
        for name in REQUEST_SERIALIZERS:
            stack.enter_context(patch(f"trips.views.{name}", ValidInput))

    def send(self, method, path):
        # Each request gets a fresh throttle budget; throttling has its own test.
        cache.clear()
        return getattr(self.client, method)(path, {}, format="json")

    def check(self, cases, **extra_patches):
        for method, path, target, rows, unmapped in cases:
            for error, status, body in rows:
                with self.subTest(method=method, path=path, error=type(error).__name__):
                    with patch(f"trips.views.{target}", side_effect=error), self.patched(extra_patches):
                        response = self.send(method, path)
                    self.assertEqual(response.status_code, status)
                    self.assertEqual(response.json(), body)
            for error in unmapped:
                with self.subTest(method=method, path=path, unmapped=type(error).__name__):
                    with patch(f"trips.views.{target}", side_effect=error), self.patched(extra_patches):
                        with self.assertRaises(type(error)), self.assertLogs("goplan.http", "ERROR"):
                            self.send(method, path)

    def patched(self, extra_patches):
        stack = ExitStack()
        for target, value in extra_patches.items():
            stack.enter_context(patch(f"trips.views.{target}", return_value=value))
        return stack

    def test_service_errors_map_to_the_same_response_on_every_endpoint(self):
        self.check(CASES)

    def test_captain_calls_keep_their_own_mappings_after_the_access_check(self):
        loaded = (SimpleNamespace(status=TripStatus.PLANNING), SimpleNamespace(role=TripRole.CAPTAIN))
        self.check(CAPTAIN_CASES, get_trip_detail=loaded)

    def test_throttled_action_still_returns_retry_after(self):
        rates = {**ScopedRateThrottle.THROTTLE_RATES, "trips_start": "1/hour", "trips_timeline_sections": "1/hour"}
        with patch.object(ScopedRateThrottle, "THROTTLE_RATES", rates), \
                patch("trips.views.start_trip", return_value=SimpleNamespace(status=TripStatus.ONGOING)), \
                patch("trips.views.create_timeline_day", side_effect=TripNotFoundError(MESSAGE)):
            for path, first_status in ((f"{TRIP}/start", 200), (f"{TRIP}/timeline/sections", 404)):
                with self.subTest(path=path):
                    self.assertEqual(self.client.post(path, {}, format="json").status_code, first_status)
                    response = self.client.post(path, {}, format="json")
                    self.assertEqual(response.status_code, 429)
                    self.assertEqual(set(response.json()), {"detail"})
                    self.assertGreater(int(response["Retry-After"]), 0)
