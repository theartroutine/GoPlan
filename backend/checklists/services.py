from django.db import transaction
from django.db.models import F
from django.utils import timezone

from realtime.trip_tabs import invalidate_trip_tab
from trips.models import MemberStatus, TripMember, TripRole, TripStatus
from trips.services.access import (
    _assert_not_terminal, _get_active_trip_membership_for_share, _get_active_trip_membership_for_update,
)
from trips.services.errors import TripPermissionError, TripServiceError

from .models import Task

MAX_TASKS = 200


class TaskNotFound(TripServiceError):
    error_code = "TASK_NOT_FOUND"


class TaskConflict(TripServiceError):
    error_code = "TASK_CONFLICT"


class InvalidAssignee(TripServiceError):
    error_code = "INVALID_ASSIGNEE"


def clear_assignments(membership):
    """Called within the leave/removal transaction while holding the trip lock."""
    Task.objects.filter(trip_id=membership.trip_id, assignee=membership).update(
        assignee=None, version=F("version") + 1,
    )


def _active(trip):
    return TripMember.objects.filter(trip=trip, status=MemberStatus.ACTIVE)


def _validate_assignee(trip, assignee_id):
    if assignee_id is not None and not _active(trip).filter(pk=assignee_id).exists():
        raise InvalidAssignee("Choose an active member of this trip.")


def _snapshot(trip, viewer):
    writable = trip.status in (TripStatus.PLANNING, TripStatus.ONGOING)
    return {
        "membership_id": viewer.id,
        "writable": writable,
        "can_manage": writable and viewer.role == TripRole.CAPTAIN,
        "members": [
            {"id": member_id, "name": name, "tag": f"{alias}#{code}" if alias and code else None}
            for member_id, name, alias, code in _active(trip).values_list(
                "id", "user__display_name", "user__identify_name", "user__identify_code",
            )
        ],
        "tasks": list(Task.objects.filter(trip=trip, deleted=False).values(
            "id", "version", "title", "assignee_id", "completed_at",
        )),
    }


@transaction.atomic
def read_checklist(trip_id, actor):
    # Members and tasks are separate queries. A shared lock keeps them consistent
    # with task writes without making concurrent readers wait for each other.
    return _snapshot(*_get_active_trip_membership_for_share(trip_id, actor))


@transaction.atomic
def create_task(trip_id, actor, *, request_id, title, assignee_id):
    trip, viewer = _get_active_trip_membership_for_update(trip_id, actor)
    _assert_not_terminal(trip)
    if viewer.role != TripRole.CAPTAIN:
        raise TripPermissionError("Only the captain can add tasks.")
    tasks = Task.objects.filter(trip=trip)
    existing = tasks.filter(request_id=request_id).first()
    if existing:
        if existing.deleted or existing.title != title or existing.assignee_id != assignee_id:
            raise TaskConflict("This request was already processed. Check the latest tasks.")
        return _snapshot(trip, viewer)
    _validate_assignee(trip, assignee_id)
    if tasks.filter(deleted=False).count() >= MAX_TASKS:
        raise TaskConflict(f"This trip already has {MAX_TASKS} tasks.")
    tasks.create(trip=trip, request_id=request_id, title=title, assignee_id=assignee_id)
    invalidate_trip_tab(trip.pk, "checklist")
    return _snapshot(trip, viewer)


@transaction.atomic
def change_task(trip_id, actor, task_id, *, version, delete=False, **changes):
    trip, viewer = _get_active_trip_membership_for_update(trip_id, actor)
    _assert_not_terminal(trip)
    try:
        task = Task.objects.get(trip=trip, pk=task_id, deleted=False)
    except Task.DoesNotExist:
        raise TaskNotFound("Task no longer available.")
    if viewer.role != TripRole.CAPTAIN and (
        delete or changes.keys() != {"done"} or task.assignee_id != viewer.id
    ):
        raise TripPermissionError("You can only change completion of tasks assigned to you.")
    if task.version != version:
        raise TaskConflict("This task changed. Check the latest version before trying again.")

    if delete:
        # Keep only a tombstone so a late POST retry cannot recreate the task.
        task.deleted = True
        task.title = ""
        task.assignee = task.completed_at = task.completed_by = None
    elif "done" in changes:
        if changes["done"] == (task.completed_at is not None):
            return _snapshot(trip, viewer)
        task.completed_at = timezone.now() if changes["done"] else None
        task.completed_by = actor if changes["done"] else None
    else:
        if "assignee_id" in changes:
            _validate_assignee(trip, changes["assignee_id"])
            task.assignee_id = changes["assignee_id"]
        task.title = changes.get("title", task.title)
    task.version += 1
    task.save()
    invalidate_trip_tab(trip.pk, "checklist")
    return _snapshot(trip, viewer)
