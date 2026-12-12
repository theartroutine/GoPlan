from datetime import date

from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject

from test_helpers import create_completed_user
from trips.models import TimelineActivity, TripMember, TripRole
from trips.services import create_trip


def seed_documents(index, device):
    lead, guest = [
        create_completed_user(f"vault-{role}-{device}@example.test", "vault", f"VLT{index}{i}0")
        for i, role in enumerate(("lead", "guest"))
    ]
    trip = create_trip(captain=lead, name="Bay crossing", destination="Harbor",
                       start_date=date.today(), end_date=date.today())
    TripMember.objects.create(trip=trip, user=guest, role=TripRole.MEMBER)
    TimelineActivity.objects.create(
        trip=trip, section=trip.timeline_sections.get(), title="Ferry check-in",
        time_mode="ALL_DAY", system_type="TRANSPORTATION",
    )


def write_pdf(path):
    writer = PdfWriter()
    page = writer.add_blank_page(width=200, height=200)
    stream = DecodedStreamObject()
    stream.set_data(b" " * (8 << 20))
    page.replace_contents(stream)
    writer.write(path)
