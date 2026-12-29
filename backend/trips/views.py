from __future__ import annotations

from rest_framework import permissions, status
from rest_framework.pagination import CursorPagination
from rest_framework.response import Response
from rest_framework.views import APIView

from accounts.permissions import IsProfileCompleted
from accounts.throttling import ReadWriteThrottleScopeMixin
from shared.service_errors import ServiceErrorMixin, respond
from trips.models import MemberStatus, TripRole, TripStatus
from trips.serializers import (
    CompleteTripSerializer,
    CreateCustomTypeSerializer,
    CreateSpecialSectionSerializer,
    CreateTimelineActivitySerializer,
    CreateTripSerializer,
    ManageInviteLinkSerializer,
    PatchCustomTypeSerializer,
    PatchSectionSerializer,
    PatchTimelineActivitySerializer,
    RetryKeySerializer,
    SendInvitationsSerializer,
    TransferCaptaincySerializer,
    TripDetailSerializer,
    TripInvitationSerializer,
    TripListItemSerializer,
    TripListQuerySerializer,
    TripResponseSerializer,
    UpdateTimelineActivityStatusSerializer,
    UpdateTripSerializer,
    UseInviteLinkSerializer,
    build_timeline_response,
    serialize_activity,
    serialize_close_out,
    serialize_custom_type,
    serialize_section,
    serialize_trip_members,
)
from trips.services import (
    CannotRemoveSelfError,
    CaptainCannotLeaveError,
    CaptaincyChangedError,
    InvitationError,
    InviteError,
    LinkChanged,
    LinkUnavailable,
    MemberNotFoundError,
    NotTripMemberError,
    RequestAlreadyProcessedError,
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
    accept_invitation,
    cancel_trip,
    cancel_trip_invitation,
    complete_trip,
    create_custom_type,
    create_timeline_day,
    create_timeline_activity,
    create_trip,
    decline_invitation,
    delete_custom_type,
    delete_section,
    delete_timeline_activity,
    get_dashboard_action,
    get_invitable_friends,
    get_pending_invitations,
    get_trip_attention,
    get_trip_close_out,
    get_trip_detail,
    get_trip_timeline,
    get_user_trips,
    leave_trip,
    manage_invite_link,
    patch_custom_type,
    patch_section,
    patch_timeline_activity,
    remove_member,
    send_trip_invitations,
    start_trip,
    update_timeline_activity_status,
    transfer_captaincy,
    update_trip,
    use_invite_link,
)

TRIP_PERMISSIONS = [permissions.IsAuthenticated, IsProfileCompleted]


class TripListPagination(CursorPagination):
    page_size = 20
    ordering = ("-created_at", "-id")
    cursor_query_param = "cursor"


def _has_invalid_timezone_error(errors) -> bool:
    timezone_errors = errors.get("timezone")
    if timezone_errors is None:
        return False
    return any(getattr(error, "code", None) == "invalid_timezone" for error in timezone_errors)


def _validate_trip_serializer(serializer):
    if serializer.is_valid():
        return None
    if _has_invalid_timezone_error(serializer.errors):
        return Response(
            {"detail": "Invalid trip timezone.", "error_code": "INVALID_TIMEZONE"},
            status=status.HTTP_400_BAD_REQUEST,
        )
    return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)


def _trip_not_found_response():
    return Response(
        {"detail": "Trip not found.", "error_code": TripNotFoundError.error_code},
        status=status.HTTP_404_NOT_FOUND,
    )


def _hide_trip(exc):
    # The generic body does not reveal whether the trip exists.
    return _trip_not_found_response()


NOT_FOUND = respond(status.HTTP_404_NOT_FOUND)
FORBIDDEN = respond(status.HTTP_403_FORBIDDEN)
CONFLICT = respond(status.HTTP_409_CONFLICT)
BAD_REQUEST = respond(status.HTTP_400_BAD_REQUEST)

