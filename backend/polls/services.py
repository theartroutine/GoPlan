from django.db import transaction
from django.db.models import Count, Q

from polls.models import Choice, Poll, Vote
from realtime.trip_tabs import invalidate_trip_tab
from trips.models import TripRole, TripStatus
from trips.services import TripPermissionError
from trips.services.access import (
    _assert_not_terminal,
    _get_active_trip_membership_for_update,
    _get_visible_trip_membership,
)


class PollConflict(Exception):
    error_code = "POLL_CONFLICT"


class PollNotFound(Exception):
    error_code = "POLL_NOT_FOUND"


class InvalidChoice(Exception):
    error_code = "INVALID_CHOICE"


def _snapshot(trip, member):
    # A single aggregate query keeps closure, counts and the viewer's vote consistent.
    rows = (
        Choice.objects.filter(poll__trip=trip)
        .values("poll_id", "poll__question", "poll__closed", "id", "label")
        .annotate(count=Count("votes"), mine=Count("votes", filter=Q(votes__user_id=member.user_id)))
        .order_by("-poll__created_at", "poll_id", "position")
    )
    polls = {}
    for row in rows:
        poll = polls.setdefault(row["poll_id"], {
            "id": row["poll_id"], "question": row["poll__question"], "closed": row["poll__closed"],
            "total": 0, "my_choice_id": None, "choices": [],
        })
        poll["choices"].append({"id": row["id"], "label": row["label"], "votes": row["count"]})
        poll["total"] += row["count"]
        if row["mine"]:
            poll["my_choice_id"] = row["id"]
    writable = trip.status in (TripStatus.PLANNING, TripStatus.ONGOING)
    return {
        "can_manage": writable and member.role == TripRole.CAPTAIN,
        "can_vote": writable,
        "polls": list(polls.values()),
    }


def list_polls(trip_id, actor):
    return _snapshot(*_get_visible_trip_membership(trip_id, actor))


def _writer(trip_id, actor, *, captain=False):
    # Membership changes and terminal transitions take the same trip lock first.
    trip, member = _get_active_trip_membership_for_update(trip_id, actor)
    _assert_not_terminal(trip)
    if captain and member.role != TripRole.CAPTAIN:
        raise TripPermissionError("Only the current captain can create or close polls.")
    return trip, member


@transaction.atomic
def create_poll(trip_id, actor, *, request_id, question, choices):
    trip, member = _writer(trip_id, actor, captain=True)
    polls = Poll.objects.filter(trip=trip)
    previous = polls.filter(request_id=request_id).first()
    if previous:
        labels = list(previous.choices.order_by("position").values_list("label", flat=True))
        if previous.question != question or labels != choices:
            raise PollConflict("This request already created a different poll. Refresh polls.")
    else:
        if polls.count() >= 30:
            raise PollConflict("This trip has reached the limit of 30 polls.")
        poll = Poll.objects.create(trip=trip, request_id=request_id, question=question)
        Choice.objects.bulk_create([
            Choice(poll=poll, position=index, label=label) for index, label in enumerate(choices)
        ])
        invalidate_trip_tab(trip.pk, "polls")
    return _snapshot(trip, member)


def _poll(trip, poll_id):
    try:
        return Poll.objects.get(trip=trip, pk=poll_id)
    except Poll.DoesNotExist:
        raise PollNotFound("Poll not found.")


@transaction.atomic
def vote(trip_id, actor, poll_id, *, choice_id):
    trip, member = _writer(trip_id, actor)
    poll = _poll(trip, poll_id)
    if poll.closed:
        raise PollConflict("Voting has closed.")
    if not poll.choices.filter(pk=choice_id).exists():
        raise InvalidChoice("Select a choice from this poll.")
    ballot, created = Vote.objects.get_or_create(poll=poll, user=actor, defaults={"choice_id": choice_id})
    if not created and ballot.choice_id == choice_id:
        return _snapshot(trip, member)
    if not created:
        ballot.choice_id = choice_id
        ballot.save(update_fields=["choice"])
    invalidate_trip_tab(trip.pk, "polls")
    return _snapshot(trip, member)


@transaction.atomic
def close_poll(trip_id, actor, poll_id):
    trip, member = _writer(trip_id, actor, captain=True)
    poll = _poll(trip, poll_id)
    if not poll.closed:
        poll.closed = True
        poll.save(update_fields=["closed"])
        invalidate_trip_tab(trip.pk, "polls")
    return _snapshot(trip, member)
