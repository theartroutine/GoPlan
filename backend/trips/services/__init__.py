"""Public trip services for HTTP views, commands and other Django apps.

Service modules import their dependencies directly from sibling modules.
Keep this package entry point free of business logic.
"""

from .activities import (
    create_timeline_activity,
    delete_timeline_activity,
    patch_timeline_activity,
)
from .activity_input import normalize_timeline_activity_input, timeline_json_value
from .activity_planning import (
    TimelineActivityCreatePlan,
    TimelineActivityCreateReferences,
    TimelineActivityPatchPlan,
    plan_timeline_activity_create,
    plan_timeline_activity_patch,
    resolve_timeline_activity_create_references,
)
from .activity_status import (
    can_update_timeline_activity_status,
    update_timeline_activity_status,
)
from .attention import get_trip_attention
from .captaincy import (
    CaptaincyChangedError,
    get_captaincies_blocking_user_deletion,
    transfer_captaincy,
)
from .close_out import get_trip_close_out
from .custom_types import create_custom_type, delete_custom_type, patch_custom_type
from .dashboard import get_dashboard_action
from .errors import (
    AlreadyActiveTripMemberError,
    AlreadyInvitedError,
    AlreadyMemberError,
    CannotRemoveSelfError,
    CaptainCannotLeaveError,
    InvitationCancelledError,
    InvitationError,
    InvitationNotFoundError,
    InviteError,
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
    TripServiceError,
    TripTerminalError,
)
from .invitations import (
    accept_invitation,
    cancel_trip_invitation,
    decline_invitation,
    get_invitable_friends,
    get_pending_invitations,
    send_trip_invitations,
)
from .invite_links import LinkChanged, LinkUnavailable, manage_invite_link, use_invite_link
from .lifecycle import (
    cancel_trip,
    complete_trip,
    create_trip,
    start_trip,
    update_trip,
)
from .membership import leave_trip, remove_member
from .queries import get_trip_detail, get_trip_timeline, get_user_trips
from .reminder_dispatch import (
    DEFAULT_REMINDER_BATCH_SIZE,
    DEFAULT_REMINDER_MAX_BATCHES,
    dispatch_due_timeline_reminders,
)
from .reminder_schedule import (
    regenerate_unsent_activity_reminders,
    regenerate_unsent_section_reminders,
    regenerate_unsent_trip_reminders,
    replace_unsent_activity_reminders,
)
from .sections import (
    create_timeline_day,
    delete_section,
    patch_section,
    seed_starter_timeline_days,
)

__all__ = [
    "AlreadyActiveTripMemberError",
    "AlreadyInvitedError",
    "AlreadyMemberError",
    "CannotRemoveSelfError",
    "MemberNotFoundError",
    "CaptainCannotLeaveError",
    "CaptaincyChangedError",
    "DEFAULT_REMINDER_BATCH_SIZE",
    "DEFAULT_REMINDER_MAX_BATCHES",
    "InvitationCancelledError",
    "InvitationError",
    "InvitationNotFoundError",
    "InviteError",
    "LinkChanged",
    "LinkUnavailable",
    "NotFriendError",
    "NotTripCaptainError",
    "NotTripMemberError",
    "RequestAlreadyProcessedError",
    "SettlementRequiredError",
    "StatusTransitionError",
    "TimelineActivityCreatePlan",
    "TimelineActivityCreateReferences",
    "TimelineActivityNotFoundError",
    "TimelineActivityPatchPlan",
    "TimelineCustomTypeDuplicateError",
    "TimelineCustomTypeInUseError",
    "TimelineCustomTypeNotFoundError",
    "TimelineInvalidAssigneeError",
    "TimelineInvalidCustomTypeError",
    "TimelineSectionDateConflictError",
    "TimelineSectionNotEmptyError",
    "TimelineSectionNotFoundError",
    "TripCurrencyLockedError",
    "TripDateRangeError",
    "TripNotFoundError",
    "TripPermissionError",
    "TripServiceError",
    "TripTerminalError",
    "accept_invitation",
    "cancel_trip_invitation",
    "can_update_timeline_activity_status",
    "cancel_trip",
    "complete_trip",
    "create_custom_type",
    "create_timeline_activity",
    "create_timeline_day",
    "create_trip",
    "decline_invitation",
    "delete_custom_type",
    "delete_section",
    "delete_timeline_activity",
    "dispatch_due_timeline_reminders",
    "get_captaincies_blocking_user_deletion",
    "get_dashboard_action",
    "get_invitable_friends",
    "get_pending_invitations",
    "get_trip_attention",
    "get_trip_close_out",
    "get_trip_detail",
    "get_trip_timeline",
    "get_user_trips",
    "leave_trip",
    "manage_invite_link",
    "normalize_timeline_activity_input",
    "patch_custom_type",
    "patch_section",
    "patch_timeline_activity",
    "plan_timeline_activity_create",
    "plan_timeline_activity_patch",
    "regenerate_unsent_activity_reminders",
    "regenerate_unsent_section_reminders",
    "regenerate_unsent_trip_reminders",
    "remove_member",
    "replace_unsent_activity_reminders",
    "resolve_timeline_activity_create_references",
    "seed_starter_timeline_days",
    "send_trip_invitations",
    "start_trip",
    "timeline_json_value",
    "update_timeline_activity_status",
    "transfer_captaincy",
    "update_trip",
    "use_invite_link",
]