# Rows for views that load the trip with get_trip_detail.
TRIP_ACCESS_ERRORS = (
    (TripNotFoundError, NOT_FOUND),
    (NotTripMemberError, _hide_trip),
)
TRIP_STATUS_ERRORS = (
    (TripNotFoundError, NOT_FOUND),
    (TripPermissionError, FORBIDDEN),
    (StatusTransitionError, CONFLICT),
)
INVITATION_ANSWER_ERRORS = (
    (TripNotFoundError, NOT_FOUND),
    (TripPermissionError, FORBIDDEN),
    (InvitationError, CONFLICT),
)
TIMELINE_ERRORS = (
    (TripNotFoundError, NOT_FOUND),
    (NotTripMemberError, _hide_trip),
    (TripPermissionError, FORBIDDEN),
    (
        (TimelineSectionNotFoundError, TimelineActivityNotFoundError, TimelineCustomTypeNotFoundError),
        NOT_FOUND,
    ),
    (
        (
            # Includes TripTerminalError.
            StatusTransitionError,
            TimelineSectionNotEmptyError,
            TimelineSectionDateConflictError,
            TimelineCustomTypeInUseError,
            TimelineCustomTypeDuplicateError,
            RequestAlreadyProcessedError,
        ),
        CONFLICT,
    ),
    ((TimelineInvalidAssigneeError, TimelineInvalidCustomTypeError), BAD_REQUEST),
)


class TripAPIView(ServiceErrorMixin, APIView):
    permission_classes = TRIP_PERMISSIONS


class DashboardActionAPIView(APIView):
    permission_classes = TRIP_PERMISSIONS
    throttle_scope = "trips_next_action"

    def get(self, request):
        return Response(
            {"action": get_dashboard_action(request.user)},
            headers={"Cache-Control": "private, no-store"},
        )


class TripListCreateAPIView(ReadWriteThrottleScopeMixin, APIView):
    permission_classes = TRIP_PERMISSIONS
    read_throttle_scope = "trips_list"
    write_throttle_scope = "trips_create"

    def get(self, request):
        query = TripListQuerySerializer(data=request.query_params)
        query.is_valid(raise_exception=True)
        trips = get_user_trips(request.user, **query.validated_data)
        paginator = TripListPagination()
        page = paginator.paginate_queryset(trips, request)
        serializer = TripListItemSerializer(page, many=True, context={"request_user": request.user})
        return paginator.get_paginated_response(serializer.data)

    def post(self, request):
        serializer = CreateTripSerializer(data=request.data)
        invalid_response = _validate_trip_serializer(serializer)
        if invalid_response is not None:
            return invalid_response
        d = serializer.validated_data
        try:
            trip = create_trip(
                captain=request.user,
                name=d["name"],
                destination=d["destination"],
                destination_provider=d.get("destination_provider", ""),
                destination_provider_id=d.get("destination_provider_id", ""),
                destination_lat=d.get("destination_lat"),
                destination_lng=d.get("destination_lng"),
                destination_country_code=d.get("destination_country_code", ""),
                cover_image_url=d.get("cover_image_url", ""),
                start_date=d["start_date"],
                end_date=d["end_date"],
                description=d.get("description", ""),
                currency_code=d.get("currency_code", "VND"),
                timezone=d.get("timezone", "Asia/Ho_Chi_Minh"),
                budget_estimate=d.get("budget_estimate"),
                request_id=d.get("request_id"),
            )
        except RequestAlreadyProcessedError as exc:
            return Response({"detail": str(exc), "error_code": exc.error_code}, status=status.HTTP_409_CONFLICT)
        return Response(
            {"trip": TripResponseSerializer(trip).data},
            status=status.HTTP_201_CREATED,
        )


