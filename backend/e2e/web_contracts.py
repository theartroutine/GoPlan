"""Deterministic inputs for the web clients' HTTP contract tests."""

from datetime import date

from memories.models import TripMemoryVideo, TripMemoryVideoSourceMode, TripMemoryVideoStatus
from test_helpers import create_completed_user
from trips.models import TripInvitation, TripMember, TripRole, TripStatus
from trips.services import create_trip


def seed_web_contracts():
    captain, member, other = [
        create_completed_user(
            f"contract-{role}@example.test", role, f"API00{i}", display_name=role.title(),
        )
        for i, role in enumerate(("captain", "member", "other"))
    ]

    def trip(name, *, owner=captain):
        return create_trip(
            captain=owner, name=name, destination="Hanoi", currency_code="USD",
            start_date=date(2030, 1, 1), end_date=date(2030, 1, 2),
        )

    # Cross the 20-row cursor boundary. Both filters must exclude newer rows.
    for index in range(21):
        trip(f"Lake & Hill {index}")
    cancelled = trip("Lake & Hill cancelled")
    cancelled.status = TripStatus.CANCELLED
    cancelled.save(update_fields=["status"])

    trip("Private invitation")
    # Separate users keep invitation cancellation within the per-user rate limit.
    host, crew, guest = [
        create_completed_user(
            f"contract-{role}@example.test", role, f"API01{i}", display_name=role.title(),
        )
        for i, role in enumerate(("host", "crew", "guest"))
    ]
    direct = trip("Direct invitation", owner=host)
    TripMember.objects.create(trip=direct, user=crew, role=TripRole.MEMBER)
    TripInvitation.objects.create(trip=direct, inviter=host, invitee=guest)
    # Photo uploads need an active trip that no other contract changes. Two
    # finished memories let the memory list cross a one-row page.
    photos = trip("Photo contracts", owner=guest)
    # A dedicated non-member stays clear of the busy accounts' per-user rate limit.
    create_completed_user("contract-outsider@example.test", "outsider", "API020", display_name="Outsider")
    for _ in range(2):
        TripMemoryVideo.objects.create(
            trip=photos, created_by=guest, status=TripMemoryVideoStatus.FAILED,
            source_mode=TripMemoryVideoSourceMode.MANUAL, music_key="life-of-riley",
        )
    # Retry key replays add writes, so they use another captain as well.
    trip("Retry keys", owner=crew)
    # Use a separate captain so the contracts fit the normal per-user rate limit.
    trip("Chat history", owner=other)
    trip("Expense retries", owner=member)
    for name in ("Group split", "Settlement", "Member proposal"):
        group = trip(name)
        for user in (member, other):
            TripMember.objects.create(trip=group, user=user, role=TripRole.MEMBER)
