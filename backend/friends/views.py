from uuid import UUID

from django.db.models import Q
from django.utils.dateparse import parse_datetime
from django.utils.timezone import is_naive
from rest_framework import permissions, serializers, status
from rest_framework.exceptions import NotFound
from rest_framework.pagination import Cursor, CursorPagination
from rest_framework.response import Response
from rest_framework.views import APIView

from accounts.permissions import IsProfileCompleted
from friends.models import FriendRequest, FriendRequestStatus, Friendship
from friends.serializers import (
    FriendRequestSerializer,
    FriendSerializer,
    SendFriendRequestSerializer,
)
from friends.services import (
    AlreadyFriendsError,
    DuplicatePendingRequestError,
    FriendLimitReachedError,
    FriendRequestNotFoundError,
    FriendServiceError,
    FriendshipNotFoundError,
    InvalidRequestStateError,
    NotFriendshipParticipantError,
    NotRequestParticipantError,
    SelfRequestError,
    UserNotFoundError,
    accept_friend_request,
    cancel_friend_request,
    decline_friend_request,
    remove_friendship,
    search_user_by_identify_tag,
    send_friend_request,
)
from friends.validators import normalize_identify_tag


# -------- Error Mapping --------

FRIEND_ERROR_MAP = {
    SelfRequestError: (400, "SELF_REQUEST"),
    DuplicatePendingRequestError: (409, "DUPLICATE_PENDING"),
    AlreadyFriendsError: (409, "ALREADY_FRIENDS"),
    FriendLimitReachedError: (409, "FRIEND_LIMIT_REACHED"),
    UserNotFoundError: (404, "USER_NOT_FOUND"),
    FriendRequestNotFoundError: (404, "FRIEND_REQUEST_NOT_FOUND"),
    FriendshipNotFoundError: (404, "FRIENDSHIP_NOT_FOUND"),
    InvalidRequestStateError: (409, "INVALID_REQUEST_STATE"),
    NotRequestParticipantError: (404, "FRIEND_REQUEST_NOT_FOUND"),
    NotFriendshipParticipantError: (404, "FRIENDSHIP_NOT_FOUND"),
}


def _handle_friend_error(exc):
    for error_class, (http_status, error_code) in FRIEND_ERROR_MAP.items():
        if isinstance(exc, error_class):
            return Response(
                {"detail": str(exc), "error_code": error_code},
                status=http_status,
            )
    return Response(
        {"detail": "An unexpected error occurred."},
        status=status.HTTP_500_INTERNAL_SERVER_ERROR,
    )


# -------- Pagination --------


class FriendListPagination(CursorPagination):
    page_size = 20

    def _boundary_filter(self, position, reverse):
        timestamp, separator, key = position.partition("|")
        try:
            created_at = parse_datetime(timestamp)
            if created_at is None or is_naive(created_at):
                raise ValueError
            pk = UUID(key) if separator else None
        except (ValueError, OverflowError) as exc:
            raise NotFound(self.invalid_cursor_message) from exc

        boundary = Q(created_at__gt=created_at) if reverse else Q(created_at__lt=created_at)
        if pk is not None:
            same_time = Q(pk__gt=pk) if reverse else Q(pk__lt=pk)
            boundary |= Q(created_at=created_at) & same_time
        return boundary

    def _page_link(self, row, reverse, *, tied):
        # Keep ordinary DRF links unchanged. Offsets within a timestamp can
        # shift on deletion and cannot reliably reverse across several pages.
        position = str(row["created_at"])
        if tied:
            position += f'|{row["pk"]}'
        return self.encode_cursor(Cursor(0, reverse, position))

    def paginate_queryset(self, queryset, request, view=None):
        self.base_url = request.build_absolute_uri()
        offset, reverse, position = self.decode_cursor(request) or Cursor(0, False, None)
        if position is not None:
            queryset = queryset.filter(self._boundary_filter(position, reverse))

        # Honor offsets in links issued before the UUID tie-breaker.
        order = ("created_at", "pk") if reverse else ("-created_at", "-pk")
        rows = list(queryset.order_by(*order)[offset:offset + self.page_size + 1])
        page = rows[:self.page_size]
        onward = back = None
        if len(rows) > self.page_size:
            tied = page[-1]["created_at"] == rows[-1]["created_at"]
            onward = self._page_link(page[-1], reverse, tied=tied)
        if page and (position or offset):
            tied = offset > 0 or "|" in (position or "")
            back = self._page_link(page[0], not reverse, tied=tied)
        elif not page and position:
            back = self.encode_cursor(Cursor(0, not reverse, position))
        self.next_link, self.previous_link = (back, onward) if reverse else (onward, back)
        return page[::-1] if reverse else page

    def get_next_link(self):
        return self.next_link

    def get_previous_link(self):
        return self.previous_link

    def paginate_with_users(self, queryset, request, *, users, fields=()):
        # Keep both account joins out of the cursor sort and its lookahead row.
        page = self.paginate_queryset(queryset.values("pk", "created_at"), request)
        if not page:
            return []

        ids = [row["pk"] for row in page]
        profile_fields = [
            f"{user}__{field}"
            for user in users
            for field in ("display_name", "identify_name", "identify_code", "avatar")
        ]
        # Reapply participant and status filters. Removed or resolved rows
        # can disappear between reads. Keep the original page for cursor links.
        rows = (
            queryset.select_related(*users)
            .only("created_at", *fields, *profile_fields)
            .order_by()
            .in_bulk(ids)
        )
        return [rows[pk] for pk in ids if pk in rows]