class TripDetailUpdateAPIView(ReadWriteThrottleScopeMixin, APIView):
    permission_classes = TRIP_PERMISSIONS
    read_throttle_scope = "trips_detail"
    write_throttle_scope = "trips_update"

    def get(self, request, trip_id):
        try:
            trip, my_membership = get_trip_detail(trip_id, request.user)
        except TripNotFoundError as exc:
            return Response({"detail": str(exc), "error_code": exc.error_code}, status=status.HTTP_404_NOT_FOUND)
        except NotTripMemberError:
            return _trip_not_found_response()
        members = list(
            trip.memberships.filter(status=MemberStatus.ACTIVE)
            .select_related("user")
            # The reverse manager also needs trip_id to attach the trip without extra queries.
            .only(
                "id", "trip_id", "user_id", "role", "status", "joined_at",
                "user__display_name", "user__identify_name", "user__identify_code", "user__avatar",
                "user__is_active", "user__email_verified", "user__is_profile_completed",
            )
            .order_by("joined_at", "id")
        )
        # A handoff may have committed since the initial access check.
        my_membership = next((row for row in members if row.user_id == request.user.pk), None)
        if my_membership is None:
            return _trip_not_found_response()
        return Response({
            "trip": TripDetailSerializer(trip).data,
            "my_membership": {
                "role": my_membership.role,
                "status": my_membership.status,
                "joined_at": my_membership.joined_at,
            },
            "members": serialize_trip_members(
                members,
                can_transfer=my_membership.role == TripRole.CAPTAIN
                and trip.status in (TripStatus.PLANNING, TripStatus.ONGOING),
            ),
        })

    def patch(self, request, trip_id):
        try:
            trip, my_membership = get_trip_detail(trip_id, request.user)
        except TripNotFoundError as exc:
            return Response({"detail": str(exc), "error_code": exc.error_code}, status=status.HTTP_404_NOT_FOUND)
        except NotTripMemberError:
            return _trip_not_found_response()
        if my_membership.role != TripRole.CAPTAIN:
            return Response(
                {"detail": "Only the captain can edit trip info.", "error_code": "NOT_CAPTAIN"},
                status=status.HTTP_403_FORBIDDEN,
            )
        if trip.status in (TripStatus.COMPLETED, TripStatus.CANCELLED):
            return Response(
                {"detail": "Cannot edit a trip that is completed or cancelled.", "error_code": "TRIP_TERMINAL"},
                status=status.HTTP_409_CONFLICT,
            )
        serializer = UpdateTripSerializer(data=request.data, context={"trip": trip})
        invalid_response = _validate_trip_serializer(serializer)
        if invalid_response is not None:
            return invalid_response
        d = serializer.validated_data
        try:
            updated = update_trip(trip, actor=request.user, **d)
        except TripNotFoundError:
            return _trip_not_found_response()
        except TripPermissionError as exc:
            return Response({"detail": str(exc), "error_code": "NOT_CAPTAIN"}, status=status.HTTP_403_FORBIDDEN)
        except TimelineSectionDateConflictError as exc:
            return Response(
                {"detail": str(exc), "error_code": exc.error_code},
                status=status.HTTP_409_CONFLICT,
            )
        except TripCurrencyLockedError as exc:
            return Response(
                {"detail": str(exc), "error_code": exc.error_code},
                status=status.HTTP_409_CONFLICT,
            )
        except TripDateRangeError as exc:
            # Same field error the serializer returns before the lock.
            return Response({"end_date": [str(exc)]}, status=status.HTTP_400_BAD_REQUEST)
        except TripTerminalError as exc:
            return Response(
                {"detail": str(exc), "error_code": exc.error_code},
                status=status.HTTP_409_CONFLICT,
            )
        return Response({"trip": TripDetailSerializer(updated).data})


class TripInvitationsAPIView(APIView):
    permission_classes = TRIP_PERMISSIONS
    throttle_scope = "trips_send_invitations"

    def get_throttles(self):
        if self.request.method == "GET":
            self.throttle_scope = "trips_invitations_list"
        else:
            self.throttle_scope = "trips_send_invitations"
        return super().get_throttles()

    def get(self, request, trip_id):
        try:
            trip, membership = get_trip_detail(trip_id, request.user)
        except TripNotFoundError as exc:
            return Response({"detail": str(exc), "error_code": exc.error_code}, status=status.HTTP_404_NOT_FOUND)
        except NotTripMemberError:
            return _trip_not_found_response()
        if membership.role != TripRole.CAPTAIN:
            return Response(
                {"detail": "Only the captain can view invitations.", "error_code": "NOT_CAPTAIN"},
                status=status.HTTP_403_FORBIDDEN,
            )
        invitations = get_pending_invitations(trip)
        return Response({"invitations": TripInvitationSerializer(invitations, many=True).data})

    def post(self, request, trip_id):
        try:
            trip, membership = get_trip_detail(trip_id, request.user)
        except TripNotFoundError as exc:
            return Response({"detail": str(exc), "error_code": exc.error_code}, status=status.HTTP_404_NOT_FOUND)
        except NotTripMemberError:
            return _trip_not_found_response()
        if membership.role != TripRole.CAPTAIN:
            return Response(
                {"detail": "Only the captain can send invitations.", "error_code": "NOT_CAPTAIN"},
                status=status.HTTP_403_FORBIDDEN,
            )
        serializer = SendInvitationsSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            invitations = send_trip_invitations(
                trip=trip,
                captain=request.user,
                invitee_ids=serializer.validated_data["invitee_ids"],
                request_id=serializer.validated_data.get("request_id"),
            )
        except TripNotFoundError:
            return _trip_not_found_response()
        except RequestAlreadyProcessedError as exc:
            return Response({"detail": str(exc), "error_code": exc.error_code}, status=status.HTTP_409_CONFLICT)
        except TripPermissionError as exc:
            return Response({"detail": str(exc), "error_code": "NOT_CAPTAIN"}, status=status.HTTP_403_FORBIDDEN)
        except InviteError as exc:
            return Response({"detail": str(exc), "error_code": exc.error_code}, status=status.HTTP_400_BAD_REQUEST)
        return Response(
            {"invitations": TripInvitationSerializer(invitations, many=True).data},
            status=status.HTTP_201_CREATED,
        )


