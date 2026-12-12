from django.urls import path

from polls.views import CloseView, PollListCreateView, VoteView

app_name = "polls"

urlpatterns = [
    path("<uuid:trip_id>/polls", PollListCreateView.as_view(), name="list-create"),
    path("<uuid:trip_id>/polls/<uuid:poll_id>/vote", VoteView.as_view(), name="vote"),
    path("<uuid:trip_id>/polls/<uuid:poll_id>/close", CloseView.as_view(), name="close"),
]
