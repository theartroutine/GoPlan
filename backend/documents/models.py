import uuid

from django.conf import settings
from django.db import models


class TripDocument(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    trip = models.ForeignKey("trips.Trip", on_delete=models.CASCADE, related_name="+")
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="+")
    activity = models.ForeignKey(
        "trips.TimelineActivity", null=True, on_delete=models.SET_NULL, related_name="+",
    )
    name = models.CharField(max_length=128)
    content_type = models.CharField(max_length=32)
    size = models.PositiveIntegerField()
    shared = models.BooleanField(default=False)
    version = models.PositiveIntegerField(default=1)
    created_at = models.DateTimeField(auto_now_add=True)


class DocumentChunk(models.Model):
    document = models.ForeignKey(TripDocument, on_delete=models.CASCADE, related_name="+")
    position = models.PositiveIntegerField()
    data = models.BinaryField()

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["document", "position"], name="unique_document_chunk"),
        ]