class CancelTripInvitationAPIView(TripAPIView):
    throttle_scope = "trips_cancel_invitation"
    service_errors = (
        (TripNotFoundError, NOT_FOUND),
        (TripPermissionError, FORBIDDEN),
        ((InvitationError, StatusTransitionError), CONFLICT),
    )

    def post(self, request, trip_id, invitation_id):
        invitation = cancel_trip_invitation(
            trip_id=trip_id, invitation_id=invitation_id, actor=request.user,
        )
        return Response({"invitation": TripInvitationSerializer(invitation).data}, status=status.HTTP_200_OK)


class InvitableFriendsAPIView(TripAPIView):
    throttle_scope = "trips_invitable_friends"
    service_errors = TRIP_ACCESS_ERRORS

    def get(self, request, trip_id):
        trip, membership = get_trip_detail(trip_id, request.user)
        if membership.role != TripRole.CAPTAIN:
            return Response(
                {"detail": "Only the captain can view invitable friends.", "error_code": "NOT_CAPTAIN"},
                status=status.HTTP_403_FORBIDDEN,
            )
        users = get_invitable_friends(trip, request.user)
        data = [
            {"id": str(u.id), "display_name": u.display_name, "identify_tag": u.identify_tag}
            for u in users
        ]
        return Response({"users": data})


class AcceptInvitationAPIView(TripAPIView):
    throttle_scope = "trips_accept_invitation"
    service_errors = INVITATION_ANSWER_ERRORS

    def post(self, request, inv_id):
        membership = accept_invitation(invitation_id=inv_id, actor=request.user)
        return Response({"membership_id": str(membership.id)}, status=status.HTTP_200_OK)


class DeclineInvitationAPIView(TripAPIView):
    throttle_scope = "trips_decline_invitation"
    service_errors = INVITATION_ANSWER_ERRORS

    def post(self, request, inv_id):
        invitation = decline_invitation(invitation_id=inv_id, actor=request.user)
        return Response({"invitation_id": str(invitation.id)}, status=status.HTTP_200_OK)


class StartTripAPIView(TripAPIView):
    throttle_scope = "trips_start"
    service_errors = TRIP_STATUS_ERRORS

    def post(self, request, trip_id):
        serializer = RetryKeySerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        trip = start_trip(trip_id=trip_id, actor=request.user, **serializer.validated_data)
        return Response({"status": trip.status}, status=status.HTTP_200_OK)


class TripAttentionAPIView(TripAPIView):
    throttle_scope = "trips_attention"
    service_errors = ((TripNotFoundError, _hide_trip),)

    def get(self, request, trip_id):
        counts = get_trip_attention(trip_id, request.user)
        return Response(counts, headers={"Cache-Control": "private, no-store"})


class TripCloseOutAPIView(TripAPIView):
    throttle_scope = "trips_close_out"
    service_errors = (
        (TripNotFoundError, _hide_trip),
        (TripPermissionError, FORBIDDEN),
        (StatusTransitionError, CONFLICT),
    )

    def get(self, request, trip_id):
        review = get_trip_close_out(trip_id, request.user)
        return Response(serialize_close_out(review), headers={"Cache-Control": "private, no-store"})


class CompleteTripAPIView(TripAPIView):
    throttle_scope = "trips_complete"
    service_errors = TRIP_STATUS_ERRORS

    def post(self, request, trip_id):
        serializer = CompleteTripSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        trip = complete_trip(trip_id=trip_id, actor=request.user, **serializer.validated_data)
        return Response({"status": trip.status}, status=status.HTTP_200_OK)


