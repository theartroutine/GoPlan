"""Pin the exact error response each trip endpoint returns for each service error."""
from __future__ import annotations

import uuid
from types import SimpleNamespace

from rest_framework.test import APITestCase

from service_error_contracts import MESSAGE, ServiceErrorContractMixin, hidden, not_captain, own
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


class TripViewErrorContractTests(ServiceErrorContractMixin, APITestCase):
    views_module = "trips.views"
    request_serializers = REQUEST_SERIALIZERS

    def test_service_errors_map_to_the_same_response_on_every_endpoint(self):
        self.check_cases(CASES)

    def test_captain_calls_keep_their_own_mappings_after_the_access_check(self):
        loaded = (SimpleNamespace(status=TripStatus.PLANNING), SimpleNamespace(role=TripRole.CAPTAIN))
        self.check_cases(CAPTAIN_CASES, get_trip_detail=loaded)

    def test_throttled_action_still_returns_retry_after(self):
        with self.limit_scopes("trips_start", "trips_timeline_sections"), \
                self.patch_view("start_trip", return_value=SimpleNamespace(status=TripStatus.ONGOING)), \
                self.patch_view("create_timeline_day", side_effect=TripNotFoundError(MESSAGE)):
            for path, first_status in ((f"{TRIP}/start", 200), (f"{TRIP}/timeline/sections", 404)):
                with self.subTest(path=path):
                    self.assert_second_post_throttled(path, first_status)
