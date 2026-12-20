from __future__ import annotations

from django.contrib.auth import get_user_model
from django.utils import timezone

from accounts.tokens import AccessToken
from trips.models import MemberStatus, Trip, TripMember, TripRole

User = get_user_model()

TRIP_DEFAULTS = {
    "name": "Test Trip",
    "destination": "Da Nang",
    "start_date": "2026-06-01",
    "end_date": "2026-06-05",
}


def create_verified_user(email="user@example.com", password="testpass123!", **extra_fields):
    user = User.objects.create_user(email=email, password=password)
    user.email_verified = True
    user.email_verified_at = timezone.now()

    for attr, value in extra_fields.items():
        setattr(user, attr, value)

    user.save()
    return user


def create_completed_user(
    email,
    identify_name,
    identify_code,
    password="testpass123!",
    *,
    first_name="Test",
    last_name="User",
    display_name="Test User",
    **extra_fields,
):
    user = create_verified_user(email=email, password=password)
    user.first_name = first_name
    user.last_name = last_name
    user.display_name = display_name
    user.identify_name = identify_name
    user.identify_code = identify_code
    user.is_profile_completed = True
    user.profile_completed_at = timezone.now()

    for attr, value in extra_fields.items():
        setattr(user, attr, value)

    user.save()
    return user


def auth_headers(user):
    return {"HTTP_AUTHORIZATION": f"Bearer {AccessToken.for_user(user)}"}


def create_bare_trip(created_by, **fields):
    """Create a trip row without any membership."""
    return Trip.objects.create(created_by=created_by, **{**TRIP_DEFAULTS, **fields})


def create_trip_with_captain(captain, **fields):
    """Create a trip whose creator is its single active captain."""
    trip = create_bare_trip(captain, **fields)
    TripMember.objects.create(trip=trip, user=captain, role=TripRole.CAPTAIN, status=MemberStatus.ACTIVE)
    return trip
