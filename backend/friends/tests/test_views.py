from __future__ import annotations

import uuid
from datetime import timedelta
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.utils import timezone
from rest_framework.pagination import Cursor, CursorPagination
from rest_framework.test import APITestCase

from accounts.tokens import AccessToken
from friends.models import FriendRequest, FriendRequestStatus, Friendship
from friends.services import send_friend_request
from friends.views import FriendListPagination
from shared.utils.identity import canonical_pair
from test_helpers import create_completed_user

User = get_user_model()

SEND_REQUEST_URL = "/api/friends/requests"
INCOMING_URL = "/api/friends/requests/incoming"
OUTGOING_URL = "/api/friends/requests/outgoing"
FRIEND_LIST_URL = "/api/friends/"
SEARCH_URL = "/api/friends/search"


def _accept_url(fr_id):
    return f"/api/friends/requests/{fr_id}/accept"


def _decline_url(fr_id):
    return f"/api/friends/requests/{fr_id}/decline"


def _cancel_url(fr_id):
    return f"/api/friends/requests/{fr_id}/cancel"


def _remove_url(friendship_id):
    return f"/api/friends/{friendship_id}"


def _auth_header(user):
    token = AccessToken.for_user(user)
    return {"HTTP_AUTHORIZATION": f"Bearer {token}"}


class SendRequestTests(APITestCase):

    def setUp(self):
        self.alice = create_completed_user("alice@example.com", "alice", "ABC123")
        self.bob = create_completed_user("bob@example.com", "bob", "DEF456")

    def test_send_request_201(self):
        response = self.client.post(
            SEND_REQUEST_URL,
            {"identify_tag": "bob#DEF456"},
            format="json",
            **_auth_header(self.alice),
        )
        self.assertEqual(response.status_code, 201)
        self.assertIn("friend_request", response.data)
        self.assertEqual(response.data["friend_request"]["status"], "PENDING")

    def test_send_request_self_400(self):
        response = self.client.post(
            SEND_REQUEST_URL,
            {"identify_tag": "alice#ABC123"},
            format="json",
            **_auth_header(self.alice),
        )
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.data["error_code"], "SELF_REQUEST")

    def test_send_request_duplicate_409(self):
        self.client.post(
            SEND_REQUEST_URL,
            {"identify_tag": "bob#DEF456"},
            format="json",
            **_auth_header(self.alice),
        )
        response = self.client.post(
            SEND_REQUEST_URL,
            {"identify_tag": "bob#DEF456"},
            format="json",
            **_auth_header(self.alice),
        )
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.data["error_code"], "DUPLICATE_PENDING")

    def test_send_request_already_friends_409(self):
        fr = send_friend_request(self.alice, "bob#DEF456")
        from friends.services import accept_friend_request
        accept_friend_request(fr.id, self.bob)

        response = self.client.post(
            SEND_REQUEST_URL,
            {"identify_tag": "bob#DEF456"},
            format="json",
            **_auth_header(self.alice),
        )
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.data["error_code"], "ALREADY_FRIENDS")

    def test_send_request_malformed_tag_400(self):
        response = self.client.post(
            SEND_REQUEST_URL,
            {"identify_tag": "invalidtag"},
            format="json",
            **_auth_header(self.alice),
        )
        self.assertEqual(response.status_code, 400)

    def test_send_request_normalizes_identify_tag(self):
        response = self.client.post(
            SEND_REQUEST_URL,
            {"identify_tag": "  BoB # def456  "},
            format="json",
            **_auth_header(self.alice),
        )
        self.assertEqual(response.status_code, 201)
        self.assertEqual(
            response.data["friend_request"]["receiver"]["identify_tag"],
            "bob#DEF456",
        )


class RespondToRequestTests(APITestCase):

    def setUp(self):
        self.alice = create_completed_user("alice@example.com", "alice", "ABC123")
        self.bob = create_completed_user("bob@example.com", "bob", "DEF456")
        self.charlie = create_completed_user("charlie@example.com", "charlie", "GHI789")

    def test_accept_200(self):
        fr = send_friend_request(self.alice, "bob#DEF456")
        response = self.client.post(
            _accept_url(fr.id), **_auth_header(self.bob)
        )
        self.assertEqual(response.status_code, 200)
        self.assertIn("friendship", response.data)
        self.assertIn("friend_request_id", response.data)

    def test_accept_wrong_user_404(self):
        fr = send_friend_request(self.alice, "bob#DEF456")
        response = self.client.post(
            _accept_url(fr.id), **_auth_header(self.charlie)
        )
        self.assertEqual(response.status_code, 404)
        self.assertEqual(response.data["error_code"], "FRIEND_REQUEST_NOT_FOUND")

    def test_decline_200(self):
        fr = send_friend_request(self.alice, "bob#DEF456")
        response = self.client.post(
            _decline_url(fr.id), **_auth_header(self.bob)
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response.data["friend_request"]["status"], "DECLINED"
        )

    def test_cancel_200(self):
        fr = send_friend_request(self.alice, "bob#DEF456")
        response = self.client.post(
            _cancel_url(fr.id), **_auth_header(self.alice)
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response.data["friend_request"]["status"], "CANCELLED"
        )


