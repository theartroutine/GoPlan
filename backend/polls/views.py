from rest_framework import permissions
from rest_framework.response import Response
from rest_framework.views import APIView

from accounts.permissions import IsProfileCompleted
from polls import services
from polls.serializers import CreatePollSerializer, PollInputSerializer, VoteSerializer
from trips.services import TripNotFoundError, TripPermissionError, TripTerminalError


class PollView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsProfileCompleted]

    def handle_exception(self, exc):
        for errors, status in (
            ((TripNotFoundError, services.PollNotFound), 404),
            (TripPermissionError, 403),
            ((TripTerminalError, services.PollConflict), 409),
            (services.InvalidChoice, 400),
        ):
            if isinstance(exc, errors):
                return Response({"detail": str(exc), "error_code": exc.error_code}, status=status)
        return super().handle_exception(exc)


class PollListCreateView(PollView):
    throttle_scope = "trip_polls"

    def get(self, request, trip_id):
        return Response(services.list_polls(trip_id, request.user))

    def post(self, request, trip_id):
        serializer = CreatePollSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return Response(services.create_poll(trip_id, request.user, **serializer.validated_data), status=201)


class VoteView(PollView):
    throttle_scope = "trip_poll_vote"

    def post(self, request, trip_id, poll_id):
        serializer = VoteSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return Response(services.vote(trip_id, request.user, poll_id, **serializer.validated_data))


class CloseView(PollView):
    throttle_scope = "trip_poll_close"

    def post(self, request, trip_id, poll_id):
        PollInputSerializer(data=request.data).is_valid(raise_exception=True)
        return Response(services.close_poll(trip_id, request.user, poll_id))
