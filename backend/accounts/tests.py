from __future__ import annotations

import uuid
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.db import IntegrityError, transaction
from rest_framework import status
from rest_framework.test import APITestCase
from accounts.tokens import RefreshToken

from django.contrib.auth.tokens import default_token_generator
from django.utils.encoding import force_bytes
from django.utils.http import urlsafe_base64_encode

from django.core.cache import cache

from accounts.models import EmailVerificationToken
from accounts.services import generate_email_verification_token
from test_helpers import (
    create_completed_user as build_completed_user,
    create_verified_user as build_verified_user,
)

User = get_user_model()


class AuthAPITestCase(APITestCase):
    register_url = "/api/auth/register"
    login_url = "/api/auth/login"
    verify_email_url = "/api/auth/verify-email"
    resend_verification_url = "/api/auth/resend-verification"
    me_url = "/api/auth/me"
    profile_setup_url = "/api/auth/profile/setup"
    profile_name_url = "/api/auth/profile/name"
    password_reset_request_url = "/api/auth/password-reset/request"
    password_reset_confirm_url = "/api/auth/password-reset/confirm"
    refresh_url = "/api/auth/refresh"
    logout_url = "/api/auth/logout"

    def setUp(self) -> None:
        # Throttle counters live in the cache and persist across tests;
        # reset them so per-scope limits don't leak between test methods.
        cache.clear()

    @staticmethod
    def issue_tokens_for_user(user):
        refresh = RefreshToken.for_user(user)
        return {
            "access": str(refresh.access_token),
            "refresh": str(refresh),
        }

    def create_verified_user(self, email: str, password: str):
        return build_verified_user(email=email, password=password)

    def create_completed_user(self, email: str, password: str, identify_code: str = "ABC123"):
        return build_completed_user(
            email=email,
            password=password,
            identify_name="quangminh",
            identify_code=identify_code,
            first_name="Quang",
            last_name="Minh",
            display_name="Quang Minh",
        )

    def assert_user_identity_payload(self, payload, *, expected_email: str, expected_requires_setup: bool):
        self.assertIn("id", payload)
        self.assertEqual(payload["email"], expected_email)
        self.assertIn("first_name", payload)
        self.assertIn("last_name", payload)
        self.assertIn("display_name", payload)
        self.assertIn("identify_name", payload)
        self.assertIn("identify_code", payload)
        self.assertIn("identify_tag", payload)
        self.assertIn("is_profile_completed", payload)
        self.assertIn("email_verified", payload)
        self.assertEqual(payload["requires_profile_setup"], expected_requires_setup)
        uuid.UUID(payload["id"])

    def assert_invalid_reset_link_error(self, response):
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data["detail"], "Invalid or expired reset link.")
        self.assertEqual(response.data["error_code"], "INVALID_OR_EXPIRED_TOKEN")

    # -------- Register --------

    @patch("accounts.serializers.send_verification_email")
    def test_register_success_returns_generic_detail(self, mock_send):
        payload = {"email": "owner@example.com", "password": "StrongPass#2026"}
        response = self.client.post(self.register_url, payload, format="json")

        self.assertEqual(response.status_code, status.HTTP_202_ACCEPTED)
        self.assertEqual(User.objects.count(), 1)
        self.assertIn("detail", response.data)
        self.assertNotIn("email", response.data)
        self.assertNotIn("tokens", response.data)
        self.assertNotIn("user", response.data)

    @patch("accounts.serializers.send_verification_email")
    def test_register_creates_unverified_user(self, mock_send):
        payload = {"email": "owner@example.com", "password": "StrongPass#2026"}
        self.client.post(self.register_url, payload, format="json")

        user = User.objects.get(email="owner@example.com")
        self.assertFalse(user.email_verified)
        self.assertIsNone(user.email_verified_at)

    @patch("accounts.serializers.send_verification_email")
    def test_register_sends_verification_email(self, mock_send):
        payload = {"email": "owner@example.com", "password": "StrongPass#2026"}
        self.client.post(self.register_url, payload, format="json")

        mock_send.assert_called_once()
        called_user = mock_send.call_args[0][0]
        self.assertEqual(called_user.email, "owner@example.com")

    @patch("accounts.serializers.send_verification_email")
    def test_register_duplicate_email_matches_success_contract(self, mock_send):
        User.objects.create_user(email="owner@example.com", password="StrongPass#2026")
        duplicate_payload = {"email": "OWNER@EXAMPLE.COM", "password": "StrongPass#2026"}
        fresh_payload = {"email": "fresh@example.com", "password": "StrongPass#2026"}

        duplicate_response = self.client.post(self.register_url, duplicate_payload, format="json")
        fresh_response = self.client.post(self.register_url, fresh_payload, format="json")

        self.assertEqual(duplicate_response.status_code, status.HTTP_202_ACCEPTED)
        self.assertEqual(fresh_response.status_code, status.HTTP_202_ACCEPTED)
        self.assertEqual(duplicate_response.data, fresh_response.data)
        self.assertNotIn("email", duplicate_response.data)

    @patch("accounts.serializers.send_verification_email")
    def test_register_duplicate_unverified_email_resends_verification(self, mock_send):
        existing_user = User.objects.create_user(
            email="owner@example.com",
            password="StrongPass#2026",
        )
        payload = {"email": "OWNER@EXAMPLE.COM", "password": "StrongPass#2026"}

        response = self.client.post(self.register_url, payload, format="json")

        self.assertEqual(response.status_code, status.HTTP_202_ACCEPTED)
        mock_send.assert_called_once()
        self.assertEqual(mock_send.call_args.args[0].pk, existing_user.pk)

    @patch("accounts.serializers.send_account_exists_email")
    @patch("accounts.serializers.send_verification_email")
    def test_register_duplicate_verified_email_sends_account_exists_email(
        self, mock_send_verification, mock_send_account_exists
    ):
        existing_user = self.create_verified_user(
            email="owner@example.com", password="StrongPass#2026"
        )
        payload = {"email": "OWNER@EXAMPLE.COM", "password": "StrongPass#2026"}

        response = self.client.post(self.register_url, payload, format="json")

        self.assertEqual(response.status_code, status.HTTP_202_ACCEPTED)
        mock_send_account_exists.assert_called_once_with(existing_user)
        mock_send_verification.assert_not_called()

    @patch("accounts.serializers.send_account_exists_email")
    @patch("accounts.serializers.send_verification_email")
    def test_register_duplicate_staff_or_superuser_sends_no_email(
        self, mock_send_verification, mock_send_account_exists
    ):
        staff_user = User.objects.create_user(
            email="staff@example.com", password="StrongPass#2026"
        )
        staff_user.is_staff = True
        staff_user.save(update_fields=["is_staff"])
        superuser = User.objects.create_superuser(
            email="admin@example.com", password="StrongPass#2026"
        )

        for email in (staff_user.email, superuser.email):
            with self.subTest(email=email):
                payload = {"email": email, "password": "StrongPass#2026"}
                response = self.client.post(self.register_url, payload, format="json")

                self.assertEqual(response.status_code, status.HTTP_202_ACCEPTED)

        mock_send_account_exists.assert_not_called()
        mock_send_verification.assert_not_called()

    def test_send_account_exists_email_contains_login_and_reset_links(self):
        from django.core import mail

        from accounts.services import send_account_exists_email

        user = self.create_verified_user(
            email="owner@example.com", password="StrongPass#2026"
        )

        send_account_exists_email(user)

        self.assertEqual(len(mail.outbox), 1)
        message = mail.outbox[0]
        self.assertEqual(message.to, [user.email])
        self.assertIn("already have", message.subject + message.body)
        self.assertIn("/login", message.body)
        self.assertIn("/forgot-password", message.body)

    @patch("accounts.serializers.send_verification_email")
    def test_register_normalizes_email_to_lowercase(self, mock_send):
        payload = {"email": "Owner@Example.Com", "password": "StrongPass#2026"}
        response = self.client.post(self.register_url, payload, format="json")

        self.assertEqual(response.status_code, status.HTTP_202_ACCEPTED)
        self.assertEqual(User.objects.get().email, "owner@example.com")

    def test_register_rejects_weak_password(self):
        payload = {"email": "owner@example.com", "password": "12345678"}
        response = self.client.post(self.register_url, payload, format="json")

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("password", response.data)

    # -------- Login --------

    def test_login_success_with_verified_user(self):
        self.create_verified_user(email="owner@example.com", password="StrongPass#2026")
        payload = {"email": "owner@example.com", "password": "StrongPass#2026"}

        response = self.client.post(self.login_url, payload, format="json")

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assert_user_identity_payload(
            response.data["user"],
            expected_email=payload["email"],
            expected_requires_setup=True,
        )
        self.assertIn("access", response.data["tokens"])

    def test_login_success_with_completed_profile(self):
        self.create_completed_user(email="owner@example.com", password="StrongPass#2026")
        payload = {"email": "owner@example.com", "password": "StrongPass#2026"}

        response = self.client.post(self.login_url, payload, format="json")

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertFalse(response.data["user"]["requires_profile_setup"])
        self.assertTrue(response.data["user"]["is_profile_completed"])
        self.assertEqual(response.data["user"]["identify_tag"], "quangminh#ABC123")

    def test_login_rejects_unverified_email(self):
        User.objects.create_user(email="owner@example.com", password="StrongPass#2026")
        payload = {"email": "owner@example.com", "password": "StrongPass#2026"}

        response = self.client.post(self.login_url, payload, format="json")

        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(response.data["error_code"], "EMAIL_NOT_VERIFIED")

    def test_login_wrong_password_unverified_no_enumeration(self):
        User.objects.create_user(email="owner@example.com", password="StrongPass#2026")
        payload = {"email": "owner@example.com", "password": "WrongPass#2026"}

        response = self.client.post(self.login_url, payload, format="json")

        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)
        self.assertNotIn("error_code", response.data)

    def test_login_rejects_wrong_password(self):
        self.create_verified_user(email="owner@example.com", password="StrongPass#2026")
        payload = {"email": "owner@example.com", "password": "WrongPass#2026"}

        response = self.client.post(self.login_url, payload, format="json")

        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)

    def test_login_accepts_case_insensitive_email(self):
        self.create_verified_user(email="owner@example.com", password="StrongPass#2026")
        payload = {"email": "OWNER@EXAMPLE.COM", "password": "StrongPass#2026"}

        response = self.client.post(self.login_url, payload, format="json")

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["user"]["email"], "owner@example.com")

    def test_admin_login_bypasses_email_verification(self):
        admin_user = User.objects.create_superuser(email="admin@example.com", password="StrongPass#2026")
        self.assertFalse(admin_user.email_verified)
        payload = {"email": "admin@example.com", "password": "StrongPass#2026"}

        response = self.client.post(self.login_url, payload, format="json")

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertFalse(response.data["user"]["requires_profile_setup"])

    # -------- Verify Email --------

    def test_verify_email_success(self):
        user = User.objects.create_user(email="owner@example.com", password="StrongPass#2026")
        token = generate_email_verification_token(user)

        response = self.client.post(
            self.verify_email_url, {"token": token, "password": "StrongPass#2026"}, format="json"
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertIn("tokens", response.data)
        self.assertIn("user", response.data)
        self.assertTrue(response.data["user"]["email_verified"])

        user.refresh_from_db()
        self.assertTrue(user.email_verified)
        self.assertIsNotNone(user.email_verified_at)

    def test_verify_email_expired_token(self):
        user = User.objects.create_user(email="owner@example.com", password="StrongPass#2026")
        token = generate_email_verification_token(user)

        with patch("accounts.services.settings.EMAIL_VERIFICATION_MAX_AGE_SECONDS", 0):
            response = self.client.post(
                self.verify_email_url, {"token": token, "password": "StrongPass#2026"}, format="json"
            )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data["error_code"], "INVALID_OR_EXPIRED_TOKEN")

    def test_verify_email_invalid_token(self):
        response = self.client.post(
            self.verify_email_url, {"token": "garbage-token", "password": "StrongPass#2026"}, format="json"
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data["error_code"], "INVALID_OR_EXPIRED_TOKEN")

    def test_verify_email_token_is_single_use(self):
        user = User.objects.create_user(email="owner@example.com", password="StrongPass#2026")
        token = generate_email_verification_token(user)

        payload = {"token": token, "password": "StrongPass#2026"}
        response1 = self.client.post(self.verify_email_url, payload, format="json")
        response2 = self.client.post(self.verify_email_url, payload, format="json")

        self.assertEqual(response1.status_code, status.HTTP_200_OK)
        self.assertEqual(response2.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response2.data["error_code"], "INVALID_OR_EXPIRED_TOKEN")
        self.assertTrue(
            EmailVerificationToken.objects.filter(user=user, used_at__isnull=False).exists()
        )

    def test_verify_email_missing_token(self):
        response = self.client.post(self.verify_email_url, {}, format="json")

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data["error_code"], "INVALID_OR_EXPIRED_TOKEN")

    def test_verify_email_requires_password(self):
        user = User.objects.create_user(email="owner@example.com", password="StrongPass#2026")
        token = generate_email_verification_token(user)

        response = self.client.post(self.verify_email_url, {"token": token}, format="json")

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data["error_code"], "PASSWORD_REQUIRED")
        user.refresh_from_db()
        self.assertFalse(user.email_verified)
        self.assertFalse(EmailVerificationToken.objects.filter(user=user, used_at__isnull=False).exists())

    def test_verify_email_wrong_password_keeps_link_usable(self):
        user = User.objects.create_user(email="owner@example.com", password="StrongPass#2026")
        token = generate_email_verification_token(user)

        wrong = self.client.post(
            self.verify_email_url, {"token": token, "password": "WrongPass#2026"}, format="json"
        )
        right = self.client.post(
            self.verify_email_url, {"token": token, "password": "StrongPass#2026"}, format="json"
        )

        self.assertEqual(wrong.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(wrong.data["error_code"], "VERIFICATION_PASSWORD_MISMATCH")
        self.assertNotIn("tokens", wrong.data)
        self.assertEqual(right.status_code, status.HTTP_200_OK)

    @patch("accounts.serializers.send_verification_email")
    def test_earlier_unverified_sign_up_cannot_keep_the_account(self, mock_send):
        # Someone who never controlled the inbox registers the address first.
        self.client.post(
            self.register_url, {"email": "owner@example.com", "password": "Squatter#2026"}, format="json"
        )
        squatter_token = generate_email_verification_token(User.objects.get(email="owner@example.com"))
        # The inbox owner signs up later with their own password.
        response = self.client.post(
            self.register_url, {"email": "owner@example.com", "password": "OwnerPass#2026"}, format="json"
        )
        self.assertEqual(response.status_code, status.HTTP_202_ACCEPTED)
        owner = User.objects.get(email="owner@example.com")
        owner_token = generate_email_verification_token(owner)

        # Either link verifies only with the owner's password.
        rejected = self.client.post(
            self.verify_email_url, {"token": owner_token, "password": "Squatter#2026"}, format="json"
        )
        self.assertEqual(rejected.data["error_code"], "VERIFICATION_PASSWORD_MISMATCH")
        verified = self.client.post(
            self.verify_email_url, {"token": squatter_token, "password": "OwnerPass#2026"}, format="json"
        )
        self.assertEqual(verified.status_code, status.HTTP_200_OK)

        squatter_login = self.client.post(
            self.login_url, {"email": "owner@example.com", "password": "Squatter#2026"}, format="json"
        )
        owner_login = self.client.post(
            self.login_url, {"email": "owner@example.com", "password": "OwnerPass#2026"}, format="json"
        )
        self.assertEqual(squatter_login.status_code, status.HTTP_401_UNAUTHORIZED)
        self.assertEqual(owner_login.status_code, status.HTTP_200_OK)

    @patch("accounts.serializers.send_verification_email")
    def test_later_sign_up_cannot_verify_with_someone_elses_link(self, mock_send):
        self.client.post(
            self.register_url, {"email": "owner@example.com", "password": "OwnerPass#2026"}, format="json"
        )
        owner_token = generate_email_verification_token(User.objects.get(email="owner@example.com"))
        # A later sign-up replaces the password, so the owner's link stops working
        # with the owner's password instead of handing the account to the newcomer.
        self.client.post(
            self.register_url, {"email": "owner@example.com", "password": "Squatter#2026"}, format="json"
        )

        response = self.client.post(
            self.verify_email_url, {"token": owner_token, "password": "OwnerPass#2026"}, format="json"
        )

        self.assertEqual(response.data["error_code"], "VERIFICATION_PASSWORD_MISMATCH")
        self.assertFalse(User.objects.get(email="owner@example.com").email_verified)

    @patch("accounts.serializers.send_account_exists_email")
    def test_duplicate_sign_up_never_changes_a_verified_password(self, mock_send):
        self.create_verified_user("owner@example.com", "OwnerPass#2026")

        self.client.post(
            self.register_url, {"email": "owner@example.com", "password": "Squatter#2026"}, format="json"
        )

        self.assertTrue(User.objects.get(email="owner@example.com").check_password("OwnerPass#2026"))

    # -------- Resend Verification --------

    @patch("accounts.serializers.send_verification_email")
    def test_resend_verification_success(self, mock_send):
        User.objects.create_user(email="owner@example.com", password="StrongPass#2026")

        response = self.client.post(
            self.resend_verification_url, {"email": "owner@example.com"}, format="json"
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        mock_send.assert_called_once()

    @patch("accounts.serializers.send_verification_email")
    def test_resend_nonexistent_email_returns_success(self, mock_send):
        response = self.client.post(
            self.resend_verification_url, {"email": "nobody@example.com"}, format="json"
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        mock_send.assert_not_called()

    @patch("accounts.serializers.send_verification_email")
    def test_resend_already_verified_returns_success_no_email(self, mock_send):
        self.create_verified_user(email="owner@example.com", password="StrongPass#2026")

        response = self.client.post(
            self.resend_verification_url, {"email": "owner@example.com"}, format="json"
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        mock_send.assert_not_called()

    # -------- Me --------

    def test_me_requires_access_token(self):
        response = self.client.get(self.me_url, format="json")

        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)

    def test_me_success_returns_identity_payload(self):
        user = self.create_verified_user(email="owner@example.com", password="StrongPass#2026")
        tokens = self.issue_tokens_for_user(user)
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {tokens['access']}")

        response = self.client.get(self.me_url, format="json")

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assert_user_identity_payload(
            response.data["user"],
            expected_email=user.email,
            expected_requires_setup=True,
        )

    def test_me_rejects_refresh_token_in_auth_header(self):
        user = self.create_verified_user(email="owner@example.com", password="StrongPass#2026")
        tokens = self.issue_tokens_for_user(user)
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {tokens['refresh']}")

        response = self.client.get(self.me_url, format="json")

        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)

    # -------- Profile Setup --------

    def test_profile_setup_success(self):
        user = self.create_verified_user(email="owner@example.com", password="StrongPass#2026")
        tokens = self.issue_tokens_for_user(user)
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {tokens['access']}")

        response = self.client.post(
            self.profile_setup_url,
            {"first_name": " Quang ", "last_name": " Minh ", "identify_name": "QuangMinh"},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["user"]["display_name"], "Quang Minh")
        self.assertEqual(response.data["user"]["identify_name"], "quangminh")
        self.assertRegex(response.data["user"]["identify_code"], r"^[A-Z0-9]{6}$")
        self.assertEqual(
            response.data["user"]["identify_tag"],
            f"quangminh#{response.data['user']['identify_code']}",
        )
        self.assertFalse(response.data["user"]["requires_profile_setup"])

        user.refresh_from_db()
        self.assertTrue(user.is_profile_completed)
        self.assertEqual(user.display_name, "Quang Minh")
        self.assertIsNotNone(user.profile_completed_at)

    def test_profile_setup_rejects_invalid_identify_name(self):
        user = self.create_verified_user(email="owner@example.com", password="StrongPass#2026")
        tokens = self.issue_tokens_for_user(user)
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {tokens['access']}")

        response = self.client.post(
            self.profile_setup_url,
            {"first_name": "Quang", "last_name": "Minh", "identify_name": "quang_123"},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data["error_code"], "INVALID_IDENTIFY_NAME")
        self.assertIn("detail", response.data)

    def test_profile_setup_rejects_invalid_human_name(self):
        user = self.create_verified_user(email="owner@example.com", password="StrongPass#2026")
        tokens = self.issue_tokens_for_user(user)
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {tokens['access']}")

        response = self.client.post(
            self.profile_setup_url,
            {"first_name": "Quang123", "last_name": "Minh", "identify_name": "quangminh"},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data["error_code"], "INVALID_FIRST_NAME")
        self.assertEqual(
            response.data["detail"],
            "First name contains invalid characters.",
        )
        self.assertIn("detail", response.data)

    def test_profile_setup_rejects_first_name_with_spaces(self):
        user = self.create_verified_user(email="owner@example.com", password="StrongPass#2026")
        tokens = self.issue_tokens_for_user(user)
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {tokens['access']}")

        response = self.client.post(
            self.profile_setup_url,
            {"first_name": "Quang Minh", "last_name": "Pham", "identify_name": "quangminh"},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data["error_code"], "INVALID_FIRST_NAME")
        self.assertEqual(
            response.data["detail"],
            "First name must be a single word (no spaces).",
        )

    def test_profile_setup_rejects_last_name_with_spaces(self):
        user = self.create_verified_user(email="owner@example.com", password="StrongPass#2026")
        tokens = self.issue_tokens_for_user(user)
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {tokens['access']}")

        response = self.client.post(
            self.profile_setup_url,
            {"first_name": "Quang", "last_name": "Minh Quang", "identify_name": "quangminh"},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data["error_code"], "INVALID_LAST_NAME")
        self.assertEqual(
            response.data["detail"],
            "Last name must be a single word (no spaces).",
        )

    def test_profile_setup_accepts_hyphenated_name(self):
        user = self.create_verified_user(email="owner@example.com", password="StrongPass#2026")
        tokens = self.issue_tokens_for_user(user)
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {tokens['access']}")

        response = self.client.post(
            self.profile_setup_url,
            {"first_name": "Jean-Pierre", "last_name": "Dupont", "identify_name": "jeanpierre"},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["user"]["display_name"], "Jean-Pierre Dupont")

    def test_profile_setup_accepts_apostrophe_name(self):
        user = self.create_verified_user(email="owner@example.com", password="StrongPass#2026")
        tokens = self.issue_tokens_for_user(user)
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {tokens['access']}")

        response = self.client.post(
            self.profile_setup_url,
            {"first_name": "O'Brien", "last_name": "Smith", "identify_name": "obrien"},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["user"]["display_name"], "O'Brien Smith")

    def test_profile_setup_rejects_when_already_completed(self):
        user = self.create_completed_user(email="owner@example.com", password="StrongPass#2026")
        tokens = self.issue_tokens_for_user(user)
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {tokens['access']}")

        response = self.client.post(
            self.profile_setup_url,
            {"first_name": "Quang", "last_name": "Minh", "identify_name": "newname"},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(response.data["error_code"], "PROFILE_ALREADY_COMPLETED")

    def test_profile_setup_retries_identify_code_collision(self):
        self.create_completed_user(email="existing@example.com", password="StrongPass#2026", identify_code="AAAAAA")
        user = self.create_verified_user(email="owner@example.com", password="StrongPass#2026")
        tokens = self.issue_tokens_for_user(user)
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {tokens['access']}")

        with patch("accounts.services.generate_identify_code", side_effect=["AAAAAA", "BBBBBB"]):
            response = self.client.post(
                self.profile_setup_url,
                {"first_name": "Quang", "last_name": "Minh", "identify_name": "quangminh"},
                format="json",
            )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["user"]["identify_code"], "BBBBBB")

    def test_user_allows_duplicate_identify_name_with_different_identify_codes(self):
        first_user = self.create_completed_user(
            email="first@example.com",
            password="StrongPass#2026",
            identify_code="ABC123",
        )
        second_user = self.create_completed_user(
            email="second@example.com",
            password="StrongPass#2026",
            identify_code="DEF456",
        )

        self.assertEqual(first_user.identify_name, "quangminh")
        self.assertEqual(second_user.identify_name, "quangminh")
        self.assertEqual(User.objects.filter(identify_name="quangminh").count(), 2)

    def test_user_rejects_duplicate_identify_code_even_with_different_identify_names(self):
        self.create_completed_user(
            email="first@example.com",
            password="StrongPass#2026",
            identify_code="ABC123",
        )

        with self.assertRaises(IntegrityError):
            with transaction.atomic():
                build_completed_user(
                    email="second@example.com",
                    password="StrongPass#2026",
                    identify_name="anhnhi",
                    identify_code="ABC123",
                    first_name="Anh",
                    last_name="Nhi",
                    display_name="Anh Nhi",
                )

    def test_profile_setup_returns_identify_code_generation_failed(self):
        self.create_completed_user(email="existing@example.com", password="StrongPass#2026", identify_code="AAAAAA")
        user = self.create_verified_user(email="owner@example.com", password="StrongPass#2026")
        tokens = self.issue_tokens_for_user(user)
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {tokens['access']}")

        with patch("accounts.services.generate_identify_code", return_value="AAAAAA"):
            response = self.client.post(
                self.profile_setup_url,
                {"first_name": "Quang", "last_name": "Minh", "identify_name": "quangminh"},
                format="json",
            )

        self.assertEqual(response.status_code, status.HTTP_500_INTERNAL_SERVER_ERROR)
        self.assertEqual(response.data["error_code"], "IDENTIFY_CODE_GENERATION_FAILED")

    def test_profile_setup_rejects_admin_user(self):
        admin_user = User.objects.create_superuser(email="admin@example.com", password="StrongPass#2026")
        tokens = self.issue_tokens_for_user(admin_user)
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {tokens['access']}")

        response = self.client.post(
            self.profile_setup_url,
            {"first_name": "Admin", "last_name": "User", "identify_name": "adminuser"},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(response.data["error_code"], "PROFILE_SETUP_NOT_REQUIRED")

    # -------- Profile Name Update --------

    def test_profile_name_update_success(self):
        user = self.create_completed_user(email="owner@example.com", password="StrongPass#2026")
        tokens = self.issue_tokens_for_user(user)
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {tokens['access']}")

        response = self.client.patch(
            self.profile_name_url,
            {"first_name": "Pham", "last_name": "Quang"},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["user"]["display_name"], "Pham Quang")
        self.assertEqual(response.data["user"]["identify_name"], "quangminh")
        self.assertEqual(response.data["user"]["identify_code"], "ABC123")
        self.assertEqual(response.data["user"]["identify_tag"], "quangminh#ABC123")

    def test_profile_name_update_rejects_pending_user(self):
        user = self.create_verified_user(email="owner@example.com", password="StrongPass#2026")
        tokens = self.issue_tokens_for_user(user)
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {tokens['access']}")

        response = self.client.patch(
            self.profile_name_url,
            {"first_name": "Pham", "last_name": "Quang"},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(response.data["error_code"], "PROFILE_SETUP_REQUIRED")

    def test_profile_name_update_rejects_name_with_spaces(self):
        user = self.create_completed_user(email="owner@example.com", password="StrongPass#2026")
        tokens = self.issue_tokens_for_user(user)
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {tokens['access']}")

        response = self.client.patch(
            self.profile_name_url,
            {"first_name": "Pham Quang", "last_name": "Minh"},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data["error_code"], "INVALID_FIRST_NAME")
        self.assertEqual(
            response.data["detail"],
            "First name must be a single word (no spaces).",
        )

    def test_profile_name_update_rejects_invalid_last_name_with_error_code(self):
        user = self.create_completed_user(email="owner@example.com", password="StrongPass#2026")
        tokens = self.issue_tokens_for_user(user)
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {tokens['access']}")

        response = self.client.patch(
            self.profile_name_url,
            {"first_name": "Pham", "last_name": "Quang123"},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data["error_code"], "INVALID_LAST_NAME")
        self.assertEqual(
            response.data["detail"],
            "Last name contains invalid characters.",
        )

    # -------- Refresh --------

    def test_refresh_success_returns_new_access_and_refresh(self):
        user = self.create_verified_user(email="owner@example.com", password="StrongPass#2026")
        tokens = self.issue_tokens_for_user(user)

        response = self.client.post(self.refresh_url, {"refresh": tokens["refresh"]}, format="json")

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertIn("access", response.data)
        self.assertIn("refresh", response.data)
        self.assertNotEqual(response.data["refresh"], tokens["refresh"])

    def test_refresh_invalid_token_returns_401(self):
        response = self.client.post(self.refresh_url, {"refresh": "invalid-token"}, format="json")

        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)
        self.assertEqual(response.data["code"], "token_not_valid")

    def test_refresh_missing_field_returns_400(self):
        response = self.client.post(self.refresh_url, {}, format="json")

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("refresh", response.data)

    # -------- Logout --------

    def test_logout_requires_access_token(self):
        user = self.create_verified_user(email="owner@example.com", password="StrongPass#2026")
        tokens = self.issue_tokens_for_user(user)

        response = self.client.post(self.logout_url, {"refresh": tokens["refresh"]}, format="json")

        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)

    def test_logout_success_blacklists_refresh(self):
        user = self.create_verified_user(email="owner@example.com", password="StrongPass#2026")
        tokens = self.issue_tokens_for_user(user)
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {tokens['access']}")

        response = self.client.post(self.logout_url, {"refresh": tokens["refresh"]}, format="json")

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["detail"], "Logout successful.")

        refresh_response = self.client.post(self.refresh_url, {"refresh": tokens["refresh"]}, format="json")
        self.assertEqual(refresh_response.status_code, status.HTTP_401_UNAUTHORIZED)

    def test_logout_is_idempotent_for_blacklisted_or_invalid_refresh(self):
        user = self.create_verified_user(email="owner@example.com", password="StrongPass#2026")
        tokens = self.issue_tokens_for_user(user)
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {tokens['access']}")

        first_response = self.client.post(self.logout_url, {"refresh": tokens["refresh"]}, format="json")
        second_response = self.client.post(self.logout_url, {"refresh": tokens["refresh"]}, format="json")
        invalid_response = self.client.post(self.logout_url, {"refresh": "invalid-token"}, format="json")

        self.assertEqual(first_response.status_code, status.HTTP_200_OK)
        self.assertEqual(second_response.status_code, status.HTTP_200_OK)
        self.assertEqual(invalid_response.status_code, status.HTTP_200_OK)

    def test_logout_rejects_refresh_of_another_user_with_403(self):
        owner_user = self.create_verified_user(email="owner@example.com", password="StrongPass#2026")
        other_user = self.create_verified_user(email="other@example.com", password="StrongPass#2026")
        owner_tokens = self.issue_tokens_for_user(owner_user)
        other_tokens = self.issue_tokens_for_user(other_user)
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {owner_tokens['access']}")

        response = self.client.post(self.logout_url, {"refresh": other_tokens["refresh"]}, format="json")

        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)

    def test_logout_missing_refresh_returns_400(self):
        user = self.create_verified_user(email="owner@example.com", password="StrongPass#2026")
        tokens = self.issue_tokens_for_user(user)
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {tokens['access']}")

        response = self.client.post(self.logout_url, {}, format="json")

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("refresh", response.data)

    # -------- Auth Version / Session Revocation --------

    def test_auth_version_valid_token_accepted(self):
        user = self.create_verified_user(email="owner@example.com", password="StrongPass#2026")
        tokens = self.issue_tokens_for_user(user)
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {tokens['access']}")

        response = self.client.get(self.me_url, format="json")

        self.assertEqual(response.status_code, status.HTTP_200_OK)

    def test_auth_version_increment_rejects_old_access_token(self):
        user = self.create_verified_user(email="owner@example.com", password="StrongPass#2026")
        tokens = self.issue_tokens_for_user(user)

        user.auth_version += 1
        user.save(update_fields=["auth_version", "updated_at"])

        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {tokens['access']}")
        response = self.client.get(self.me_url, format="json")

        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)

    def test_auth_version_increment_new_token_works(self):
        user = self.create_verified_user(email="owner@example.com", password="StrongPass#2026")

        user.auth_version += 1
        user.save(update_fields=["auth_version", "updated_at"])

        tokens = self.issue_tokens_for_user(user)
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {tokens['access']}")
        response = self.client.get(self.me_url, format="json")

        self.assertEqual(response.status_code, status.HTTP_200_OK)

    def test_blacklist_all_refresh_tokens_rejects_old_refresh(self):
        from accounts.services import blacklist_all_user_refresh_tokens

        user = self.create_verified_user(email="owner@example.com", password="StrongPass#2026")
        tokens = self.issue_tokens_for_user(user)

        blacklist_all_user_refresh_tokens(user)

        response = self.client.post(self.refresh_url, {"refresh": tokens["refresh"]}, format="json")
        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)

    # -------- Password Reset Request --------

    @staticmethod
    def make_reset_uid(user):
        return urlsafe_base64_encode(force_bytes(str(user.pk)))

    def test_password_reset_link_in_plain_text_email_can_be_used(self):
        from urllib.parse import parse_qs, urlsplit

        from django.core import mail

        user = self.create_verified_user(email="owner@example.com", password="StrongPass#2026")
        self.client.post(self.password_reset_request_url, {"email": user.email}, format="json")
        self.assertEqual(len(mail.outbox), 1)
        link = next(line for line in mail.outbox[0].body.splitlines() if "/reset-password?" in line)
        query = parse_qs(urlsplit(link).query)
        self.assertEqual(set(query), {"uid", "token"})
        response = self.client.post(
            self.password_reset_confirm_url,
            {"uid": query["uid"][0], "token": query["token"][0], "password": "NewStrongPass#2026"},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)

    @patch("accounts.serializers.send_password_reset_email")
    def test_password_reset_request_success_for_verified_user(self, mock_send):
        self.create_verified_user(email="owner@example.com", password="StrongPass#2026")

        response = self.client.post(
            self.password_reset_request_url, {"email": "owner@example.com"}, format="json"
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertIn("detail", response.data)
        mock_send.assert_called_once()

    @patch("accounts.serializers.send_password_reset_email")
    def test_password_reset_request_nonexistent_email_returns_200(self, mock_send):
        response = self.client.post(
            self.password_reset_request_url, {"email": "nobody@example.com"}, format="json"
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        mock_send.assert_not_called()

    @patch("accounts.serializers.send_password_reset_email")
    def test_password_reset_request_admin_user_returns_200_no_email(self, mock_send):
        User.objects.create_superuser(email="admin@example.com", password="StrongPass#2026")

        response = self.client.post(
            self.password_reset_request_url, {"email": "admin@example.com"}, format="json"
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        mock_send.assert_not_called()

    @patch("accounts.serializers.send_password_reset_email")
    def test_password_reset_request_inactive_user_returns_200_no_email(self, mock_send):
        user = self.create_verified_user(email="owner@example.com", password="StrongPass#2026")
        user.is_active = False
        user.save(update_fields=["is_active", "updated_at"])

        response = self.client.post(
            self.password_reset_request_url, {"email": "owner@example.com"}, format="json"
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        mock_send.assert_not_called()

    @patch("accounts.serializers.send_password_reset_email")
    def test_password_reset_request_unverified_user_returns_200_no_email(self, mock_send):
        User.objects.create_user(email="owner@example.com", password="StrongPass#2026")

        response = self.client.post(
            self.password_reset_request_url, {"email": "owner@example.com"}, format="json"
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        mock_send.assert_not_called()

    # -------- Password Reset Confirm --------

    def test_password_reset_confirm_success(self):
        user = self.create_verified_user(email="owner@example.com", password="StrongPass#2026")
        uid = self.make_reset_uid(user)
        token = default_token_generator.make_token(user)

        response = self.client.post(
            self.password_reset_confirm_url,
            {"uid": uid, "token": token, "password": "NewStrongPass#2026"},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertIn("detail", response.data)

        user.refresh_from_db()
        self.assertTrue(user.check_password("NewStrongPass#2026"))
        self.assertFalse(user.check_password("StrongPass#2026"))

    def test_password_reset_confirm_reused_token_rejected(self):
        user = self.create_verified_user(email="owner@example.com", password="StrongPass#2026")
        uid = self.make_reset_uid(user)
        token = default_token_generator.make_token(user)

        # First reset succeeds
        self.client.post(
            self.password_reset_confirm_url,
            {"uid": uid, "token": token, "password": "NewStrongPass#2026"},
            format="json",
        )

        # Second reset with same token fails (password hash changed)
        response = self.client.post(
            self.password_reset_confirm_url,
            {"uid": uid, "token": token, "password": "AnotherPass#2026"},
            format="json",
        )

        self.assert_invalid_reset_link_error(response)

    def test_password_reset_confirm_invalid_token(self):
        user = self.create_verified_user(email="owner@example.com", password="StrongPass#2026")
        uid = self.make_reset_uid(user)

        response = self.client.post(
            self.password_reset_confirm_url,
            {"uid": uid, "token": "invalid-token", "password": "NewStrongPass#2026"},
            format="json",
        )

        self.assert_invalid_reset_link_error(response)

    def test_password_reset_confirm_invalid_uid(self):
        response = self.client.post(
            self.password_reset_confirm_url,
            {"uid": "invaliduid", "token": "sometoken", "password": "NewStrongPass#2026"},
            format="json",
        )

        self.assert_invalid_reset_link_error(response)

    def test_password_reset_confirm_weak_password(self):
        user = self.create_verified_user(email="owner@example.com", password="StrongPass#2026")
        uid = self.make_reset_uid(user)
        token = default_token_generator.make_token(user)

        response = self.client.post(
            self.password_reset_confirm_url,
            {"uid": uid, "token": token, "password": "12345678"},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("password", response.data)

    def test_password_reset_confirm_revokes_sessions(self):
        user = self.create_verified_user(email="owner@example.com", password="StrongPass#2026")
        old_tokens = self.issue_tokens_for_user(user)
        uid = self.make_reset_uid(user)
        token = default_token_generator.make_token(user)

        self.client.post(
            self.password_reset_confirm_url,
            {"uid": uid, "token": token, "password": "NewStrongPass#2026"},
            format="json",
        )

        # Old access token rejected (auth_version mismatch)
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {old_tokens['access']}")
        me_response = self.client.get(self.me_url, format="json")
        self.assertEqual(me_response.status_code, status.HTTP_401_UNAUTHORIZED)

        # Old refresh token blacklisted
        self.client.credentials()
        refresh_response = self.client.post(
            self.refresh_url, {"refresh": old_tokens["refresh"]}, format="json"
        )
        self.assertEqual(refresh_response.status_code, status.HTTP_401_UNAUTHORIZED)

    def test_password_reset_confirm_rejects_superuser(self):
        admin = User.objects.create_superuser(email="admin@example.com", password="StrongPass#2026")
        uid = self.make_reset_uid(admin)
        token = default_token_generator.make_token(admin)

        response = self.client.post(
            self.password_reset_confirm_url,
            {"uid": uid, "token": token, "password": "NewStrongPass#2026"},
            format="json",
        )

        self.assert_invalid_reset_link_error(response)

    def test_password_reset_confirm_rejects_staff_user(self):
        staff = User.objects.create_user(email="staff@example.com", password="StrongPass#2026")
        staff.is_staff = True
        staff.save(update_fields=["is_staff", "updated_at"])
        uid = self.make_reset_uid(staff)
        token = default_token_generator.make_token(staff)

        response = self.client.post(
            self.password_reset_confirm_url,
            {"uid": uid, "token": token, "password": "NewStrongPass#2026"},
            format="json",
        )

        self.assert_invalid_reset_link_error(response)

    def test_password_reset_confirm_rejects_password_similar_to_email(self):
        user = self.create_verified_user(email="owner@example.com", password="StrongPass#2026")
        uid = self.make_reset_uid(user)
        token = default_token_generator.make_token(user)

        response = self.client.post(
            self.password_reset_confirm_url,
            {"uid": uid, "token": token, "password": "owner@example.com"},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("password", response.data)


# -------- Avatar Service Tests --------

import io
from django.test import TestCase
from PIL import Image as PILImage
from django.core.files.uploadedfile import SimpleUploadedFile
from accounts.services import (
    AvatarStorageError,
    AvatarValidationError,
    update_avatar,
    delete_avatar,
    MAX_AVATAR_BYTES,
)


def _make_image_upload(
    *, format="JPEG", size=(256, 256), filename=None, content=None
) -> SimpleUploadedFile:
    if content is None:
        buf = io.BytesIO()
        PILImage.new("RGB", size, "blue").save(buf, format=format)
        content = buf.getvalue()
    return SimpleUploadedFile(
        filename or f"avatar.{format.lower()}",
        content,
        content_type=f"image/{format.lower()}",
    )


class AvatarServiceTests(TestCase):
    def setUp(self) -> None:
        self.user = User.objects.create_user(email="avatar@example.com", password="ValidPw123!")

    def test_update_avatar_success_persists_file_and_user(self):
        upload = _make_image_upload(format="JPEG")
        result = update_avatar(self.user, upload)
        self.assertTrue(bool(result.avatar))
        self.assertTrue(result.avatar.name.startswith("avatars/"))

    def test_update_avatar_reencodes_to_clean_square_webp(self):
        upload = _make_image_upload(format="PNG", size=(900, 600))
        result = update_avatar(self.user, upload)

        self.assertTrue(result.avatar.name.endswith(".webp"))
        with PILImage.open(result.avatar.path) as saved:
            self.assertEqual(saved.format, "WEBP")
            self.assertEqual(saved.size, (512, 512))

    def test_update_avatar_strips_exif_metadata(self):
        exif = PILImage.Exif()
        exif[0x010E] = "sensitive-description"
        buf = io.BytesIO()
        PILImage.new("RGB", (512, 512), "blue").save(buf, format="JPEG", exif=exif)
        upload = _make_image_upload(
            format="JPEG",
            filename="avatar.jpg",
            content=buf.getvalue(),
        )

        result = update_avatar(self.user, upload)

        with PILImage.open(result.avatar.path) as saved:
            self.assertEqual(dict(saved.getexif()), {})

    def test_update_avatar_rejects_oversize_bytes(self):
        big_content = b"\xff\xd8\xff" + b"A" * (MAX_AVATAR_BYTES + 1)
        upload = SimpleUploadedFile("big.jpg", big_content, content_type="image/jpeg")
        with self.assertRaises(AvatarValidationError) as ctx:
            update_avatar(self.user, upload)
        self.assertEqual(ctx.exception.error_code, "AVATAR_TOO_LARGE")

    def test_update_avatar_rejects_invalid_format_by_magic_bytes(self):
        upload = SimpleUploadedFile("evil.jpg", b"not-an-image-at-all", content_type="image/jpeg")
        with self.assertRaises(AvatarValidationError) as ctx:
            update_avatar(self.user, upload)
        self.assertEqual(ctx.exception.error_code, "AVATAR_INVALID_FORMAT")

    def test_update_avatar_rejects_corrupt_png_with_valid_magic_bytes(self):
        corrupt_png = (
            b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00 \x00\x00\x00 "
            b"\x08\x02\x00\x00\x00\xfc\x18\xed\xa3\x00\x00\x00.IDATx\x9c"
            b"\xed\xcd1\x01\x00\x00\x08\x03\xa0\x9b\xdc\xe8Q\xc4\x0b\xa1"
            b"\tbl\xbag@\x92$IIIIIIIIII\x92\xa4\x0e\x01n8\x02\x01\xe6"
            b"\x00}H\x00\x00\x00\x00IEND\xaeB`\x82"
        )
        upload = SimpleUploadedFile("broken.png", corrupt_png, content_type="image/png")

        with self.assertRaises(AvatarValidationError) as ctx:
            update_avatar(self.user, upload)

        self.assertEqual(ctx.exception.error_code, "AVATAR_INVALID_FORMAT")

    def test_update_avatar_rejects_oversize_dimensions(self):
        upload = _make_image_upload(format="PNG", size=(2000, 2000))
        with self.assertRaises(AvatarValidationError) as ctx:
            update_avatar(self.user, upload)
        self.assertEqual(ctx.exception.error_code, "AVATAR_DIMENSIONS_TOO_LARGE")

    def test_update_avatar_replaces_old_file(self):
        first = _make_image_upload(format="JPEG")
        update_avatar(self.user, first)
        old_path = self.user.avatar.path

        second = _make_image_upload(format="WEBP")
        update_avatar(self.user, second)
        new_path = self.user.avatar.path

        self.assertNotEqual(old_path, new_path)
        import os
        self.assertFalse(os.path.exists(old_path), "Old avatar file should be deleted from storage")
        self.assertTrue(os.path.exists(new_path))

    def test_update_avatar_storage_delete_failure_keeps_old_avatar(self):
        update_avatar(self.user, _make_image_upload(format="JPEG"))
        old_name = self.user.avatar.name

        with patch(
            "accounts.services._delete_storage_file_strict",
            side_effect=AvatarStorageError(
                "AVATAR_STORAGE_DELETE_FAILED",
                "Could not update avatar storage safely. Please try again.",
            ),
        ):
            with self.assertRaises(AvatarStorageError):
                update_avatar(self.user, _make_image_upload(format="WEBP"))

        self.user.refresh_from_db()
        self.assertEqual(self.user.avatar.name, old_name)

    def test_delete_avatar_after_upload_clears_field_and_file(self):
        update_avatar(self.user, _make_image_upload())
        path = self.user.avatar.path
        delete_avatar(self.user)
        import os
        self.assertFalse(bool(self.user.avatar))
        self.assertFalse(os.path.exists(path))

    def test_delete_avatar_storage_delete_failure_keeps_avatar(self):
        update_avatar(self.user, _make_image_upload())
        old_name = self.user.avatar.name

        with patch(
            "accounts.services._delete_storage_file_strict",
            side_effect=AvatarStorageError(
                "AVATAR_STORAGE_DELETE_FAILED",
                "Could not update avatar storage safely. Please try again.",
            ),
        ):
            with self.assertRaises(AvatarStorageError):
                delete_avatar(self.user)

        self.user.refresh_from_db()
        self.assertEqual(self.user.avatar.name, old_name)

    def test_delete_avatar_idempotent_on_user_without_avatar(self):
        # Should not raise even if avatar field is empty.
        result = delete_avatar(self.user)
        self.assertFalse(bool(result.avatar))


# -------- Password Change Service Tests --------

from accounts.services import (
    change_password_with_current,
    PasswordChangeError,
)


class ChangePasswordServiceTests(TestCase):
    def setUp(self) -> None:
        self.current_password = "OldValidPw123!"
        self.user = User.objects.create_user(
            email="pw@example.com", password=self.current_password
        )

    def test_change_password_success_increments_auth_version(self):
        before_version = self.user.auth_version
        user, access, refresh = change_password_with_current(
            self.user, self.current_password, "BrandNewPw456!"
        )
        user.refresh_from_db()
        self.assertEqual(user.auth_version, before_version + 1)
        self.assertTrue(user.check_password("BrandNewPw456!"))
        self.assertTrue(access and isinstance(access, str))
        self.assertTrue(refresh and isinstance(refresh, str))

    def test_change_password_rejects_wrong_current(self):
        with self.assertRaises(PasswordChangeError) as ctx:
            change_password_with_current(self.user, "WrongCurrent!", "BrandNewPw456!")
        self.assertEqual(ctx.exception.error_code, "INVALID_CURRENT_PASSWORD")

    def test_change_password_rejects_same_as_current(self):
        with self.assertRaises(PasswordChangeError) as ctx:
            change_password_with_current(
                self.user, self.current_password, self.current_password
            )
        self.assertEqual(ctx.exception.error_code, "SAME_PASSWORD")

    def test_change_password_rejects_weak(self):
        with self.assertRaises(PasswordChangeError) as ctx:
            change_password_with_current(self.user, self.current_password, "12345678")
        self.assertEqual(ctx.exception.error_code, "WEAK_PASSWORD")

    def test_change_password_issued_tokens_carry_new_auth_version(self):
        _, access, _ = change_password_with_current(
            self.user, self.current_password, "BrandNewPw456!"
        )
        from accounts.tokens import AccessToken
        token = AccessToken(access)
        self.user.refresh_from_db()
        self.assertEqual(token.get("auth_version"), self.user.auth_version)


# -------- build_user_payload avatar_url Tests --------

from accounts.services import build_user_payload


class BuildUserPayloadAvatarTests(TestCase):
    def setUp(self) -> None:
        self.user = User.objects.create_user(email="ap@example.com", password="ValidPw123!")

    def test_payload_avatar_url_is_null_when_no_avatar(self):
        payload = build_user_payload(self.user)
        self.assertIn("avatar_url", payload)
        self.assertIsNone(payload["avatar_url"])

    def test_payload_avatar_url_is_storage_url_when_present(self):
        update_avatar(self.user, _make_image_upload())
        payload = build_user_payload(self.user)
        self.assertTrue(payload["avatar_url"].startswith("/media/avatars/"))


# -------- Avatar API Tests --------


class AvatarAPITests(APITestCase):
    URL = "/api/auth/avatar"

    def setUp(self) -> None:
        self.user = User.objects.create_user(email="api@example.com", password="ValidPw123!")
        self.client.force_authenticate(user=self.user)

    def _upload_image(self, format="JPEG"):
        buf = io.BytesIO()
        PILImage.new("RGB", (256, 256), "green").save(buf, format=format)
        return SimpleUploadedFile(
            f"a.{format.lower()}", buf.getvalue(), content_type=f"image/{format.lower()}"
        )

    def test_patch_uploads_avatar_returns_user_with_avatar_url(self):
        response = self.client.patch(self.URL, {"avatar": self._upload_image()}, format="multipart")
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertIn("user", response.data)
        self.assertTrue(response.data["user"]["avatar_url"].startswith("/media/avatars/"))

    def test_patch_rejects_invalid_file_with_AVATAR_INVALID_FORMAT(self):
        bad = SimpleUploadedFile("bad.jpg", b"not-an-image", content_type="image/jpeg")
        response = self.client.patch(self.URL, {"avatar": bad}, format="multipart")
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data["error_code"], "AVATAR_INVALID_FORMAT")

    def test_delete_clears_avatar_returns_user_with_null_avatar_url(self):
        self.client.patch(self.URL, {"avatar": self._upload_image()}, format="multipart")
        response = self.client.delete(self.URL)
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertIsNone(response.data["user"]["avatar_url"])

    def test_delete_when_no_avatar_returns_200_with_null(self):
        response = self.client.delete(self.URL)
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertIsNone(response.data["user"]["avatar_url"])

    def test_patch_storage_delete_failure_returns_error_and_keeps_old_avatar(self):
        self.client.patch(self.URL, {"avatar": self._upload_image()}, format="multipart")
        self.user.refresh_from_db()
        old_name = self.user.avatar.name

        with patch(
            "accounts.services._delete_storage_file_strict",
            side_effect=AvatarStorageError(
                "AVATAR_STORAGE_DELETE_FAILED",
                "Could not update avatar storage safely. Please try again.",
            ),
        ):
            response = self.client.patch(
                self.URL,
                {"avatar": self._upload_image(format="WEBP")},
                format="multipart",
            )

        self.assertEqual(response.status_code, status.HTTP_500_INTERNAL_SERVER_ERROR)
        self.assertEqual(response.data["error_code"], "AVATAR_STORAGE_DELETE_FAILED")
        self.user.refresh_from_db()
        self.assertEqual(self.user.avatar.name, old_name)

    def test_delete_storage_delete_failure_returns_error_and_keeps_avatar(self):
        self.client.patch(self.URL, {"avatar": self._upload_image()}, format="multipart")
        self.user.refresh_from_db()
        old_name = self.user.avatar.name

        with patch(
            "accounts.services._delete_storage_file_strict",
            side_effect=AvatarStorageError(
                "AVATAR_STORAGE_DELETE_FAILED",
                "Could not update avatar storage safely. Please try again.",
            ),
        ):
            response = self.client.delete(self.URL)

        self.assertEqual(response.status_code, status.HTTP_500_INTERNAL_SERVER_ERROR)
        self.assertEqual(response.data["error_code"], "AVATAR_STORAGE_DELETE_FAILED")
        self.user.refresh_from_db()
        self.assertEqual(self.user.avatar.name, old_name)

    def test_patch_and_delete_require_authentication(self):
        self.client.force_authenticate(user=None)
        upload = self._upload_image()
        self.assertEqual(
            self.client.patch(self.URL, {"avatar": upload}, format="multipart").status_code,
            status.HTTP_401_UNAUTHORIZED,
        )
        self.assertEqual(self.client.delete(self.URL).status_code, status.HTTP_401_UNAUTHORIZED)


# -------- Change Password API Tests --------


class ChangePasswordAPITests(APITestCase):
    URL = "/api/auth/password/change"

    def setUp(self) -> None:
        self.current = "OldValidPw123!"
        self.user = User.objects.create_user(email="cp@example.com", password=self.current)
        self.client.force_authenticate(user=self.user)

    def test_post_success_returns_user_and_fresh_tokens(self):
        response = self.client.post(
            self.URL,
            {"current_password": self.current, "new_password": "BrandNewPw456!"},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertIn("user", response.data)
        self.assertIn("tokens", response.data)
        self.assertIn("access", response.data["tokens"])
        self.assertIn("refresh", response.data["tokens"])

    def test_post_wrong_current_returns_INVALID_CURRENT_PASSWORD(self):
        response = self.client.post(
            self.URL,
            {"current_password": "Wrong!", "new_password": "BrandNewPw456!"},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data["error_code"], "INVALID_CURRENT_PASSWORD")

    def test_post_same_password_returns_SAME_PASSWORD(self):
        response = self.client.post(
            self.URL,
            {"current_password": self.current, "new_password": self.current},
            format="json",
        )
        self.assertEqual(response.data["error_code"], "SAME_PASSWORD")

    def test_post_weak_password_returns_WEAK_PASSWORD(self):
        response = self.client.post(
            self.URL,
            {"current_password": self.current, "new_password": "12345678"},
            format="json",
        )
        self.assertEqual(response.data["error_code"], "WEAK_PASSWORD")

    def test_post_requires_authentication(self):
        self.client.force_authenticate(user=None)
        response = self.client.post(
            self.URL,
            {"current_password": self.current, "new_password": "BrandNewPw456!"},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)

    def test_old_access_token_invalidated_after_change(self):
        from accounts.tokens import RefreshToken as _Refresh
        old_refresh = _Refresh.for_user(self.user)
        old_access = str(old_refresh.access_token)

        self.client.post(
            self.URL,
            {"current_password": self.current, "new_password": "BrandNewPw456!"},
            format="json",
        )

        self.client.force_authenticate(user=None)
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {old_access}")
        me = self.client.get("/api/auth/me")
        self.assertEqual(me.status_code, status.HTTP_401_UNAUTHORIZED)


# -------- Throttle Smoke Tests --------

from django.core.cache import cache as _throttle_cache
from django.test import override_settings
from rest_framework.throttling import ScopedRateThrottle

from accounts.throttling import DevBypassScopedRateThrottle, DevBypassUserRateThrottle


class AvatarThrottleTests(APITestCase):
    URL = "/api/auth/avatar"

    def setUp(self) -> None:
        _throttle_cache.clear()

    def test_throttle_avatar_after_limit_covers_patch_and_delete(self):
        user = User.objects.create_user(email="t@example.com", password="ValidPw123!")
        self.client.force_authenticate(user=user)
        new_rates = {**ScopedRateThrottle.THROTTLE_RATES, "auth_avatar": "2/hour"}
        with patch.object(ScopedRateThrottle, "THROTTLE_RATES", new_rates):
            self.client.delete(self.URL)
            self.client.delete(self.URL)
            response = self.client.delete(self.URL)
            self.assertEqual(response.status_code, 429)


class PasswordChangeThrottleTests(APITestCase):
    URL = "/api/auth/password/change"

    def setUp(self) -> None:
        _throttle_cache.clear()

    def test_throttle_password_change_after_limit(self):
        user = User.objects.create_user(email="tp@example.com", password="OldValidPw123!")
        self.client.force_authenticate(user=user)
        new_rates = {**ScopedRateThrottle.THROTTLE_RATES, "auth_password_change": "1/hour"}
        with patch.object(ScopedRateThrottle, "THROTTLE_RATES", new_rates):
            self.client.post(
                self.URL,
                {"current_password": "OldValidPw123!", "new_password": "NewValidPw456!"},
                format="json",
            )
            response = self.client.post(
                self.URL,
                {"current_password": "x", "new_password": "y"},
                format="json",
            )
            self.assertEqual(response.status_code, 429)


class DevThrottleBypassTests(AuthAPITestCase):
    def setUp(self) -> None:
        _throttle_cache.clear()

    @override_settings(
        DEBUG=True,
        DEV_THROTTLE_BYPASS_ENABLED=True,
        DEV_THROTTLE_BYPASS_EMAILS=("a@email.com",),
    )
    def test_debug_bypass_does_not_trust_login_email_field(self):
        self.create_verified_user(email="a@email.com", password="StrongPass#2026")
        rates = {**DevBypassScopedRateThrottle.THROTTLE_RATES, "auth_login": "1/hour"}

        with patch.object(DevBypassScopedRateThrottle, "THROTTLE_RATES", rates):
            first = self.client.post(
                self.login_url,
                {"email": "A@Email.com", "password": "StrongPass#2026"},
                format="json",
            )
            second = self.client.post(
                self.login_url,
                {"email": "a@email.com", "password": "StrongPass#2026"},
                format="json",
            )

        self.assertEqual(first.status_code, status.HTTP_200_OK)
        self.assertEqual(second.status_code, status.HTTP_429_TOO_MANY_REQUESTS)

    @override_settings(
        DEBUG=True,
        DEV_THROTTLE_BYPASS_ENABLED=False,
        DEV_THROTTLE_BYPASS_EMAILS=("a@email.com",),
    )
    def test_debug_bypass_requires_explicit_enabled_flag(self):
        self.create_verified_user(email="a@email.com", password="StrongPass#2026")
        rates = {**DevBypassScopedRateThrottle.THROTTLE_RATES, "auth_login": "1/hour"}

        with patch.object(DevBypassScopedRateThrottle, "THROTTLE_RATES", rates):
            first = self.client.post(
                self.login_url,
                {"email": "a@email.com", "password": "StrongPass#2026"},
                format="json",
            )
            second = self.client.post(
                self.login_url,
                {"email": "a@email.com", "password": "StrongPass#2026"},
                format="json",
            )

        self.assertEqual(first.status_code, status.HTTP_200_OK)
        self.assertEqual(second.status_code, status.HTTP_429_TOO_MANY_REQUESTS)

    @override_settings(DEBUG=False, DEV_THROTTLE_BYPASS_EMAILS=("a@email.com",))
    def test_bypass_is_disabled_when_debug_is_false(self):
        self.create_verified_user(email="a@email.com", password="StrongPass#2026")
        rates = {**DevBypassScopedRateThrottle.THROTTLE_RATES, "auth_login": "1/hour"}

        with patch.object(DevBypassScopedRateThrottle, "THROTTLE_RATES", rates):
            first = self.client.post(
                self.login_url,
                {"email": "a@email.com", "password": "StrongPass#2026"},
                format="json",
            )
            second = self.client.post(
                self.login_url,
                {"email": "a@email.com", "password": "StrongPass#2026"},
                format="json",
            )

        self.assertEqual(first.status_code, status.HTTP_200_OK)
        self.assertEqual(second.status_code, status.HTTP_429_TOO_MANY_REQUESTS)

    @override_settings(
        DEBUG=True,
        DEV_THROTTLE_BYPASS_ENABLED=True,
        DEV_THROTTLE_BYPASS_EMAILS=("a@email.com",),
    )
    def test_debug_bypass_allows_repeated_authenticated_requests(self):
        user = self.create_verified_user(email="a@email.com", password="StrongPass#2026")
        self.client.force_authenticate(user=user)
        rates = {**DevBypassUserRateThrottle.THROTTLE_RATES, "user": "1/hour"}

        with patch.object(DevBypassUserRateThrottle, "THROTTLE_RATES", rates):
            first = self.client.get(self.me_url)
            second = self.client.get(self.me_url)

        self.assertEqual(first.status_code, status.HTTP_200_OK)
        self.assertEqual(second.status_code, status.HTTP_200_OK)


class TrustedClientIPThrottleTests(AuthAPITestCase):
    def setUp(self) -> None:
        _throttle_cache.clear()

    @override_settings(
        DEBUG=False,
        GOPLAN_INTERNAL_PROXY_SECRET="test-proxy-secret",
    )
    def test_trusted_forwarded_client_ip_separates_scoped_throttle_buckets(self):
        self.create_verified_user(email="a@email.com", password="StrongPass#2026")
        rates = {**DevBypassScopedRateThrottle.THROTTLE_RATES, "auth_login": "1/hour"}

        with patch.object(DevBypassScopedRateThrottle, "THROTTLE_RATES", rates):
            first = self.client.post(
                self.login_url,
                {"email": "a@email.com", "password": "StrongPass#2026"},
                format="json",
                HTTP_X_GOPLAN_CLIENT_IP="203.0.113.17",
                HTTP_X_GOPLAN_INTERNAL_PROXY_SECRET="test-proxy-secret",
            )
            second = self.client.post(
                self.login_url,
                {"email": "a@email.com", "password": "StrongPass#2026"},
                format="json",
                HTTP_X_GOPLAN_CLIENT_IP="198.51.100.24",
                HTTP_X_GOPLAN_INTERNAL_PROXY_SECRET="test-proxy-secret",
            )

        self.assertEqual(first.status_code, status.HTTP_200_OK)
        self.assertEqual(second.status_code, status.HTTP_200_OK)

    @override_settings(
        DEBUG=False,
        GOPLAN_INTERNAL_PROXY_SECRET="test-proxy-secret",
    )
    def test_untrusted_forwarded_client_ip_does_not_affect_throttle_identity(self):
        self.create_verified_user(email="a@email.com", password="StrongPass#2026")
        rates = {**DevBypassScopedRateThrottle.THROTTLE_RATES, "auth_login": "1/hour"}

        with patch.object(DevBypassScopedRateThrottle, "THROTTLE_RATES", rates):
            first = self.client.post(
                self.login_url,
                {"email": "a@email.com", "password": "StrongPass#2026"},
                format="json",
                HTTP_X_GOPLAN_CLIENT_IP="203.0.113.17",
                HTTP_X_GOPLAN_INTERNAL_PROXY_SECRET="wrong-secret",
            )
            second = self.client.post(
                self.login_url,
                {"email": "a@email.com", "password": "StrongPass#2026"},
                format="json",
                HTTP_X_GOPLAN_CLIENT_IP="198.51.100.24",
                HTTP_X_GOPLAN_INTERNAL_PROXY_SECRET="wrong-secret",
            )

        self.assertEqual(first.status_code, status.HTTP_200_OK)
        self.assertEqual(second.status_code, status.HTTP_429_TOO_MANY_REQUESTS)

    @override_settings(
        DEBUG=False,
        GOPLAN_INTERNAL_PROXY_SECRET="test-proxy-secret",
    )
    def test_invalid_forwarded_client_ip_does_not_affect_throttle_identity(self):
        self.create_verified_user(email="a@email.com", password="StrongPass#2026")
        rates = {**DevBypassScopedRateThrottle.THROTTLE_RATES, "auth_login": "1/hour"}

        with patch.object(DevBypassScopedRateThrottle, "THROTTLE_RATES", rates):
            first = self.client.post(
                self.login_url,
                {"email": "a@email.com", "password": "StrongPass#2026"},
                format="json",
                HTTP_X_GOPLAN_CLIENT_IP="not-an-ip",
                HTTP_X_GOPLAN_INTERNAL_PROXY_SECRET="test-proxy-secret",
            )
            second = self.client.post(
                self.login_url,
                {"email": "a@email.com", "password": "StrongPass#2026"},
                format="json",
                HTTP_X_GOPLAN_CLIENT_IP="also-not-an-ip",
                HTTP_X_GOPLAN_INTERNAL_PROXY_SECRET="test-proxy-secret",
            )

        self.assertEqual(first.status_code, status.HTTP_200_OK)
        self.assertEqual(second.status_code, status.HTTP_429_TOO_MANY_REQUESTS)