class ListTests(APITestCase):

    def setUp(self):
        self.alice = create_completed_user("alice@example.com", "alice", "ABC123")
        self.bob = create_completed_user("bob@example.com", "bob", "DEF456")
        self.charlie = create_completed_user("charlie@example.com", "charlie", "GHI789")

    def test_incoming_list(self):
        send_friend_request(self.alice, "bob#DEF456")
        send_friend_request(self.charlie, "bob#DEF456")

        response = self.client.get(INCOMING_URL, **_auth_header(self.bob))
        self.assertEqual(response.status_code, 200)
        self.assertNotIn("count", response.data)
        self.assertIn("next", response.data)
        self.assertIn("previous", response.data)
        self.assertEqual(len(response.data["results"]), 2)

    def test_outgoing_list(self):
        send_friend_request(self.alice, "bob#DEF456")
        send_friend_request(self.alice, "charlie#GHI789")

        response = self.client.get(OUTGOING_URL, **_auth_header(self.alice))
        self.assertEqual(response.status_code, 200)
        self.assertNotIn("count", response.data)
        self.assertEqual(len(response.data["results"]), 2)

    def test_friend_list(self):
        fr = send_friend_request(self.alice, "bob#DEF456")
        from friends.services import accept_friend_request
        accept_friend_request(fr.id, self.bob)

        response = self.client.get(FRIEND_LIST_URL, **_auth_header(self.alice))
        self.assertEqual(response.status_code, 200)
        self.assertNotIn("count", response.data)
        self.assertEqual(len(response.data["results"]), 1)
        self.assertEqual(
            response.data["results"][0]["user"]["identify_tag"], "bob#DEF456"
        )

    def test_pages_load_only_selected_users_and_round_trip_tied_timestamps(self):
        peers = User.objects.bulk_create(
            [User(email=f"peer{i}@example.com") for i in range(62)]
        )
        friendships = []
        for peer in peers:
            low, high = canonical_pair(self.alice, peer)
            friendships.append(Friendship(user_low=low, user_high=high))
        Friendship.objects.bulk_create(friendships)
        incoming = FriendRequest.objects.bulk_create([
            FriendRequest(sender=peer, receiver=self.bob) for peer in peers
        ])
        outgoing = FriendRequest.objects.bulk_create([
            FriendRequest(sender=self.charlie, receiver=peer) for peer in peers
        ])
        now = timezone.now()
        Friendship.objects.update(created_at=now)
        FriendRequest.objects.update(created_at=now)
        FriendRequest.objects.create(
            sender=self.charlie, receiver=self.bob, status=FriendRequestStatus.DECLINED
        )

        for url, actor, rows, key in [
            (FRIEND_LIST_URL, self.alice, friendships, "friendship_id"),
            (INCOMING_URL, self.bob, incoming, "id"),
            (OUTGOING_URL, self.charlie, outgoing, "id"),
        ]:
            with self.subTest(url):
                self.client.force_authenticate(user=actor)
                expected = sorted((str(row.pk) for row in rows), reverse=True)
                with self.assertNumQueries(2) as queries:
                    first = self.client.get(url).data
                self.assertNotIn(User._meta.db_table, queries[0]["sql"])
                self.assertNotIn("password", queries[1]["sql"])
                self.assertNotIn(expected[20], queries[1]["sql"])
                self.assertEqual([row[key] for row in first["results"]], expected[:20])
                pages = [first]
                for start in range(20, len(expected), 20):
                    with self.assertNumQueries(2):
                        page = self.client.get(pages[-1]["next"]).data
                    self.assertEqual(
                        [row[key] for row in page["results"]], expected[start:start + 20]
                    )
                    pages.append(page)
                self.assertIsNone(pages[-1]["next"])
                for current, previous in zip(pages[1:], pages):
                    back = self.client.get(current["previous"]).data
                    self.assertEqual(back["results"], previous["results"])
                    again = self.client.get(back["next"]).data
                    self.assertEqual(again["results"], current["results"])

    def test_pending_requests_are_rechecked_without_skipping_the_next_tied_rows(self):
        peers = User.objects.bulk_create(
            [User(email=f"peer{i}@example.com") for i in range(24)]
        )
        requests = FriendRequest.objects.bulk_create([
            FriendRequest(sender=peer, receiver=self.bob) for peer in peers
        ])
        FriendRequest.objects.update(created_at=timezone.now())
        requests.sort(key=lambda row: row.pk, reverse=True)
        paginate = FriendListPagination.paginate_queryset

        def change_after_selection(*args, **kwargs):
            page = paginate(*args, **kwargs)
            # Remove the boundary row and two other now-ineligible profiles.
            FriendRequest.objects.filter(pk=requests[19].pk).update(
                status=FriendRequestStatus.CANCELLED
            )
            requests[18].sender.delete()
            FriendRequest.objects.filter(pk=requests[17].pk).update(receiver=self.alice)
            return page

        self.client.force_authenticate(user=self.bob)
        with patch.object(FriendListPagination, "paginate_queryset", change_after_selection):
            first = self.client.get(INCOMING_URL).data
        last = self.client.get(first["next"]).data
        self.assertIsNone(last["next"])
        self.assertEqual(
            [row["id"] for row in first["results"]], [str(r.pk) for r in requests[:17]]
        )
        self.assertEqual(
            [row["id"] for row in last["results"]], [str(r.pk) for r in requests[20:]]
        )
        self.assertEqual(self.client.get(last["previous"]).data["results"], first["results"])

    def test_legacy_cursor_offsets_and_invalid_positions(self):
        now = timezone.now()
        older = now - timedelta(days=1)
        newest = FriendRequest.objects.create(sender=self.alice, receiver=self.bob)
        FriendRequest.objects.filter(pk=newest.pk).update(created_at=now)
        peers = User.objects.bulk_create(
            [User(email=f"peer{i}@example.com") for i in range(22)]
        )
        tied = FriendRequest.objects.bulk_create([
            FriendRequest(sender=peer, receiver=self.bob) for peer in peers
        ])
        FriendRequest.objects.exclude(pk=newest.pk).update(created_at=older)
        expected = sorted((str(row.pk) for row in tied), reverse=True)
        legacy = CursorPagination()
        legacy.base_url = INCOMING_URL
        self.client.force_authenticate(user=self.bob)
        for cursor in (Cursor(20, False, None), Cursor(19, False, str(now))):
            page = self.client.get(legacy.encode_cursor(cursor)).data
            self.assertEqual([row["id"] for row in page["results"]], expected[19:])
            previous = self.client.get(page["previous"]).data
            self.assertEqual(
                [row["id"] for row in previous["results"]], [str(newest.pk), *expected[:19]]
            )
        for position in ("invalid", f"{now}|invalid"):
            url = legacy.encode_cursor(Cursor(0, False, position))
            self.assertEqual(self.client.get(url).status_code, 404)