def _friend_request_page(queryset, request):
    paginator = FriendListPagination()
    page = paginator.paginate_with_users(
        queryset,
        request,
        users=("sender", "receiver"),
        fields=("status", "resolved_at"),
    )
    serializer = FriendRequestSerializer(page, many=True)
    return paginator.get_paginated_response(serializer.data)


# -------- Views --------

FRIEND_PERMISSIONS = [permissions.IsAuthenticated, IsProfileCompleted]


class SendFriendRequestAPIView(APIView):
    permission_classes = FRIEND_PERMISSIONS
    throttle_scope = "friends_send_request"

    def post(self, request):
        serializer = SendFriendRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        try:
            friend_request = send_friend_request(
                sender=request.user,
                identify_tag=serializer.validated_data["identify_tag"],
            )
        except FriendServiceError as exc:
            return _handle_friend_error(exc)

        return Response(
            {"friend_request": FriendRequestSerializer(friend_request).data},
            status=status.HTTP_201_CREATED,
        )


class IncomingFriendRequestsAPIView(APIView):
    permission_classes = FRIEND_PERMISSIONS
    throttle_scope = "friends_requests_list"

    def get(self, request):
        queryset = FriendRequest.objects.filter(
            receiver=request.user,
            status=FriendRequestStatus.PENDING,
        )
        return _friend_request_page(queryset, request)


class OutgoingFriendRequestsAPIView(APIView):
    permission_classes = FRIEND_PERMISSIONS
    throttle_scope = "friends_requests_list"

    def get(self, request):
        queryset = FriendRequest.objects.filter(
            sender=request.user,
            status=FriendRequestStatus.PENDING,
        )
        return _friend_request_page(queryset, request)


class AcceptFriendRequestAPIView(APIView):
    permission_classes = FRIEND_PERMISSIONS
    throttle_scope = "friends_respond"

    def post(self, request, id):
        try:
            friendship = accept_friend_request(
                friend_request_id=id,
                actor=request.user,
            )
        except FriendServiceError as exc:
            return _handle_friend_error(exc)

        return Response(
            {
                "friendship": FriendSerializer(
                    friendship, context={"request_user": request.user}
                ).data,
                "friend_request_id": str(id),
            },
            status=status.HTTP_200_OK,
        )


class DeclineFriendRequestAPIView(APIView):
    permission_classes = FRIEND_PERMISSIONS
    throttle_scope = "friends_respond"

    def post(self, request, id):
        try:
            fr = decline_friend_request(
                friend_request_id=id,
                actor=request.user,
            )
        except FriendServiceError as exc:
            return _handle_friend_error(exc)

        return Response(
            {"friend_request": FriendRequestSerializer(fr).data},
            status=status.HTTP_200_OK,
        )


class CancelFriendRequestAPIView(APIView):
    permission_classes = FRIEND_PERMISSIONS
    throttle_scope = "friends_respond"

    def post(self, request, id):
        try:
            fr = cancel_friend_request(
                friend_request_id=id,
                actor=request.user,
            )
        except FriendServiceError as exc:
            return _handle_friend_error(exc)

        return Response(
            {"friend_request": FriendRequestSerializer(fr).data},
            status=status.HTTP_200_OK,
        )


class FriendListAPIView(APIView):
    permission_classes = FRIEND_PERMISSIONS
    throttle_scope = "friends_list"

    def get(self, request):
        queryset = Friendship.objects.filter(
            Q(user_low=request.user) | Q(user_high=request.user)
        )

        paginator = FriendListPagination()
        page = paginator.paginate_with_users(
            queryset, request, users=("user_low", "user_high")
        )
        serializer = FriendSerializer(
            page, many=True, context={"request_user": request.user}
        )
        return paginator.get_paginated_response(serializer.data)


class RemoveFriendAPIView(APIView):
    permission_classes = FRIEND_PERMISSIONS
    throttle_scope = "friends_remove"

    def delete(self, request, id):
        try:
            remove_friendship(friendship_id=id, actor=request.user)
        except FriendServiceError as exc:
            return _handle_friend_error(exc)

        return Response(status=status.HTTP_204_NO_CONTENT)


class UserSearchAPIView(APIView):
    permission_classes = FRIEND_PERMISSIONS
    throttle_scope = "friends_search"

    def get(self, request):
        query = request.query_params.get("q", "")

        try:
            identify_tag = normalize_identify_tag(query)
        except serializers.ValidationError:
            return Response(
                {
                    "detail": "Invalid search query. Use format name#CODE.",
                    "error_code": "INVALID_SEARCH_QUERY",
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        result = search_user_by_identify_tag(
            identify_tag, request.user
        )
        return Response({"user": result}, status=status.HTTP_200_OK)