class CancelTripAPIView(TripAPIView):
    throttle_scope = "trips_cancel"
    service_errors = TRIP_STATUS_ERRORS

    def post(self, request, trip_id):
        trip = cancel_trip(trip_id=trip_id, actor=request.user)
        return Response({"status": trip.status}, status=status.HTTP_200_OK)


class RemoveMemberAPIView(TripAPIView):
    throttle_scope = "trips_remove_member"
    service_errors = (
        ((TripNotFoundError, MemberNotFoundError), NOT_FOUND),
        (TripPermissionError, FORBIDDEN),
        (CannotRemoveSelfError, BAD_REQUEST),
        (StatusTransitionError, CONFLICT),
    )

    def delete(self, request, trip_id, user_id):
        remove_member(trip_id=trip_id, target_user_id=user_id, actor=request.user)
        return Response({}, status=status.HTTP_200_OK)


class TripTimelineAPIView(TripAPIView):
    throttle_scope = "trips_timeline_detail"
    service_errors = TRIP_ACCESS_ERRORS

    def get(self, request, trip_id):
        trip, my_membership = get_trip_detail(trip_id, request.user)

        sections, custom_types = get_trip_timeline(trip)
        is_captain = my_membership.role == TripRole.CAPTAIN
        is_terminal = trip.status in (TripStatus.COMPLETED, TripStatus.CANCELLED)
        payload = build_timeline_response(
            trip=trip,
            sections=sections,
            custom_types=custom_types,
            is_captain=is_captain,
            is_terminal=is_terminal,
            viewer_user_id=request.user.id,
        )
        return Response(payload, status=status.HTTP_200_OK)


class TransferCaptaincyAPIView(TripAPIView):
    throttle_scope = "trips_transfer_captaincy"
    service_errors = (
        (TripNotFoundError, _hide_trip),
        (TripPermissionError, FORBIDDEN),
        ((TripTerminalError, CaptaincyChangedError), CONFLICT),
    )

    def post(self, request, trip_id):
        serializer = TransferCaptaincySerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        captain = transfer_captaincy(trip_id, request.user, **serializer.validated_data)
        return Response(
            {"captain_membership_id": str(captain.pk)},
            headers={"Cache-Control": "private, no-store"},
        )


class LeaveTripAPIView(TripAPIView):
    throttle_scope = "trips_leave"
    service_errors = (
        (TripNotFoundError, NOT_FOUND),
        (NotTripMemberError, _hide_trip),
        (CaptainCannotLeaveError, BAD_REQUEST),
        (StatusTransitionError, CONFLICT),
    )

    def post(self, request, trip_id):
        leave_trip(trip_id=trip_id, actor=request.user)
        return Response({}, status=status.HTTP_200_OK)


# -------- Timeline mutation views (Phase 2) --------

class TimelineMutationAPIView(TripAPIView):
    service_errors = TIMELINE_ERRORS


class TimelineSectionListCreateAPIView(TimelineMutationAPIView):
    throttle_scope = "trips_timeline_sections"

    def post(self, request, trip_id):
        serializer = CreateSpecialSectionSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        trip, section = create_timeline_day(
            trip_id=trip_id,
            actor=request.user,
            section_date=serializer.validated_data["section_date"],
            label=serializer.validated_data["label"],
        )
        return Response({"section": serialize_section(section, trip=trip)}, status=status.HTTP_201_CREATED)


class TimelineSectionDetailAPIView(TimelineMutationAPIView):
    throttle_scope = "trips_timeline_section_detail"

    def patch(self, request, trip_id, section_id):
        serializer = PatchSectionSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        kwargs = {}
        if "label" in serializer.validated_data:
            kwargs["label"] = serializer.validated_data["label"]
        if "section_date" in serializer.validated_data:
            kwargs["section_date"] = serializer.validated_data["section_date"]
        trip, section = patch_section(
            trip_id=trip_id, section_id=section_id, actor=request.user, **kwargs
        )
        return Response({"section": serialize_section(section, trip=trip)})

    def delete(self, request, trip_id, section_id):
        delete_section(trip_id=trip_id, section_id=section_id, actor=request.user)
        return Response({}, status=status.HTTP_200_OK)


