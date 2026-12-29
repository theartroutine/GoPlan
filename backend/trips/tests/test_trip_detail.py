from datetime import datetime, timezone
from functools import partial
from unittest.mock import patch

from django.utils.timezone import override
from rest_framework.test import APITestCase
from test_helpers import auth_headers as _auth, create_completed_user, create_trip_with_captain
from trips.models import MemberStatus, TripMember, TripRole
from trips.services import get_trip_detail, transfer_captaincy


_make_trip = partial(create_trip_with_captain, name="T", destination="D")


def _detail_url(trip_id):
    return f"/api/trips/{trip_id}"


class TripDetailTests(APITestCase):

    def setUp(self):
        self.captain = create_completed_user("captain@example.com", "captain", "CAP001")
        self.member  = create_completed_user("member@example.com", "member", "MEM001")
        self.other   = create_completed_user("other@example.com", "other", "OTH001")
        self.trip = _make_trip(self.captain)
        TripMember.objects.create(trip=self.trip, user=self.member, role=TripRole.MEMBER, status=MemberStatus.ACTIVE)

    def test_detail_200_for_captain(self):
        res = self.client.get(_detail_url(self.trip.id), **_auth(self.captain))
        self.assertEqual(res.status_code, 200)
        self.assertIn("trip", res.data)
        self.assertIn("members", res.data)
        self.assertIn("my_membership", res.data)
        self.assertEqual(res.data["my_membership"]["role"], TripRole.CAPTAIN)

    def test_detail_200_for_member(self):
        res = self.client.get(_detail_url(self.trip.id), **_auth(self.member))
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data["my_membership"]["role"], TripRole.MEMBER)

    def test_roster_uses_two_queries_and_preserves_order_and_local_time(self):
        self.other.is_profile_completed = False
        self.other.identify_name = ""
        self.other.save()
        self.trip.memberships.create(user=self.other, role=TripRole.MEMBER)
        joined = datetime(2026, 6, 1, 20, 30, tzinfo=timezone.utc)
        self.trip.memberships.update(joined_at=joined)
        expected = self.trip.memberships.order_by("id").values_list("id", flat=True)
        self.client.force_authenticate(self.captain)
        with override("Asia/Tokyo"), self.assertNumQueries(2):
            res = self.client.get(_detail_url(self.trip.id))
        rows = res.json()["members"]
        self.assertEqual([row["membership_id"] for row in rows], [str(pk) for pk in expected])
        self.assertEqual([row["joined_at"] for row in rows], ["2026-06-02T05:30:00+09:00"] * 3)
        by_user = {row["user"]["id"]: row for row in rows}
        self.assertIsNone(by_user[str(self.other.id)]["user"]["identify_tag"])
        self.assertFalse(by_user[str(self.other.id)]["can_receive_captaincy"])
        self.assertTrue(by_user[str(self.member.id)]["can_receive_captaincy"])

    def test_roster_rechecks_the_reader_after_handoff_and_departure(self):
        initial = get_trip_detail(self.trip.pk, self.captain)
        transfer_captaincy(
            self.trip.pk, self.captain, captain_membership_id=initial[1].pk,
            target_membership_id=self.trip.memberships.get(user=self.member).pk,
            trip_updated_at=self.trip.updated_at,
        )
        self.client.force_authenticate(self.captain)
        with patch("trips.views.get_trip_detail", return_value=initial):
            res = self.client.get(_detail_url(self.trip.id))
            self.assertEqual(res.data["my_membership"]["role"], TripRole.MEMBER)
            self.assertFalse(any(row["can_receive_captaincy"] for row in res.data["members"]))
            self.trip.memberships.filter(user=self.captain).update(status=MemberStatus.LEFT)
            self.assertEqual(self.client.get(_detail_url(self.trip.id)).status_code, 404)

    def test_detail_404_for_non_member(self):
        res = self.client.get(_detail_url(self.trip.id), **_auth(self.other))
        self.assertEqual(res.status_code, 404)
        self.assertEqual(res.data["error_code"], "TRIP_NOT_FOUND")

    def test_detail_404_for_unknown_trip(self):
        import uuid
        res = self.client.get(f"/api/trips/{uuid.uuid4()}", **_auth(self.captain))
        self.assertEqual(res.status_code, 404)


# -------- Trip Member avatar_url --------

import io
from django.core.files.uploadedfile import SimpleUploadedFile
from PIL import Image as PILImage
from accounts.services import update_avatar


class TripMemberAvatarUrlTests(APITestCase):
    """Asserts trip detail member.user payload includes avatar_url."""

    def setUp(self):
        self.captain = create_completed_user("ava_cap@example.com", "avacap", "AVA001")
        self.member  = create_completed_user("ava_mem@example.com", "avamem", "AVA002")
        self.trip = _make_trip(self.captain)
        TripMember.objects.create(
            trip=self.trip,
            user=self.member,
            role=TripRole.MEMBER,
            status=MemberStatus.ACTIVE,
        )

    def test_member_payload_includes_avatar_url_null_by_default(self):
        res = self.client.get(_detail_url(self.trip.id), **_auth(self.captain))
        self.assertEqual(res.status_code, 200)
        member_payload = next(
            m for m in res.data["members"] if m["user"]["id"] == str(self.member.id)
        )
        self.assertIn("avatar_url", member_payload["user"])
        self.assertIsNone(member_payload["user"]["avatar_url"])

    def test_member_payload_includes_avatar_url_when_uploaded(self):
        buf = io.BytesIO()
        PILImage.new("RGB", (256, 256), "blue").save(buf, format="JPEG")
        update_avatar(
            self.member,
            SimpleUploadedFile("a.jpg", buf.getvalue(), content_type="image/jpeg"),
        )
        res = self.client.get(_detail_url(self.trip.id), **_auth(self.captain))
        member_payload = next(
            m for m in res.data["members"] if m["user"]["id"] == str(self.member.id)
        )
        self.assertTrue(member_payload["user"]["avatar_url"].startswith("/media/avatars/"))
