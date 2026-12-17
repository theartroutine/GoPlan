"""A captain with offline copies acts on a stale Members list."""

from datetime import date
from io import BytesIO

from django.core.files.uploadedfile import SimpleUploadedFile
from pypdf import PdfWriter

from documents.services import upload
from test_helpers import create_completed_user
from trips.models import TimelineActivity, TripMember, TripRole
from trips.services import create_trip


def seed_member_removal(index, device):
    lead, left, next_lead = [
        create_completed_user(
            f"roster-{role}-{device}@example.test", role, f"RST{index}{i}0", display_name=name,
        )
        for i, (role, name) in enumerate([
            ("lead", "Alex Lake"), ("left", "Sam Hill"), ("next", "Rowan Ng"),
        ])
    ]
    trip = create_trip(
        captain=lead, name="Lantern harbor", destination="Hoi An",
        start_date=date.today(), end_date=date.today(),
    )
    for user in (left, next_lead):
        TripMember.objects.create(trip=trip, user=user, role=TripRole.MEMBER)
    TimelineActivity.objects.create(
        trip=trip, section=trip.timeline_sections.get(), title="Lantern walk", time_mode="ALL_DAY",
    )
    pdf = BytesIO()
    writer = PdfWriter()
    writer.add_blank_page(width=200, height=200)
    writer.write(pdf)
    upload(
        trip.id, lead,
        file=SimpleUploadedFile("boarding.pdf", pdf.getvalue(), content_type="application/pdf"),
    )
