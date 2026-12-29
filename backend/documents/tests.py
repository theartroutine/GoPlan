from datetime import date
from io import BytesIO
from unittest.mock import patch

from asgiref.sync import async_to_sync, sync_to_async
from django.core.files.uploadedfile import SimpleUploadedFile, TemporaryUploadedFile
from django.test import override_settings
from PIL import Image
from pypdf import PdfWriter
from rest_framework.exceptions import NotFound
from rest_framework.test import APITestCase

from accounts.tokens import AccessToken
from ai.agent.context import build_agent_context
from ai.agent.provider_context import provider_context
from documents.models import DocumentChunk, TripDocument
from documents.services import CHUNK_SIZE, get_owned_document, upload
from memories.models import TripPhoto
from memories.memory_video_services import MemoryVideoValidationError, select_auto_pick_photos
from test_helpers import create_completed_user
from trips.models import TimelineActivity, TripMember, TripRole, TripStatus
from trips.services import create_trip, leave_trip, remove_member, transfer_captaincy


def image(kind="PNG"):
    output = BytesIO()
    Image.new("RGB", (80, 60), "green").save(output, kind)
    return output.getvalue()


def pdf():
    output = BytesIO()
    writer = PdfWriter()
    writer.add_blank_page(width=100, height=200)
    writer.add_metadata({"/Fixture": "A" * (8 << 20)})
    writer.write(output)
    return output.getvalue()


async def read(response):
    return b"".join([part async for part in response.streaming_content])


