from django.db import connection, transaction
from django.db.models import F, Q
from rest_framework.exceptions import APIException, NotFound, ValidationError

from documents.models import DocumentChunk, TripDocument
from realtime.trip_tabs import invalidate_trip_tab
from trips.models import MemberStatus, Trip, TripMember, TripStatus

CHUNK_SIZE = 128 * 1024
TERMINAL = (TripStatus.COMPLETED, TripStatus.CANCELLED)


class Conflict(APIException):
    status_code = 409
    default_detail = "The document changed. Refresh and try again."


def active_membership(trip_id, actor, *, lock=False):
    try:
        if lock:
            Trip.objects.select_for_update().get(pk=trip_id)
        return TripMember.objects.select_related("trip").get(
            trip_id=trip_id, user=actor, status=MemberStatus.ACTIVE,
            user__is_active=True, user__auth_version=actor.auth_version,
        )
    except (Trip.DoesNotExist, TripMember.DoesNotExist):
        raise NotFound() from None


def _visible(trip_id, actor):
    return TripDocument.objects.filter(
        Q(owner=actor) | Q(shared=True),
        trip_id=trip_id, trip__memberships__user=actor, trip__memberships__status=MemberStatus.ACTIVE,
        trip__memberships__user__is_active=True, trip__memberships__user__auth_version=actor.auth_version,
    )


def get_visible_document(*, trip_id, actor, document_id):
    try:
        return _visible(trip_id, actor).get(pk=document_id)
    except TripDocument.DoesNotExist:
        raise NotFound() from None


def get_owned_document(*, trip_id, actor, document_id):
    document = get_visible_document(trip_id=trip_id, actor=actor, document_id=document_id)
    if document.owner_id != actor.pk:
        raise NotFound()
    return document


def metadata(document, actor):
    return {
        "id": document.id, "name": document.name, "size": document.size,
        "content_type": document.content_type, "activity_id": document.activity_id,
        "shared": document.shared, "is_owner": document.owner_id == actor.pk, "version": document.version,
    }


def list_documents(trip_id, actor):
    membership = active_membership(trip_id, actor)
    trip = membership.trip
    activities = trip.timeline_activities.order_by("section__section_date", "position")
    return {
        "viewer_id": actor.pk, "membership_id": membership.pk,
        "documents": [metadata(doc, actor) for doc in _visible(trip_id, actor).order_by("-created_at")],
        "activities": list(activities.values("id", "title", date=F("section__section_date"))),
        "terminal": trip.status in TERMINAL,
    }


def _require_open(trip):
    if trip.status in TERMINAL:
        raise Conflict("This trip is closed. You can still stop sharing or remove your files.")


@transaction.atomic
def upload(trip_id, actor, *, file, activity_id=None, shared=False):
    trip = active_membership(trip_id, actor, lock=True).trip
    _require_open(trip)
    if activity_id and not trip.timeline_activities.filter(pk=activity_id).exists():
        raise ValidationError({"detail": "Choose an activity on this trip."})
    document = TripDocument.objects.create(
        trip=trip, owner=actor, shared=shared, activity_id=activity_id,
        name=file.name, content_type=file.content_type, size=file.size,
    )
    size = 0
    with connection.cursor() as cursor, connection.wrap_database_errors:
        with cursor.copy(
            "COPY documents_documentchunk (document_id, position, data) FROM STDIN (FORMAT BINARY)"
        ) as stream:
            # Binary COPY needs the exact column types even for small positions.
            stream.set_types(["uuid", "int4", "bytea"])
            for position, chunk in enumerate(file.chunks(CHUNK_SIZE)):
                stream.write_row((document.pk, position, chunk))
                size += len(chunk)
    if size != document.size:
        raise OSError("Incomplete document upload")
    if shared:
        invalidate_trip_tab(trip_id, "documents")
    return metadata(document, actor)


@transaction.atomic
def change(trip_id, actor, document_id, *, expected_version, shared=None):
    trip = active_membership(trip_id, actor, lock=True).trip
    document = get_owned_document(trip_id=trip_id, actor=actor, document_id=document_id)
    if document.version != expected_version:
        raise Conflict()
    if shared is None:
        if document.shared:
            invalidate_trip_tab(trip_id, "documents")
        document.delete()
        return None
    if shared:
        _require_open(trip)
    document.shared = shared
    document.version += 1
    document.save(update_fields=["shared", "version"])
    invalidate_trip_tab(trip_id, "documents")
    return metadata(document, actor)


def revoke_departing_shares(membership: TripMember):
    # The caller holds the trip lock and publishes the membership invalidation.
    TripDocument.objects.filter(
        trip_id=membership.trip_id, owner_id=membership.user_id,
    ).update(shared=False, version=F("version") + 1)


async def original_chunks(document, actor):
    # Fresh snapshots between batches also stop a slow download after revocation.
    allowed = _visible(document.trip_id, actor).filter(pk=document.pk)
    chunks = DocumentChunk.objects.filter(document__in=allowed).order_by("position").values_list("data", flat=True)
    for start in range(0, (document.size + CHUNK_SIZE - 1) // CHUNK_SIZE, 4):
        batch = [data async for data in chunks[start:start + 4]]
        if not batch:
            return
        for data in batch:
            yield bytes(data)
