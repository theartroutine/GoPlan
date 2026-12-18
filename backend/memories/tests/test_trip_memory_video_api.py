from __future__ import annotations

from tempfile import TemporaryDirectory
from time import time
from unittest.mock import patch
from uuid import uuid4

from django.core.cache import cache
from django.core.files.base import ContentFile
from django.db import connection
from django.test import override_settings
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework.test import APITestCase

from accounts.tokens import AccessToken
from memories.memory_video_services import get_memory_music_track
from memories.models import (
    TripMemoryVideo,
    TripMemoryVideoSourceMode,
    TripMemoryVideoStatus,
    TripPhoto,
)
from memories.serializers import TripMemoryVideoSerializer
from test_helpers import create_completed_user
from trips.models import MemberStatus, Trip, TripMember, TripRole, TripStatus

MUSIC_KEY = "life-of-riley"


def _auth(user):
    return {"HTTP_AUTHORIZATION": f"Bearer {AccessToken.for_user(user)}"}


def _make_trip(captain, *, status=TripStatus.PLANNING, name="Memory API Trip") -> Trip:
    trip = Trip.objects.create(
        created_by=captain,
        name=name,
        destination="Da Nang",
        start_date="2026-06-01",
        end_date="2026-06-05",
        status=status,
    )
    TripMember.objects.create(
        trip=trip,
        user=captain,
        role=TripRole.CAPTAIN,
        status=MemberStatus.ACTIVE,
    )
    return trip


def _add_member(trip: Trip, user, *, role=TripRole.MEMBER) -> TripMember:
    return TripMember.objects.create(
        trip=trip,
        user=user,
        role=role,
        status=MemberStatus.ACTIVE,
    )


def _make_photo(trip: Trip, uploader, *, index: int) -> TripPhoto:
    return TripPhoto.objects.create(
        trip=trip,
        uploaded_by=uploader,
        original_filename=f"photo-{index}.jpg",
        original_width=1200,
        original_height=900,
        thumbnail=f"trip-photos/{trip.id}/photo-{index}-thumb.webp",
        medium=f"trip-photos/{trip.id}/photo-{index}-medium.webp",
        thumbnail_width=480,
        thumbnail_height=360,
        medium_width=1200,
        medium_height=900,
    )


def _memories_url(trip_id) -> str:
    return f"/api/trips/{trip_id}/memories"


def _memory_detail_url(trip_id, memory_id) -> str:
    return f"/api/trips/{trip_id}/memories/{memory_id}"


def _share_link_url(trip_id, memory_id) -> str:
    return f"/api/trips/{trip_id}/memories/{memory_id}/share-link"


def _public_memory_url(slug: str) -> str:
    return f"/api/public/memories/{slug}"


def _status_url(trip_id) -> str:
    return f"/api/trips/{trip_id}/memories/status"


def _create_options_url(trip_id) -> str:
    return f"/api/trips/{trip_id}/memories/create-options"


