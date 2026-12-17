from rest_framework import permissions, status
from rest_framework.pagination import CursorPagination
from rest_framework.response import Response
from rest_framework.views import APIView

from notifications.models import Notification, PushDevice
from notifications.push import public_key, subscribe
from notifications.serializers import (
    NotificationSerializer,
    OpenPushSerializer,
    PushDeviceSerializer,
    PushSubscriptionSerializer,
)
from notifications.services import (
    NotificationNotFoundError,
    can_open_push,
    get_recipient_notification,
    mark_all_notifications_read,
    mark_notification_read,
    resolve_trip_invitation_statuses,
)


# -------- Pagination --------


class NotificationCursorPagination(CursorPagination):
    page_size = 20
    ordering = "-created_at"


# -------- Views --------


class NotificationListAPIView(APIView):
    permission_classes = [permissions.IsAuthenticated]
    throttle_scope = "notifications_list"

    def get(self, request):
        queryset = Notification.objects.filter(
            recipient=request.user
        ).select_related("actor")

        paginator = NotificationCursorPagination()
        page = paginator.paginate_queryset(queryset, request)
        invitation_statuses = resolve_trip_invitation_statuses(
            page,
            recipient_id=request.user.id,
        )
        serializer = NotificationSerializer(
            page,
            many=True,
            context={"invitation_statuses": invitation_statuses},
        )
        return paginator.get_paginated_response(serializer.data)


class NotificationDetailAPIView(APIView):
    """Read one notification with its current, server-resolved invitation status.

    Clients use it to refresh a single stale row, including rows on older pages,
    after a mutation reports that the invitation was already answered.
    """

    permission_classes = [permissions.IsAuthenticated]
    throttle_scope = "notifications_detail"

    def get(self, request, notification_id):
        try:
            notification = get_recipient_notification(
                notification_id, request.user
            )
        except NotificationNotFoundError:
            return Response(
                {
                    "detail": "Notification not found.",
                    "error_code": "NOTIFICATION_NOT_FOUND",
                },
                status=status.HTTP_404_NOT_FOUND,
            )
        invitation_statuses = resolve_trip_invitation_statuses(
            [notification],
            recipient_id=request.user.id,
        )
        serializer = NotificationSerializer(
            notification,
            context={"invitation_statuses": invitation_statuses},
        )
        return Response(serializer.data, status=status.HTTP_200_OK)


class NotificationUnreadCountAPIView(APIView):
    permission_classes = [permissions.IsAuthenticated]
    throttle_scope = "notifications_unread_count"

    def get(self, request):
        count = Notification.objects.filter(
            recipient=request.user, read_at__isnull=True
        ).count()
        return Response({"unread_count": count}, status=status.HTTP_200_OK)


class NotificationMarkReadAPIView(APIView):
    permission_classes = [permissions.IsAuthenticated]
    throttle_scope = "notifications_mark_read"

    def post(self, request, notification_id):
        try:
            mark_notification_read(notification_id, request.user)
        except NotificationNotFoundError:
            return Response(
                {
                    "detail": "Notification not found.",
                    "error_code": "NOTIFICATION_NOT_FOUND",
                },
                status=status.HTTP_404_NOT_FOUND,
            )
        return Response(status=status.HTTP_200_OK)


class NotificationMarkAllReadAPIView(APIView):
    permission_classes = [permissions.IsAuthenticated]
    throttle_scope = "notifications_mark_all_read"

    def post(self, request):
        count = mark_all_notifications_read(request.user)
        return Response(
            {"updated_count": count}, status=status.HTTP_200_OK
        )


class PushAPIView(APIView):
    permission_classes = [permissions.IsAuthenticated]
    throttle_scope = "notifications_push"

    def get(self, request):
        return Response({"public_key": public_key()}, headers={"Cache-Control": "no-store"})

    def post(self, request):
        if not public_key():
            return Response({"detail": "Push unavailable."}, status=503)
        serializer = PushSubscriptionSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        device = subscribe(request.user, **serializer.validated_data)
        if not device:
            return Response({"detail": "Cannot register this device."}, status=409)
        return Response({"device_id": device.pk, "expires_at": device.expires_at})

    def delete(self, request):
        serializer = PushDeviceSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        PushDevice.objects.filter(
            pk=serializer.validated_data["device_id"], user=request.user,
        ).delete()
        return Response(status=204)


class OpenPushAPIView(APIView):
    permission_classes = [permissions.IsAuthenticated]
    throttle_scope = "notifications_push"

    def post(self, request):
        serializer = OpenPushSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return Response({"allowed": can_open_push(request.user, **serializer.validated_data)})