class DocumentsTests(APITestCase):
    @classmethod
    def setUpTestData(cls):
        cls.captain, cls.owner, cls.outsider = [
            create_completed_user(f"vault{i}@example.test", "vault", f"VLT00{i}") for i in range(3)
        ]
        cls.trip, cls.other = [
            create_trip(captain=user, name="Ferry", destination="Bay",
                        start_date=date.today(), end_date=date.today()) for user in (cls.captain, cls.owner)
        ]
        cls.member = TripMember.objects.create(trip=cls.trip, user=cls.owner, role=TripRole.MEMBER)
        cls.activity = TimelineActivity.objects.create(
            trip=cls.trip, section=cls.trip.timeline_sections.get(), title="Check in",
            time_mode="ALL_DAY", system_type="TRANSPORTATION",
        )
        cls.root = f"/api/trips/{cls.trip.pk}"
        cls.url = cls.root + "/documents"

    def setUp(self):
        self.client.force_authenticate(self.owner)

    def upload(self, name="secret.png", data=None, mime="image/png", **fields):
        return self.client.post(self.url, {
            "file": SimpleUploadedFile(name, image() if data is None else data, mime), **fields,
        }, format="multipart")

    def save(self, **fields):
        response = self.upload(**fields)
        self.assertEqual(response.status_code, 201, response.data)
        self.detail = f"{self.url}/{response.data['id']}"
        self.original = self.detail + "/original"
        return response.data["id"]

    def share(self, shared, version=1):
        return self.client.patch(self.detail, {"expected_version": version, "shared": shared}, format="json")

    def delete(self, version=1):
        return self.client.delete(self.detail, {"expected_version": version}, format="json")

    def test_owner_only_despite_transfer_or_reference(self):
        pk = self.save(activity_id=self.activity.id)
        self.assertEqual(get_owned_document(trip_id=self.trip.id, actor=self.owner, document_id=pk).id, pk)
        self.client.force_authenticate(self.captain)
        self.assertEqual(self.client.get(self.url).data["documents"], [])
        self.assertEqual(self.client.get(self.original).status_code, 404)
        self.assertEqual(self.share(True).status_code, 404)
        transfer_captaincy(self.trip.id, self.captain, captain_membership_id=self.trip.memberships.get(
            user=self.captain).id, target_membership_id=self.member.id, trip_updated_at=self.trip.updated_at)
        self.client.force_authenticate(self.owner)
        self.assertEqual(self.share(True).status_code, 200)
        self.assertEqual(self.delete().status_code, 409)
        self.client.force_authenticate(self.captain)
        record, = self.client.get(self.url).data["documents"]
        self.assertFalse(record["is_owner"])
        self.assertEqual(record["activity_id"], self.activity.id)
        self.assertEqual(async_to_sync(read)(self.client.get(self.original)), image())
        self.assertEqual(self.delete(2).status_code, 404)
        with self.assertRaises(NotFound):
            get_owned_document(trip_id=self.trip.id, actor=self.captain, document_id=pk)
        self.client.force_authenticate(self.owner)
        self.assertEqual(self.share(False, 2).status_code, 200)
        self.assertEqual(self.share(True, 2).status_code, 409)
        self.client.force_authenticate(self.captain)
        self.assertEqual(self.client.get(self.original).status_code, 404)

    def test_revoked_reader_cannot_start_or_resume_a_read(self):
        self.save(shared=True)
        self.client.force_authenticate(None)
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {AccessToken.for_user(self.captain)}")
        pending = self.client.get(self.original)
        self.assertEqual(pending.status_code, 200)
        self.captain.auth_version += 1
        self.captain.save(update_fields=["auth_version"])
        self.assertEqual(async_to_sync(read)(pending), b"")
        self.assertEqual(self.client.get(self.original).status_code, 401)

    def test_denied_and_cross_trip(self):
        self.save(shared=True)
        other_url = self.original.replace(str(self.trip.pk), str(self.other.pk))
        self.assertEqual(self.client.get(other_url).status_code, 404)
        self.url = self.url.replace(str(self.trip.pk), str(self.other.pk))
        self.assertEqual(self.upload(activity_id=self.activity.id).status_code, 400)
        for actor, status in ((None, 401), (self.outsider, 404)):
            self.client.force_authenticate(actor)
            self.assertEqual(self.client.get(self.url).status_code, status)
            self.assertEqual(self.upload().status_code, status)
            self.assertEqual(self.client.get(self.original).status_code, status)

    def test_list_binds_offline_copies_to_one_membership(self):
        self.save(shared=True)
        self.client.force_authenticate(self.captain)
        self.assertEqual(self.client.get(self.url).data["viewer_id"], self.captain.pk)
        self.client.force_authenticate(self.owner)
        before = self.client.get(self.url)
        self.assertIn("no-store", before["Cache-Control"])
        self.assertEqual(before.data["membership_id"], self.member.pk)
        leave_trip(self.trip.id, self.owner)
        self.assertEqual(self.client.get(self.url).status_code, 404)
        rejoined = TripMember.objects.create(trip=self.trip, user=self.owner, role=TripRole.MEMBER)
        self.assertEqual(self.client.get(self.url).data["membership_id"], rejoined.pk)

    def test_departure_revokes_and_rejoin_does_not_restore_sharing(self):
        self.save(shared=True)
        leave_trip(self.trip.id, self.owner)
        self.assertEqual(self.client.get(self.original).status_code, 404)
        self.client.force_authenticate(self.captain)
        self.assertEqual(self.client.get(self.original).status_code, 404)
        TripMember.objects.create(trip=self.trip, user=self.owner, role=TripRole.MEMBER)
        self.assertEqual(self.client.get(self.original).status_code, 404)
        self.client.force_authenticate(self.owner)
        self.assertEqual(self.share(True).status_code, 409)
        self.assertEqual(self.share(True, 2).status_code, 200)
        remove_member(self.trip.id, self.owner.pk, self.captain)
        self.assertEqual(self.client.get(self.url).status_code, 404)
        self.assertEqual(self.delete(4).status_code, 404)
        self.assertFalse(TripDocument.objects.get().shared)

    def test_closed_trip_allows_privacy_actions_only(self):
        for status in (TripStatus.COMPLETED, TripStatus.CANCELLED):
            self.save(shared=True)
            self.trip.status = status
            self.trip.save()
            self.assertEqual(self.upload().status_code, 409)
            self.assertTrue(self.client.get(self.url).data["terminal"])
            self.assertEqual(async_to_sync(read)(self.client.get(self.original)), image())
            self.assertEqual(self.share(False).status_code, 200)
            self.assertEqual(self.share(True, 2).status_code, 409)
            self.assertEqual(self.delete(2).status_code, 204)
            self.assertFalse(DocumentChunk.objects.exists())
            self.assertEqual(self.client.get(self.original).status_code, 404)
            self.trip.status = TripStatus.PLANNING
            self.trip.save()

    def test_reject_mislabeled_and_oversized(self):
        for name, data, mime in [
            ("bad.pdf", b"%PDF-1.4\nnot a pdf\n%%EOF", "application/pdf"),
            ("bad.png", image("JPEG"), "image/png"), ("bad.pdf", image(), "image/png"),
            ("bad.jpg", b"\xff\xd8garbage", "image/jpeg"), ("bad.svg", b"<svg/>", "image/svg+xml"),
        ]:
            self.assertEqual(self.upload(name, data, mime).status_code, 400)
        self.assertEqual(self.upload(data=b"x" * ((10 << 20) + 1)).status_code, 413)
        self.assertFalse(TripDocument.objects.exists())

    def test_private_upload_and_removal_do_not_announce_or_delete_other_files(self):
        first = self.save()
        with self.captureOnCommitCallbacks() as callbacks:
            self.save()
            self.assertEqual(self.delete().status_code, 204)
        self.assertEqual(callbacks, [])
        self.assertEqual(DocumentChunk.objects.get().document_id, first)

    def test_multipart_share_opt_in_reaches_current_and_future_members_only_when_true(self):
        with self.captureOnCommitCallbacks() as callbacks:
            self.save(name="private.png")
            self.save(name="explicit.png", shared="false")
        self.assertEqual(callbacks, [])
        with self.captureOnCommitCallbacks() as callbacks:
            self.save(name="shared.png", shared="true", activity_id=self.activity.id)
        self.assertEqual(len(callbacks), 1)
        later = create_completed_user("vault-later@example.test", "vault", "VLT009")
        TripMember.objects.create(trip=self.trip, user=later, role=TripRole.MEMBER)
        for reader in (self.captain, later):
            self.client.force_authenticate(reader)
            record, = self.client.get(self.url).data["documents"]
            self.assertEqual((record["name"], record["shared"], record["is_owner"]), ("shared.png", True, False))
            self.assertEqual(async_to_sync(read)(self.client.get(self.original)), image())
        self.client.force_authenticate(self.owner)
        self.assertEqual(self.share(False).status_code, 200)
        self.client.force_authenticate(later)
        self.assertEqual(self.client.get(self.url).data["documents"], [])

    def test_upload_preserves_bytes_at_chunk_boundary(self):
        block = bytes(range(256)) * (CHUNK_SIZE // 256)
        for size in (CHUNK_SIZE - 1, CHUNK_SIZE, CHUNK_SIZE + 1):
            with self.subTest(size=size):
                data = (block + b"\x7f")[:size]
                with TemporaryUploadedFile("ticket.pdf", "application/pdf", size, None) as file:
                    file.write(data)
                    file.seek(0)
                    document = upload(self.trip.pk, self.owner, file=file)

                chunks = DocumentChunk.objects.filter(document_id=document["id"]).order_by("position")
                expected = [(0, data[:CHUNK_SIZE])]
                if size > CHUNK_SIZE:
                    expected.append((1, b"\x7f"))
                self.assertEqual(list(chunks.values_list("position", "data")), expected)

    def test_incomplete_upload_rolls_back_chunks_and_share(self):
        def interrupted_chunks(raise_error):
            yield b"x" * CHUNK_SIZE
            if raise_error:
                raise OSError("Failed to read the next chunk")

        for raise_error in (True, False):
            with self.subTest(raise_error=raise_error):
                file = SimpleUploadedFile("ticket.pdf", b"x" * (CHUNK_SIZE + 1), "application/pdf")
                with patch.object(file, "chunks", return_value=interrupted_chunks(raise_error)):
                    with self.captureOnCommitCallbacks() as callbacks, self.assertRaises(OSError):
                        upload(self.trip.pk, self.owner, file=file, shared=True)
                self.assertEqual(callbacks, [])
                self.assertFalse(TripDocument.objects.exists())
                self.assertFalse(DocumentChunk.objects.exists())

    def test_stream_original_and_recheck_access(self):
        data = pdf()
        self.save(name="ticket.pdf", data=data, mime="application/pdf", shared=True)
        self.assertGreater(DocumentChunk.objects.count(), 60)
        response = self.client.get(self.original)
        self.assertTrue(response.is_async)
        self.assertIn("no-store", response["Cache-Control"])
        self.assertEqual(response["Content-Disposition"], 'attachment; filename="ticket.pdf"')
        self.assertEqual(async_to_sync(read)(response), data)
        self.client.force_authenticate(self.captain)
        response = self.client.get(self.original)

        async def stop():
            stream = response.streaming_content
            self.assertEqual(await anext(stream), data[:CHUNK_SIZE])
            await sync_to_async(TripDocument.objects.update)(shared=False)
            self.assertLessEqual(len(b"".join([chunk async for chunk in stream])), 3 * CHUNK_SIZE)

        async_to_sync(stop)()

    @override_settings(DEBUG=True)
    def test_isolated_from_media_memories_and_provider(self):
        pk = self.save(name="secret\u202egpj.jpg", data=image("JPEG"), mime="image/jpeg",
                       activity_id=self.activity.id, shared=True)
        self.assertEqual(TripDocument.objects.get().name, "secretgpj.jpg")
        self.assertFalse(TripPhoto.objects.exists())
        with self.assertRaises(MemoryVideoValidationError):
            select_auto_pick_photos(trip_id=self.trip.id, actor=self.owner)
        self.assertEqual(self.client.post(self.root + "/photos/download", {"photo_ids": [pk]},
                                          format="json").status_code, 404)
        for path in (f"/api/media/files/{pk}", f"/media/{pk}", f"{self.root}/photos/{pk}/download"):
            self.assertEqual(self.client.get(path).status_code, 404)
        context = build_agent_context(trip=self.trip, actor=self.owner)
        for result in (context, provider_context(context, include_chat=False),
                       self.client.get(self.root + "/memories/create-options").data):
            self.assertNotIn("secretgpj", str(result))
            self.assertNotIn(str(pk), str(result))
        self.activity.delete()
        self.assertIsNone(TripDocument.objects.get().activity_id)