class RemoveFriendTests(APITestCase):

    def setUp(self):
        self.alice = create_completed_user("alice@example.com", "alice", "ABC123")
        self.bob = create_completed_user("bob@example.com", "bob", "DEF456")
        self.charlie = create_completed_user("charlie@example.com", "charlie", "GHI789")

    def test_unfriend_204(self):
        fr = send_friend_request(self.alice, "bob#DEF456")
        from friends.services import accept_friend_request
        friendship = accept_friend_request(fr.id, self.bob)

        response = self.client.delete(
            _remove_url(friendship.id), **_auth_header(self.alice)
        )
        self.assertEqual(response.status_code, 204)
        self.assertEqual(Friendship.objects.count(), 0)

    def test_unfriend_wrong_user_404(self):
        fr = send_friend_request(self.alice, "bob#DEF456")
        from friends.services import accept_friend_request
        friendship = accept_friend_request(fr.id, self.bob)

        response = self.client.delete(
            _remove_url(friendship.id), **_auth_header(self.charlie)
        )
        self.assertEqual(response.status_code, 404)
        self.assertEqual(response.data["error_code"], "FRIENDSHIP_NOT_FOUND")


class SearchViewTests(APITestCase):

    def setUp(self):
        self.alice = create_completed_user("alice@example.com", "alice", "ABC123")
        self.bob = create_completed_user("bob@example.com", "bob", "DEF456")

    def test_search_found(self):
        response = self.client.get(
            f"{SEARCH_URL}?q=bob%23DEF456", **_auth_header(self.alice)
        )
        self.assertEqual(response.status_code, 200)
        self.assertIsNotNone(response.data["user"])
        self.assertEqual(response.data["user"]["identify_tag"], "bob#DEF456")

    def test_search_normalizes_query(self):
        response = self.client.get(
            f"{SEARCH_URL}?q=%20BoB%20%23%20def456%20",
            **_auth_header(self.alice),
        )
        self.assertEqual(response.status_code, 200)
        self.assertIsNotNone(response.data["user"])
        self.assertEqual(response.data["user"]["identify_tag"], "bob#DEF456")

    def test_search_not_found_returns_null(self):
        response = self.client.get(
            f"{SEARCH_URL}?q=nobody%23ZZZ999", **_auth_header(self.alice)
        )
        self.assertEqual(response.status_code, 200)
        self.assertIsNone(response.data["user"])

    def test_search_malformed_query_no_hash_400(self):
        response = self.client.get(
            f"{SEARCH_URL}?q=invalidquery", **_auth_header(self.alice)
        )
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.data["error_code"], "INVALID_SEARCH_QUERY")

    def test_search_malformed_short_name_400(self):
        """name part too short (< 3 chars) should return 400, not 200 null."""
        response = self.client.get(
            f"{SEARCH_URL}?q=ab%23ABC123", **_auth_header(self.alice)
        )
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.data["error_code"], "INVALID_SEARCH_QUERY")

    def test_search_malformed_short_code_400(self):
        """code part too short should return 400, not 200 null."""
        response = self.client.get(
            f"{SEARCH_URL}?q=name%2312", **_auth_header(self.alice)
        )
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.data["error_code"], "INVALID_SEARCH_QUERY")


