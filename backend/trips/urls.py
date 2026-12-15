from __future__ import annotations

from django.urls import path

from trips.views import (
    CancelTripAPIView,
    CancelTripInvitationAPIView,
    CompleteTripAPIView,
    DashboardActionAPIView,
    InvitableFriendsAPIView,
    LeaveTripAPIView,
    RemoveMemberAPIView,
    StartTripAPIView,
    TimelineActivityDetailAPIView,
    TimelineActivityListCreateAPIView,
    TimelineActivityStatusAPIView,
    TimelineCustomTypeDetailAPIView,
    TimelineCustomTypeListCreateAPIView,
    TimelineSectionDetailAPIView,
    TimelineSectionListCreateAPIView,
    TransferCaptaincyAPIView,
    TripAttentionAPIView,
    TripCloseOutAPIView,
    TripDetailUpdateAPIView,
    TripInvitationsAPIView,
    TripInviteLinkAPIView,
    TripListCreateAPIView,
    TripTimelineAPIView,
)

app_name = "trips"

urlpatterns = [
    path("<uuid:trip_id>/invite-link", TripInviteLinkAPIView.as_view(), name="invite-link"),
    path("", TripListCreateAPIView.as_view(), name="list-create"),
    path("next-action", DashboardActionAPIView.as_view(), name="next-action"),
    path("<uuid:trip_id>", TripDetailUpdateAPIView.as_view(), name="detail-update"),
    path("<uuid:trip_id>/invitations", TripInvitationsAPIView.as_view(), name="invitations"),
    path("<uuid:trip_id>/invitations/invitable-friends", InvitableFriendsAPIView.as_view(), name="invitable-friends"),
    path(
        "<uuid:trip_id>/invitations/<uuid:invitation_id>/cancel",
        CancelTripInvitationAPIView.as_view(),
        name="invitation-cancel",
    ),
    path("<uuid:trip_id>/start", StartTripAPIView.as_view(), name="trip-start"),
    path("<uuid:trip_id>/complete", CompleteTripAPIView.as_view(), name="trip-complete"),
    path("<uuid:trip_id>/attention", TripAttentionAPIView.as_view(), name="trip-attention"),
    path("<uuid:trip_id>/close-out", TripCloseOutAPIView.as_view(), name="trip-close-out"),
    path("<uuid:trip_id>/cancel", CancelTripAPIView.as_view(), name="trip-cancel"),
    path("<uuid:trip_id>/members/<uuid:user_id>", RemoveMemberAPIView.as_view(), name="trip-remove-member"),
    path("<uuid:trip_id>/transfer-captaincy", TransferCaptaincyAPIView.as_view(), name="transfer-captaincy"),
    path("<uuid:trip_id>/leave", LeaveTripAPIView.as_view(), name="trip-leave"),
    path("<uuid:trip_id>/timeline", TripTimelineAPIView.as_view(), name="trip-timeline"),
    path("<uuid:trip_id>/timeline/sections", TimelineSectionListCreateAPIView.as_view(), name="timeline-sections"),
    path("<uuid:trip_id>/timeline/sections/<uuid:section_id>", TimelineSectionDetailAPIView.as_view(), name="timeline-section-detail"),
    path("<uuid:trip_id>/timeline/sections/<uuid:section_id>/activities", TimelineActivityListCreateAPIView.as_view(), name="timeline-activities"),
    path("<uuid:trip_id>/timeline/activities/<uuid:activity_id>", TimelineActivityDetailAPIView.as_view(), name="timeline-activity-detail"),
    path("<uuid:trip_id>/timeline/activities/<uuid:activity_id>/status", TimelineActivityStatusAPIView.as_view(), name="timeline-activity-status"),
    path("<uuid:trip_id>/timeline/custom-types", TimelineCustomTypeListCreateAPIView.as_view(), name="timeline-custom-types"),
    path("<uuid:trip_id>/timeline/custom-types/<uuid:type_id>", TimelineCustomTypeDetailAPIView.as_view(), name="timeline-custom-type-detail"),
]