class TripMemoryVideoAPITests(APITestCase):
    def setUp(self) -> None:
        self.tempdir = TemporaryDirectory()
        self.override = override_settings(
            MEDIA_ROOT=self.tempdir.name,
            PUBLIC_APP_BASE_URL="http://testserver",
            TRIP_MEMORY_MIN_PHOTOS=5,
            TRIP_MEMORY_MAX_PHOTOS=50,
            TRIP_MEMORY_AUTO_PICK_PHOTOS=20,
        )
        self.override.enable()
        self.captain = create_completed_user("api-memory-cap@example.com", "apimemorycap", "AMC001")
        self.member = create_completed_user("api-memory-mem@example.com", "apimemorymem", "AMM001")
        self.other_member = create_completed_user("api-memory-other@example.com", "apimemoryoth", "AMO001")
        self.outsider = create_completed_user("api-memory-outsider@example.com", "apimemoryout", "AMO999")
        self.trip = _make_trip(self.captain)
        _add_member(self.trip, self.member)
        _add_member(self.trip, self.other_member)

    def tearDown(self) -> None:
        self.override.disable()
        self.tempdir.cleanup()

    def _photos(self, count: int) -> list[TripPhoto]:
        return [_make_photo(self.trip, self.member, index=index) for index in range(count)]

    def _save_ready_files(self, memory: TripMemoryVideo) -> TripMemoryVideo:
        memory.video_file.save("video.mp4", ContentFile(b"video"), save=False)
        memory.poster_file.save("poster.webp", ContentFile(b"poster"), save=True)
        return memory

    def test_browsing_private_assets_does_not_throttle_trip_or_chat(self):
        photos = self._photos(70)
        for photo in photos:
            photo.thumbnail.save("thumb.webp", ContentFile(b"image"))
        memory = self._save_ready_files(TripMemoryVideo.objects.create(
            trip=self.trip,
            created_by=self.member,
            status=TripMemoryVideoStatus.READY,
            source_mode=TripMemoryVideoSourceMode.MANUAL,
            source_photo_ids=[],
            music_key=MUSIC_KEY,
        ))
        self.client.credentials(**_auth(self.member))
        base = f"/api/trips/{self.trip.id}"
        first = f"{base}/photos?page_size=35"
        page = self.client.get(first)
        self.assertEqual(page.status_code, 200)
        second = self.client.get(page.data["next"])
        self.assertEqual(second.status_code, 200)
        for result in (page, second, page):
            self.assertEqual(len(result.data["results"]), 35)
            for item in result.data["results"]:
                response = self.client.get(f"{base}/photos/{item['id']}/thumbnail")
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response["Cache-Control"], "private, no-store")
                self.assertTrue(b"".join(response.streaming_content))

        video = f"{base}/memories/{memory.id}/video"
        for _ in range(12):
            response = self.client.get(video, HTTP_RANGE="bytes=0-1")
            self.assertEqual(response.status_code, 206)
            self.assertEqual(response["Content-Range"], "bytes 0-1/5")
            self.assertTrue(b"".join(response.streaming_content))
        self.assertEqual(self.client.get(base).status_code, 200)
        self.assertEqual(self.client.get(f"{base}/chat/messages").status_code, 200)

    def test_private_media_enforces_burst_and_hourly_limits_separately(self):
        base = f"/api/trips/{self.trip.id}"
        missing_id = uuid4()
        self.client.credentials(**_auth(self.member))
        for scope, count, path in (
            ("trip_photo_burst", 180, f"photos/{missing_id}/thumbnail"),
            ("trip_photo_assets", 600, f"photos/{missing_id}/medium"),
            ("trip_memory_burst", 60, f"memories/{missing_id}/video"),
            ("trip_memory_assets", 600, f"memories/{missing_id}/poster"),
        ):
            with self.subTest(scope=scope):
                key = f"throttle_{scope}_{self.member.pk}"
                cache.set(key, [time()] * (count - 1))
                self.assertEqual(self.client.get(f"{base}/{path}").status_code, 404)
                response = self.client.get(f"{base}/{path}")
                self.assertEqual(response.status_code, 429)
                self.assertGreater(int(response["Retry-After"]), 0)
                cache.delete(key)
                self.assertEqual(self.client.get(base).status_code, 200)

        cache.set(f"throttle_user_{self.member.pk}", [time()] * 60)
        for path in (f"photos/{missing_id}/download", f"memories/{missing_id}/download"):
            self.assertEqual(self.client.get(f"{base}/{path}").status_code, 429)

    def test_member_lists_empty_memories(self):
        response = self.client.get(_memories_url(self.trip.id), **_auth(self.member))

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["results"], [])

    def test_non_member_gets_404_listing_memories(self):
        response = self.client.get(_memories_url(self.trip.id), **_auth(self.outsider))

        self.assertEqual(response.status_code, 404)
        self.assertEqual(response.data["error_code"], "TRIP_NOT_FOUND")

    def test_manual_create_returns_201_queued(self):
        photos = self._photos(5)

        response = self.client.post(
            _memories_url(self.trip.id),
            {
                "title": "Trip recap",
                "source_mode": "manual",
                "photo_ids": [str(photo.id) for photo in photos],
            },
            format="json",
            **_auth(self.member),
        )

        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.data["memory"]["status"], "queued")
        self.assertEqual(response.data["memory"]["source_photo_count"], 5)
        self.assertTrue(response.data["memory"]["music"]["key"])
        self.assertFalse(response.data["memory"]["can_download"])

    def test_memory_response_has_full_phase_one_shape(self):
        photos = self._photos(5)

        response = self.client.post(
            _memories_url(self.trip.id),
            {
                "title": "Shape recap",
                "source_mode": "manual",
                "photo_ids": [str(photo.id) for photo in photos],
            },
            format="json",
            **_auth(self.member),
        )

        self.assertEqual(response.status_code, 201)
        payload = response.data["memory"]
        self.assertEqual(
            set(payload.keys()),
            {
                "id",
                "trip_id",
                "title",
                "status",
                "source_mode",
                "source_photo_count",
                "music",
                "duration_seconds",
                "created_by",
                "can_manage",
                "can_rename",
                "can_retry",
                "can_delete",
                "can_enable_share",
                "can_download",
                "render_error",
                "share",
                "created_at",
                "updated_at",
            },
        )
        self.assertEqual(
            set(payload["music"].keys()),
            {"key", "title", "artist", "license", "license_url", "source_url"},
        )
        self.assertEqual(set(payload["created_by"].keys()), {"id", "display_name"})
        self.assertIsNone(payload["render_error"])
        self.assertEqual(set(payload["share"].keys()), {"enabled", "url"})
        self.assertEqual(payload["trip_id"], str(self.trip.id))
        self.assertEqual(payload["title"], "Shape recap")
        self.assertEqual(payload["created_by"]["id"], str(self.member.id))
        self.assertTrue(payload["can_manage"])

    def test_memory_serializer_uses_trip_id_without_loading_trip_relation(self):
        memory = TripMemoryVideo.objects.create(
            trip=self.trip,
            created_by=None,
            status=TripMemoryVideoStatus.READY,
            source_mode=TripMemoryVideoSourceMode.MANUAL,
            source_photo_ids=[],
            source_photo_count=5,
            music_key=MUSIC_KEY,
        )
        memory = TripMemoryVideo.objects.only(
            "id",
            "trip_id",
            "created_by_id",
            "created_by_display_name_snapshot",
            "title",
            "status",
            "source_mode",
            "source_photo_count",
            "music_key",
            "duration_seconds",
            "render_error_code",
            "render_error_message",
            "video_file",
            "share_enabled",
            "share_slug",
            "created_at",
            "updated_at",
        ).get(pk=memory.pk)
        # Views load the membership with its trip, which the action flags read.
        membership = TripMember.objects.select_related("trip").get(
            trip=self.trip, user=self.member,
        )

        with CaptureQueriesContext(connection) as captured:
            payload = TripMemoryVideoSerializer(
                memory,
                context={
                    "actor": self.member,
                    "membership": membership,
                    "public_base_url": "http://testserver",
                },
            ).data

        self.assertEqual(payload["trip_id"], str(self.trip.id))
        self.assertEqual(len(captured), 0)

    def test_ready_memory_response_sets_can_download_for_active_member(self):
        memory = self._save_ready_files(TripMemoryVideo.objects.create(
            trip=self.trip,
            created_by=self.member,
            status=TripMemoryVideoStatus.READY,
            source_mode=TripMemoryVideoSourceMode.MANUAL,
            source_photo_ids=[],
            source_photo_count=5,
            music_key=MUSIC_KEY,
        ))

        response = self.client.get(
            _memory_detail_url(self.trip.id, memory.id),
            **_auth(self.other_member),
        )

        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.data["memory"]["can_download"])
        self.assertFalse(response.data["memory"]["can_manage"])

    def test_ready_memory_without_stored_video_file_cannot_download(self):
        memory = TripMemoryVideo.objects.create(
            trip=self.trip,
            created_by=self.member,
            status=TripMemoryVideoStatus.READY,
            source_mode=TripMemoryVideoSourceMode.MANUAL,
            source_photo_ids=[],
            source_photo_count=5,
            music_key=MUSIC_KEY,
            video_file="trip-memory-videos/missing/video.mp4",
        )

        response = self.client.get(
            _memory_detail_url(self.trip.id, memory.id),
            **_auth(self.other_member),
        )

        self.assertEqual(response.status_code, 200)
        self.assertFalse(response.data["memory"]["can_download"])

    def test_auto_create_returns_201_queued_with_selected_count(self):
        self._photos(8)

        response = self.client.post(
            _memories_url(self.trip.id),
            {
                "title": "Auto recap",
                "source_mode": "auto",
            },
            format="json",
            **_auth(self.member),
        )

        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.data["memory"]["status"], "queued")
        self.assertEqual(response.data["memory"]["source_mode"], "auto")
        self.assertEqual(response.data["memory"]["source_photo_count"], 8)

    @patch("memories.memory_video_services.secrets.choice")
    def test_create_ignores_client_supplied_music_key_and_randomly_assigns_music(self, choice):
        selected_track = get_memory_music_track("carefree")
        self.assertIsNotNone(selected_track)
        choice.return_value = selected_track
        photos = self._photos(5)

        response = self.client.post(
            _memories_url(self.trip.id),
            {
                "title": "Client music ignored",
                "source_mode": "manual",
                "photo_ids": [str(photo.id) for photo in photos],
                "music_key": "unknown-track",
            },
            format="json",
            **_auth(self.member),
        )

        self.assertEqual(response.status_code, 201)
        choice.assert_called_once()
        self.assertEqual(response.data["memory"]["music"]["key"], "carefree")

    def test_serializer_validation_errors_return_memory_error_envelope(self):
        create_response = self.client.post(
            _memories_url(self.trip.id),
            {
                "title": "Missing source mode",
            },
            format="json",
            **_auth(self.member),
        )
        uuid_response = self.client.post(
            _memories_url(self.trip.id),
            {
                "title": "Invalid UUID",
                "source_mode": "manual",
                "photo_ids": ["not-a-uuid"],
            },
            format="json",
            **_auth(self.member),
        )
        memory = TripMemoryVideo.objects.create(
            trip=self.trip,
            created_by=self.member,
            source_mode=TripMemoryVideoSourceMode.MANUAL,
            source_photo_ids=[],
            music_key=MUSIC_KEY,
        )
        patch_response = self.client.patch(
            _memory_detail_url(self.trip.id, memory.id),
            {"title": "x" * 121},
            format="json",
            **_auth(self.member),
        )

        self.assertEqual(create_response.status_code, 400)
        self.assertEqual(set(create_response.data.keys()), {"detail", "error_code"})
        self.assertEqual(create_response.data["error_code"], "MEMORY_INVALID_SOURCE_MODE")
        self.assertEqual(uuid_response.status_code, 400)
        self.assertEqual(set(uuid_response.data.keys()), {"detail", "error_code"})
        self.assertEqual(uuid_response.data["error_code"], "MEMORY_INVALID_PHOTO_SELECTION")
        self.assertEqual(patch_response.status_code, 400)
        self.assertEqual(set(patch_response.data.keys()), {"detail", "error_code"})
        self.assertEqual(patch_response.data["error_code"], "MEMORY_INVALID_REQUEST")

    def test_cancelled_trip_rejects_create(self):
        self.trip.status = TripStatus.CANCELLED
        self.trip.save(update_fields=["status"])
        photos = self._photos(5)

        response = self.client.post(
            _memories_url(self.trip.id),
            {
                "title": "Cancelled recap",
                "source_mode": "manual",
                "photo_ids": [str(photo.id) for photo in photos],
            },
            format="json",
            **_auth(self.member),
        )

        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.data["error_code"], "TRIP_TERMINAL")

    def test_creator_and_captain_can_patch_title(self):
        memory = TripMemoryVideo.objects.create(
            trip=self.trip,
            created_by=self.member,
            source_mode=TripMemoryVideoSourceMode.MANUAL,
            source_photo_ids=[],
            music_key=MUSIC_KEY,
        )

        creator_response = self.client.patch(
            _memory_detail_url(self.trip.id, memory.id),
            {"title": "Creator title"},
            format="json",
            **_auth(self.member),
        )
        captain_response = self.client.patch(
            _memory_detail_url(self.trip.id, memory.id),
            {"title": "Captain title"},
            format="json",
            **_auth(self.captain),
        )

        self.assertEqual(creator_response.status_code, 200)
        self.assertEqual(creator_response.data["memory"]["title"], "Creator title")
        self.assertEqual(captain_response.status_code, 200)
        self.assertEqual(captain_response.data["memory"]["title"], "Captain title")

    def test_non_creator_member_cannot_patch_delete_or_share(self):
        memory = TripMemoryVideo.objects.create(
            trip=self.trip,
            created_by=self.member,
            source_mode=TripMemoryVideoSourceMode.MANUAL,
            source_photo_ids=[],
            music_key=MUSIC_KEY,
        )

        patch_response = self.client.patch(
            _memory_detail_url(self.trip.id, memory.id),
            {"title": "Blocked"},
            format="json",
            **_auth(self.other_member),
        )
        delete_response = self.client.delete(
            _memory_detail_url(self.trip.id, memory.id),
            **_auth(self.other_member),
        )
        share_response = self.client.post(
            _share_link_url(self.trip.id, memory.id),
            {},
            format="json",
            **_auth(self.other_member),
        )

        self.assertEqual(patch_response.status_code, 403)
        self.assertEqual(delete_response.status_code, 403)
        self.assertEqual(share_response.status_code, 403)
        self.assertEqual(patch_response.data["error_code"], "MEMORY_FORBIDDEN")
        self.assertEqual(delete_response.data["error_code"], "MEMORY_FORBIDDEN")
        self.assertEqual(share_response.data["error_code"], "MEMORY_FORBIDDEN")

    def test_queued_rendering_delete_returns_409_memory_delete_blocked(self):
        for video_status in [TripMemoryVideoStatus.QUEUED, TripMemoryVideoStatus.RENDERING]:
            memory = TripMemoryVideo.objects.create(
                trip=self.trip,
                created_by=self.member,
                status=video_status,
                source_mode=TripMemoryVideoSourceMode.MANUAL,
                source_photo_ids=[],
                music_key=MUSIC_KEY,
            )

            response = self.client.delete(
                _memory_detail_url(self.trip.id, memory.id),
                **_auth(self.member),
            )

            self.assertEqual(response.status_code, 409)
            self.assertEqual(response.data["error_code"], "MEMORY_DELETE_BLOCKED")

    def _shared_ready_memory(self, *, created_by, slug: str) -> TripMemoryVideo:
        memory = self._save_ready_files(TripMemoryVideo.objects.create(
            trip=self.trip,
            created_by=created_by,
            status=TripMemoryVideoStatus.READY,
            source_mode=TripMemoryVideoSourceMode.MANUAL,
            source_photo_ids=[],
            music_key=MUSIC_KEY,
        ))
        memory.share_enabled = True
        memory.share_slug = slug
        memory.share_created_at = timezone.now()
        memory.save(update_fields=["share_enabled", "share_slug", "share_created_at"])
        return memory

    def _assert_public_links_gone(self, slug: str) -> None:
        for url in (
            _public_memory_url(slug),
            f"{_public_memory_url(slug)}/poster",
            f"{_public_memory_url(slug)}/video",
        ):
            self.assertEqual(self.client.get(url).status_code, 404, url)

    def _memory_flags(self, memory: TripMemoryVideo, actor) -> dict:
        response = self.client.get(_memory_detail_url(self.trip.id, memory.id), **_auth(actor))
        self.assertEqual(response.status_code, 200)
        payload = response.data["memory"]
        return {key: value for key, value in payload.items() if key.startswith("can_")}

    def test_action_flags_follow_role_memory_status_and_trip_status(self):
        ready = self._shared_ready_memory(created_by=self.member, slug="flags-ready-share")
        private_ready = self._save_ready_files(TripMemoryVideo.objects.create(
            trip=self.trip, created_by=self.member, status=TripMemoryVideoStatus.READY,
            source_mode=TripMemoryVideoSourceMode.MANUAL, source_photo_ids=[], music_key=MUSIC_KEY,
        ))
        failed = TripMemoryVideo.objects.create(
            trip=self.trip, created_by=self.member, status=TripMemoryVideoStatus.FAILED,
            source_mode=TripMemoryVideoSourceMode.MANUAL, source_photo_ids=[], music_key=MUSIC_KEY,
            render_error_code="MEMORY_RENDER_FAILED", render_error_message="Render failed.",
        )
        rendering = TripMemoryVideo.objects.create(
            trip=self.trip, created_by=self.member, status=TripMemoryVideoStatus.RENDERING,
            source_mode=TripMemoryVideoSourceMode.MANUAL, source_photo_ids=[], music_key=MUSIC_KEY,
        )

        def expected(*, manage, change, memory):
            is_ready = memory.status == TripMemoryVideoStatus.READY
            is_failed = memory.status == TripMemoryVideoStatus.FAILED
            return {
                "can_manage": manage,
                "can_rename": change,
                "can_retry": change and is_failed,
                "can_delete": change and (is_ready or is_failed),
                "can_enable_share": change and is_ready,
                "can_download": is_ready,
            }

        for trip_status in (
            TripStatus.PLANNING,
            TripStatus.ONGOING,
            TripStatus.COMPLETED,
            TripStatus.CANCELLED,
        ):
            self.trip.status = trip_status
            self.trip.save(update_fields=["status"])
            open_trip = trip_status != TripStatus.CANCELLED
            for actor, manage in (
                (self.member, True),
                (self.captain, True),
                (self.other_member, False),
            ):
                for memory in (ready, private_ready, failed, rendering):
                    with self.subTest(
                        trip_status=trip_status, actor=actor.email, memory=memory.status,
                        shared=memory.share_enabled,
                    ):
                        self.assertEqual(
                            self._memory_flags(memory, actor),
                            expected(manage=manage, change=manage and open_trip, memory=memory),
                        )

    def test_list_and_status_reads_report_cancelled_trip_flags(self):
        memory = self._shared_ready_memory(created_by=self.member, slug="flags-list-share")
        self.trip.status = TripStatus.CANCELLED
        self.trip.save(update_fields=["status"])

        list_response = self.client.get(_memories_url(self.trip.id), **_auth(self.member))
        status_response = self.client.get(
            _status_url(self.trip.id), {"ids": str(memory.id)}, **_auth(self.captain),
        )

        self.assertEqual(list_response.status_code, 200)
        self.assertEqual(status_response.status_code, 200)
        for payload in (list_response.data["results"][0], status_response.data["results"][0]):
            self.assertTrue(payload["can_manage"])
            self.assertFalse(payload["can_rename"])
            self.assertFalse(payload["can_delete"])
            self.assertFalse(payload["can_enable_share"])
            self.assertTrue(payload["can_download"])

    def test_cancelled_trip_rejects_rename_and_retry_create(self):
        failed = TripMemoryVideo.objects.create(
            trip=self.trip, created_by=self.member, status=TripMemoryVideoStatus.FAILED,
            source_mode=TripMemoryVideoSourceMode.MANUAL, source_photo_ids=[], music_key=MUSIC_KEY,
        )
        photos = self._photos(5)
        self.trip.status = TripStatus.CANCELLED
        self.trip.save(update_fields=["status"])

        for actor in (self.member, self.captain):
            rename = self.client.patch(
                _memory_detail_url(self.trip.id, failed.id), {"title": "New"},
                format="json", **_auth(actor),
            )
            retry = self.client.post(
                _memories_url(self.trip.id),
                {"title": "Retry", "source_mode": "manual", "photo_ids": [str(p.id) for p in photos]},
                format="json", **_auth(actor),
            )
            self.assertEqual(rename.status_code, 409)
            self.assertEqual(rename.data["error_code"], "TRIP_TERMINAL")
            self.assertEqual(retry.status_code, 409)
            self.assertEqual(retry.data["error_code"], "TRIP_TERMINAL")
        self.assertEqual(TripMemoryVideo.objects.filter(trip=self.trip).count(), 1)

    def test_completed_trip_still_creates_memory(self):
        self.trip.status = TripStatus.COMPLETED
        self.trip.save(update_fields=["status"])
        photos = self._photos(5)

        response = self.client.post(
            _memories_url(self.trip.id),
            {"title": "After trip", "source_mode": "manual", "photo_ids": [str(p.id) for p in photos]},
            format="json", **_auth(self.member),
        )

        self.assertEqual(response.status_code, 201)
        self.assertTrue(response.data["memory"]["can_rename"])

    def test_cancelled_trip_rejects_delete_and_share_enable(self):
        memory = self._save_ready_files(TripMemoryVideo.objects.create(
            trip=self.trip,
            created_by=self.member,
            status=TripMemoryVideoStatus.READY,
            source_mode=TripMemoryVideoSourceMode.MANUAL,
            source_photo_ids=[],
            music_key=MUSIC_KEY,
        ))
        self.trip.status = TripStatus.CANCELLED
        self.trip.save(update_fields=["status"])

        delete_response = self.client.delete(
            _memory_detail_url(self.trip.id, memory.id),
            **_auth(self.member),
        )
        share_enable_response = self.client.post(
            _share_link_url(self.trip.id, memory.id),
            {},
            format="json",
            **_auth(self.member),
        )

        self.assertEqual(delete_response.status_code, 409)
        self.assertEqual(delete_response.data["error_code"], "TRIP_TERMINAL")
        self.assertEqual(share_enable_response.status_code, 409)
        self.assertEqual(share_enable_response.data["error_code"], "TRIP_TERMINAL")
        self.assertTrue(TripMemoryVideo.objects.filter(pk=memory.pk).exists())

    def test_cancelled_trip_allows_creator_and_captain_to_disable_share(self):
        creator_memory = self._shared_ready_memory(
            created_by=self.member, slug="cancelled-creator-share",
        )
        captain_memory = self._shared_ready_memory(
            created_by=self.member, slug="cancelled-captain-share",
        )
        self.assertEqual(
            self.client.get(_public_memory_url("cancelled-creator-share")).status_code, 200,
        )
        response = self.client.post(
            f"/api/trips/{self.trip.id}/cancel", {}, format="json", **_auth(self.captain),
        )
        self.assertEqual(response.status_code, 200)

        for memory, actor, slug in (
            (creator_memory, self.member, "cancelled-creator-share"),
            (captain_memory, self.captain, "cancelled-captain-share"),
        ):
            response = self.client.delete(
                _share_link_url(self.trip.id, memory.id),
                **_auth(actor),
            )
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.data["share"], {"enabled": False, "url": None})
            self._assert_public_links_gone(slug)
            memory.refresh_from_db()
            self.assertFalse(memory.share_enabled)
            self.assertIsNone(memory.share_slug)

        self.assertEqual(
            self.client.delete(
                _share_link_url(self.trip.id, creator_memory.id),
                **_auth(self.other_member),
            ).status_code,
            403,
        )

    def test_departure_revokes_departing_member_share_links(self):
        self.client.credentials()
        for depart in ("remove", "leave"):
            with self.subTest(depart=depart):
                departing = self.member if depart == "remove" else self.other_member
                slug = f"departing-{depart}-share"
                memory = self._shared_ready_memory(created_by=departing, slug=slug)
                kept = self._shared_ready_memory(
                    created_by=self.captain, slug=f"kept-{depart}-share",
                )
                self.assertEqual(self.client.get(_public_memory_url(slug)).status_code, 200)

                if depart == "remove":
                    response = self.client.delete(
                        f"/api/trips/{self.trip.id}/members/{departing.id}",
                        **_auth(self.captain),
                    )
                else:
                    response = self.client.post(
                        f"/api/trips/{self.trip.id}/leave", {}, format="json",
                        **_auth(departing),
                    )
                self.assertIn(response.status_code, (200, 204))

                self._assert_public_links_gone(slug)
                memory.refresh_from_db()
                self.assertFalse(memory.share_enabled)
                self.assertIsNone(memory.share_slug)
                self.assertIsNone(memory.share_created_at)
                self.assertEqual(
                    self.client.get(_public_memory_url(f"kept-{depart}-share")).status_code,
                    200,
                )

    def test_share_link_post_enables_share_and_returns_url(self):
        memory = self._save_ready_files(TripMemoryVideo.objects.create(
            trip=self.trip,
            created_by=self.member,
            status=TripMemoryVideoStatus.READY,
            source_mode=TripMemoryVideoSourceMode.MANUAL,
            source_photo_ids=[],
            music_key=MUSIC_KEY,
        ))

        response = self.client.post(
            _share_link_url(self.trip.id, memory.id),
            {},
            format="json",
            **_auth(self.member),
        )

        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.data["share"]["enabled"])
        self.assertTrue(response.data["share"]["url"].startswith("http://testserver/share/memories/"))
        memory.refresh_from_db()
        self.assertTrue(memory.share_enabled)
        self.assertTrue(memory.share_slug)
        self.assertIsNotNone(memory.share_created_at)

    def test_share_link_delete_disables_share(self):
        memory = TripMemoryVideo.objects.create(
            trip=self.trip,
            created_by=self.member,
            source_mode=TripMemoryVideoSourceMode.MANUAL,
            source_photo_ids=[],
            music_key=MUSIC_KEY,
            share_enabled=True,
            share_slug="existing-share-slug",
        )

        response = self.client.delete(
            _share_link_url(self.trip.id, memory.id),
            **_auth(self.member),
        )

        self.assertEqual(response.status_code, 200)
        self.assertFalse(response.data["share"]["enabled"])
        self.assertIsNone(response.data["share"]["url"])
        memory.refresh_from_db()
        self.assertFalse(memory.share_enabled)
        self.assertIsNone(memory.share_slug)
        self.assertIsNone(memory.share_created_at)

    def test_create_options_route_returns_photo_limits_only(self):
        response = self.client.get(_create_options_url(self.trip.id), **_auth(self.member))

        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response.data,
            {
                "photo_limits": {
                    "min": 5,
                    "max": 50,
                    "auto_pick": 20,
                },
            },
        )

    def test_status_route_returns_requested_memories_for_trip(self):
        ready = TripMemoryVideo.objects.create(
            trip=self.trip,
            created_by=self.member,
            title="Ready recap",
            status=TripMemoryVideoStatus.READY,
            source_mode=TripMemoryVideoSourceMode.MANUAL,
            source_photo_ids=[],
            source_photo_count=5,
            music_key=MUSIC_KEY,
        )
        rendering = TripMemoryVideo.objects.create(
            trip=self.trip,
            created_by=self.member,
            title="Rendering recap",
            status=TripMemoryVideoStatus.RENDERING,
            source_mode=TripMemoryVideoSourceMode.MANUAL,
            source_photo_ids=[],
            source_photo_count=5,
            music_key=MUSIC_KEY,
        )
        other_trip = _make_trip(self.outsider, name="Other Memory Trip")
        other_memory = TripMemoryVideo.objects.create(
            trip=other_trip,
            created_by=self.outsider,
            title="Other trip recap",
            status=TripMemoryVideoStatus.READY,
            source_mode=TripMemoryVideoSourceMode.MANUAL,
            source_photo_ids=[],
            source_photo_count=5,
            music_key=MUSIC_KEY,
        )

        response = self.client.get(
            _status_url(self.trip.id),
            {
                "ids": [str(ready.id), str(rendering.id), str(other_memory.id)],
            },
            **_auth(self.member),
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            [item["id"] for item in response.data["results"]],
            [str(rendering.id), str(ready.id)],
        )
        self.assertEqual(response.data["results"][0]["status"], "rendering")
        self.assertEqual(response.data["results"][1]["status"], "ready")

    def test_status_route_rejects_invalid_ids_and_too_many_ids(self):
        invalid_response = self.client.get(
            _status_url(self.trip.id),
            {"ids": ["not-a-uuid"]},
            **_auth(self.member),
        )
        too_many_response = self.client.get(
            _status_url(self.trip.id),
            {"ids": [str(self.member.id)] * 11},
            **_auth(self.member),
        )

        self.assertEqual(invalid_response.status_code, 400)
        self.assertEqual(invalid_response.data["error_code"], "MEMORY_INVALID_REQUEST")
        self.assertEqual(too_many_response.status_code, 400)
        self.assertEqual(too_many_response.data["error_code"], "MEMORY_INVALID_REQUEST")

    def test_status_route_rejects_non_member(self):
        memory = TripMemoryVideo.objects.create(
            trip=self.trip,
            created_by=self.member,
            status=TripMemoryVideoStatus.RENDERING,
            source_mode=TripMemoryVideoSourceMode.MANUAL,
            source_photo_ids=[],
            source_photo_count=5,
            music_key=MUSIC_KEY,
        )

        response = self.client.get(
            _status_url(self.trip.id),
            {"ids": [str(memory.id)]},
            **_auth(self.outsider),
        )

        self.assertEqual(response.status_code, 404)
        self.assertEqual(response.data["error_code"], "TRIP_NOT_FOUND")

    def test_failed_memory_reads_ignore_legacy_render_messages(self):
        memory = TripMemoryVideo.objects.create(
            trip=self.trip,
            created_by=self.member,
            status=TripMemoryVideoStatus.FAILED,
            source_mode=TripMemoryVideoSourceMode.MANUAL,
            source_photo_ids=[],
            source_photo_count=5,
            music_key=MUSIC_KEY,
            render_error_message="private-worker-detail",
        )

        for code, message in (
            ("MEMORY_SOURCE_UNAVAILABLE", "A photo or music track is unavailable. Try again later or choose different photos."),
            ("MEMORY_RENDER_FAILED", "We couldn't create the video. Try again later."),
            ("OLD_ERROR", "We couldn't create the video. Try again later."),
        ):
            with self.subTest(code=code):
                memory.render_error_code = code
                memory.save(update_fields=["render_error_code"])
                auth = _auth(self.member)
                listing = self.client.get(_memories_url(self.trip.id), **auth)
                detail = self.client.get(_memory_detail_url(self.trip.id, memory.id), **auth)
                statuses = self.client.get(_status_url(self.trip.id), {"ids": str(memory.id)}, **auth)
                for response in (listing, detail, statuses):
                    self.assertEqual(response.status_code, 200)
                for payload in (listing.data["results"][0], detail.data["memory"], statuses.data["results"][0]):
                    self.assertEqual(payload["render_error"], {"code": code, "message": message})
                memory.refresh_from_db()
                self.assertEqual(memory.render_error_message, "private-worker-detail")

    def test_share_link_post_rejects_not_ready_memory(self):
        memory = TripMemoryVideo.objects.create(
            trip=self.trip,
            created_by=self.member,
            status=TripMemoryVideoStatus.QUEUED,
            source_mode=TripMemoryVideoSourceMode.MANUAL,
            source_photo_ids=[],
            music_key=MUSIC_KEY,
        )

        response = self.client.post(
            _share_link_url(self.trip.id, memory.id),
            {},
            format="json",
            **_auth(self.member),
        )

        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.data["error_code"], "MEMORY_NOT_READY")
