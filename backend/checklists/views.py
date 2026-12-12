from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from accounts.permissions import IsProfileCompleted
from trips.services.errors import TripNotFoundError, TripPermissionError, TripTerminalError

from . import services
from .serializers import CreateTask, DeleteTask, UpdateTask


class ChecklistBase(APIView):
    permission_classes = [IsAuthenticated, IsProfileCompleted]

    @property
    def throttle_scope(self):
        return "checklist_read" if self.request.method == "GET" else "checklist_write"

    def handle_exception(self, exc):
        if isinstance(exc, (TripNotFoundError, services.TaskNotFound)):
            status = 404
        elif isinstance(exc, TripPermissionError):
            status = 403
        elif isinstance(exc, (TripTerminalError, services.TaskConflict)):
            status = 409
        elif isinstance(exc, services.InvalidAssignee):
            status = 400
        else:
            return super().handle_exception(exc)
        return Response({"detail": str(exc), "error_code": exc.error_code}, status=status)


class ChecklistView(ChecklistBase):
    def get(self, request, trip_id):
        return Response(services.read_checklist(trip_id, request.user))

    def post(self, request, trip_id):
        payload = CreateTask(data=request.data)
        payload.is_valid(raise_exception=True)
        return Response(services.create_task(trip_id, request.user, **payload.validated_data), status=201)


class TaskView(ChecklistBase):
    def patch(self, request, trip_id, task_id):
        payload = UpdateTask(data=request.data)
        payload.is_valid(raise_exception=True)
        return Response(services.change_task(trip_id, request.user, task_id, **payload.validated_data))

    def delete(self, request, trip_id, task_id):
        payload = DeleteTask(data=request.data)
        payload.is_valid(raise_exception=True)
        return Response(services.change_task(trip_id, request.user, task_id, delete=True, **payload.validated_data))