class AuthPermissionTests(APITestCase):

    def test_requires_auth_401(self):
        response = self.client.get(FRIEND_LIST_URL)
        self.assertEqual(response.status_code, 401)

    def test_requires_profile_completed_403(self):
        user = User.objects.create_user(
            email="unfinished@example.com", password="testpass123!"
        )
        user.email_verified = True
        user.email_verified_at = timezone.now()
        user.save()

        response = self.client.get(FRIEND_LIST_URL, **_auth_header(user))
        self.assertEqual(response.status_code, 403)
        self.assertIn("Complete verification", response.data["detail"])


class InactiveTargetViewTests(APITestCase):
    """Deactivated accounts look exactly like unknown identify tags."""

    def setUp(self):
        self.alice = create_completed_user("alice@example.com", "alice", "ABC123")
        self.bob = create_completed_user("bob@example.com", "bob", "DEF456")
        self.carol = create_completed_user("carol@example.com", "carol", "GHI789")
        User.objects.filter(pk=self.carol.pk).update(is_active=False)

    def test_search_inactive_user_returns_null_like_unknown_tag(self):
        inactive = self.client.get(
            f"{SEARCH_URL}?q=carol%23GHI789", **_auth_header(self.alice)
        )
        unknown = self.client.get(
            f"{SEARCH_URL}?q=nobody%23ZZZ999", **_auth_header(self.alice)
        )
        self.assertEqual(inactive.status_code, 200)
        self.assertEqual(inactive.data, unknown.data)
        self.assertIsNone(inactive.data["user"])

    def test_send_request_to_inactive_user_matches_unknown_tag_404(self):
        inactive = self.client.post(
            SEND_REQUEST_URL,
            {"identify_tag": "carol#GHI789"},
            format="json",
            **_auth_header(self.alice),
        )
        unknown = self.client.post(
            SEND_REQUEST_URL,
            {"identify_tag": "nobody#ZZZ999"},
            format="json",
            **_auth_header(self.alice),
        )
        self.assertEqual(inactive.status_code, 404)
        self.assertEqual(inactive.data, unknown.data)
        self.assertEqual(inactive.data["error_code"], "USER_NOT_FOUND")
        self.assertFalse(FriendRequest.objects.filter(receiver=self.carol).exists())

    def test_active_user_still_found_and_requestable(self):
        search = self.client.get(
            f"{SEARCH_URL}?q=bob%23DEF456", **_auth_header(self.alice)
        )
        self.assertEqual(search.data["user"]["identify_tag"], "bob#DEF456")
        send = self.client.post(
            SEND_REQUEST_URL,
            {"identify_tag": "bob#DEF456"},
            format="json",
            **_auth_header(self.alice),
        )
        self.assertEqual(send.status_code, 201)
