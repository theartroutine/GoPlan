from __future__ import annotations


class TripServiceError(Exception):
    """Base exception for trip service layer."""
    error_code: str = "TRIP_ERROR"


class TripNotFoundError(TripServiceError):
    error_code = "TRIP_NOT_FOUND"


class NotTripMemberError(TripServiceError):
    error_code = "NOT_TRIP_MEMBER"


class TripPermissionError(TripServiceError):
    error_code = "PERMISSION_DENIED"


class NotTripCaptainError(TripPermissionError):
    error_code = "NOT_CAPTAIN"


class CannotRemoveSelfError(TripServiceError):
    error_code = "CANNOT_REMOVE_SELF"


class MemberNotFoundError(TripServiceError):
    """The target has no ACTIVE membership. Raise only after the actor's access is confirmed."""
    error_code = "MEMBER_NOT_FOUND"


class CaptainCannotLeaveError(TripServiceError):
    error_code = "CAPTAIN_CANNOT_LEAVE"


class InviteError(TripServiceError):
    error_code = "INVITE_ERROR"


class NotFriendError(InviteError):
    error_code = "NOT_FRIEND"


class AlreadyMemberError(InviteError):
    error_code = "ALREADY_MEMBER"


class AlreadyInvitedError(InviteError):
    error_code = "ALREADY_INVITED"


class InvitationError(TripServiceError):
    error_code = "INVITATION_ERROR"


class AlreadyActiveTripMemberError(InvitationError):
    error_code = "ALREADY_MEMBER"


class InvitationCancelledError(InvitationError):
    error_code = "INVITATION_CANCELLED"


class InvitationNotFoundError(TripNotFoundError):
    error_code = "INVITATION_NOT_FOUND"


class StatusTransitionError(TripServiceError):
    error_code = "INVALID_STATUS_TRANSITION"


class TripTerminalError(StatusTransitionError):
    error_code = "TRIP_TERMINAL"


class SettlementRequiredError(StatusTransitionError):
    error_code = "SETTLEMENT_REQUIRED"


class TripCurrencyLockedError(TripServiceError):
    error_code = "TRIP_CURRENCY_LOCKED"


class TripDateRangeError(TripServiceError):
    error_code = "INVALID_DATE_RANGE"


# Timeline-specific errors
class TimelineSectionNotFoundError(TripServiceError):
    error_code = "SECTION_NOT_FOUND"


class TimelineActivityNotFoundError(TripServiceError):
    error_code = "ACTIVITY_NOT_FOUND"


class TimelineCustomTypeNotFoundError(TripServiceError):
    error_code = "CUSTOM_TYPE_NOT_FOUND"


class TimelineSectionNotEmptyError(TripServiceError):
    error_code = "SECTION_NOT_EMPTY"


class TimelineCustomTypeInUseError(TripServiceError):
    error_code = "CUSTOM_TYPE_IN_USE"


class TimelineCustomTypeDuplicateError(TripServiceError):
    error_code = "CUSTOM_TYPE_DUPLICATE"


class TimelineSectionDateConflictError(TripServiceError):
    error_code = "SECTION_DATE_CONFLICT"


class TimelineInvalidAssigneeError(TripServiceError):
    error_code = "INVALID_ASSIGNEE"


class TimelineInvalidCustomTypeError(TripServiceError):
    error_code = "INVALID_CUSTOM_TYPE"


class RequestAlreadyProcessedError(TripServiceError):
    """A retry key was reused for a different request by the same actor."""
    error_code = "REQUEST_ALREADY_PROCESSED"