class TimelineActivityListCreateAPIView(TimelineMutationAPIView):
    throttle_scope = "trips_timeline_activities"

    def post(self, request, trip_id, section_id):
        serializer = CreateTimelineActivitySerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = dict(serializer.validated_data)
        request_id = data.pop("request_id", None)
        activity = create_timeline_activity(
            trip_id=trip_id,
            section_id=section_id,
            actor=request.user,
            data=data,
            request_id=request_id,
        )
        return Response(
            {
                "activity": serialize_activity(
                    activity,
                    viewer_user_id=request.user.id,
                    is_captain=True,
                    is_terminal=False,
                )
            },
            status=status.HTTP_201_CREATED,
        )


class TimelineActivityDetailAPIView(TimelineMutationAPIView):
    throttle_scope = "trips_timeline_activity_detail"

    def patch(self, request, trip_id, activity_id):
        serializer = PatchTimelineActivitySerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        activity = patch_timeline_activity(
            trip_id=trip_id,
            activity_id=activity_id,
            actor=request.user,
            data=serializer.validated_data,
        )
        return Response(
            {
                "activity": serialize_activity(
                    activity,
                    viewer_user_id=request.user.id,
                    is_captain=True,
                    is_terminal=False,
                )
            }
        )

    def delete(self, request, trip_id, activity_id):
        delete_timeline_activity(
            trip_id=trip_id, activity_id=activity_id, actor=request.user
        )
        return Response({}, status=status.HTTP_200_OK)


class TimelineActivityStatusAPIView(TimelineMutationAPIView):
    throttle_scope = "trips_timeline_activity_status"

    def post(self, request, trip_id, activity_id):
        serializer = UpdateTimelineActivityStatusSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        activity = update_timeline_activity_status(
            trip_id=trip_id,
            activity_id=activity_id,
            actor=request.user,
            status=serializer.validated_data["status"],
        )
        return Response(
            {"activity_id": str(activity.id), "status": activity.status},
            status=status.HTTP_200_OK,
        )


class TimelineCustomTypeListCreateAPIView(TimelineMutationAPIView):
    throttle_scope = "trips_timeline_custom_types"

    def post(self, request, trip_id):
        serializer = CreateCustomTypeSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        ct = create_custom_type(
            trip_id=trip_id,
            actor=request.user,
            name=serializer.validated_data["name"],
            color_token=serializer.validated_data.get("color_token", "slate"),
            icon_key=serializer.validated_data.get("icon_key", "tag"),
        )
        return Response({"custom_type": serialize_custom_type(ct)}, status=status.HTTP_201_CREATED)


class TimelineCustomTypeDetailAPIView(TimelineMutationAPIView):
    throttle_scope = "trips_timeline_custom_type_detail"

    def patch(self, request, trip_id, type_id):
        serializer = PatchCustomTypeSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        ct = patch_custom_type(
            trip_id=trip_id,
            type_id=type_id,
            actor=request.user,
            data=serializer.validated_data,
        )
        return Response({"custom_type": serialize_custom_type(ct)})

    def delete(self, request, trip_id, type_id):
        delete_custom_type(trip_id=trip_id, type_id=type_id, actor=request.user)
        return Response({}, status=status.HTTP_200_OK)


class TripInviteLinkAPIView(TripAPIView):
    throttle_scope = "trips_manage_link"
    service_errors = (
        (TripNotFoundError, _hide_trip),
        (TripPermissionError, FORBIDDEN),
        ((TripTerminalError, LinkChanged), CONFLICT),
    )

    def get(self, request, trip_id):
        return self._manage(request, trip_id)

    def post(self, request, trip_id):
        serializer = ManageInviteLinkSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return self._manage(request, trip_id, **serializer.validated_data)

    def _manage(self, request, trip_id, **options):
        result = manage_invite_link(trip_id, request.user, **options)
        return Response(result, headers={"Cache-Control": "private, no-store"})


class UseInviteLinkAPIView(APIView):
    permission_classes = TRIP_PERMISSIONS
    throttle_scope = "trips_use_link"

    def post(self, request):
        serializer = UseInviteLinkSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            result = use_invite_link(request.user, **serializer.validated_data)
        except LinkUnavailable as exc:
            return Response(
                {"detail": "This invitation is unavailable.", "error_code": exc.error_code},
                status=404,
            )
        return Response(result, headers={"Cache-Control": "private, no-store"})
