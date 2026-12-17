from django.urls import path

from notifications.views import (
    NotificationDetailAPIView,
    NotificationListAPIView,
    NotificationMarkAllReadAPIView,
    NotificationMarkReadAPIView,
    NotificationUnreadCountAPIView,
    OpenPushAPIView,
    PushAPIView,
)

app_name = "notifications"

urlpatterns = [
    path("push/open", OpenPushAPIView.as_view(), name="push-open"),
    path("push", PushAPIView.as_view(), name="push"),
    path("", NotificationListAPIView.as_view(), name="list"),
    path(
        "unread-count",
        NotificationUnreadCountAPIView.as_view(),
        name="unread-count",
    ),
    path(
        "<uuid:notification_id>",
        NotificationDetailAPIView.as_view(),
        name="detail",
    ),
    path(
        "<uuid:notification_id>/read",
        NotificationMarkReadAPIView.as_view(),
        name="mark-read",
    ),
    path(
        "read-all",
        NotificationMarkAllReadAPIView.as_view(),
        name="mark-all-read",
    ),
]
