import uuid

from django.conf import settings
from django.db import models


class Task(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    trip = models.ForeignKey("trips.Trip", on_delete=models.CASCADE)
    request_id = models.UUIDField()
    version = models.PositiveIntegerField(default=1)
    title = models.CharField(max_length=200)
    assignee = models.ForeignKey("trips.TripMember", null=True, on_delete=models.SET_NULL)
    completed_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)
    completed_at = models.DateTimeField(null=True)
    created_at = models.DateTimeField(auto_now_add=True)
    deleted = models.BooleanField(default=False)

    class Meta:
        ordering = ["created_at", "id"]
        constraints = [
            models.UniqueConstraint(fields=["trip", "request_id"], name="unique_trip_task_request"),
        ]
