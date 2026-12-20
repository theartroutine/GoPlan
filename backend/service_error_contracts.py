"""Test plumbing for contract tests that pin each view's service error responses.

A case replaces one service call in the views module with a stub that raises,
then checks the status and the whole JSON body. Errors a view does not map must
still reach Django unchanged, so the test client re-raises them.

Expected bodies are written out here, not built from the production mappings,
so the tests notice when a mapping changes.
"""
from __future__ import annotations

import uuid
from collections import defaultdict
from contextlib import ExitStack
from unittest.mock import patch

from django.core.cache import cache
from rest_framework.throttling import ScopedRateThrottle

from test_helpers import create_completed_user

MESSAGE = "Synthetic service message."
HIDDEN_TRIP = {"detail": "Trip not found.", "error_code": "TRIP_NOT_FOUND"}


class ValidInput:
    """Stands in for a request serializer so every case reaches its service call."""

    def __init__(self, *args, **kwargs):
        self.validated_data = defaultdict(lambda: None)
        self.errors = {}

    def is_valid(self, raise_exception=False):
        return True


def own(error, status):
    return error, status, {"detail": str(error), "error_code": error.error_code}


def hidden(error):
    return error, 404, HIDDEN_TRIP


def not_captain(error):
    return error, 403, {"detail": str(error), "error_code": "NOT_CAPTAIN"}


class ServiceErrorContractMixin:
    """Mix into an APITestCase and set ``views_module`` and ``request_serializers``."""

    views_module: str
    request_serializers: tuple[str, ...] = ()

    def setUp(self):
        super().setUp()
        cache.clear()
        self.addCleanup(cache.clear)
        suffix = uuid.uuid4().hex[:8]
        self.user = create_completed_user(f"errors-{suffix}@example.com", f"errors{suffix}", "ERR001")
        self.client.force_authenticate(self.user)
        stack = ExitStack()
        self.addCleanup(stack.close)
        for name in self.request_serializers:
            stack.enter_context(patch(f"{self.views_module}.{name}", ValidInput))

    def send(self, method, path):
        # Each request gets a fresh throttle budget; throttling has its own test.
        cache.clear()
        return getattr(self.client, method)(path, {}, format="json")

    def patch_view(self, target, **kwargs):
        return patch(f"{self.views_module}.{target}", **kwargs)

    def check_cases(self, cases, **loaded):
        """Run ``(method, path, service, mapped rows, unmapped errors)`` cases.

        ``loaded`` names other view-module calls that return a fixed value first.
        """
        for method, path, target, rows, unmapped in cases:
            for error, status, body in rows:
                with self.subTest(method=method, path=path, error=type(error).__name__):
                    with self.patch_view(target, side_effect=error), self._loaded(loaded):
                        response = self.send(method, path)
                    self.assertEqual(response.status_code, status)
                    self.assertEqual(response.json(), body)
            for error in unmapped:
                with self.subTest(method=method, path=path, unmapped=type(error).__name__):
                    with self.patch_view(target, side_effect=error), self._loaded(loaded):
                        with self.assertRaises(type(error)), self.assertLogs("goplan.http", "ERROR"):
                            self.send(method, path)

    def _loaded(self, loaded):
        stack = ExitStack()
        for target, value in loaded.items():
            stack.enter_context(self.patch_view(target, return_value=value))
        return stack

    def limit_scopes(self, *scopes):
        rates = {**ScopedRateThrottle.THROTTLE_RATES, **{scope: "1/hour" for scope in scopes}}
        return patch.object(ScopedRateThrottle, "THROTTLE_RATES", rates)

    def assert_second_post_throttled(self, path, first_status):
        self.assertEqual(self.client.post(path, {}, format="json").status_code, first_status)
        response = self.client.post(path, {}, format="json")
        self.assertEqual(response.status_code, 429)
        self.assertEqual(set(response.json()), {"detail"})
        self.assertGreater(int(response["Retry-After"]), 0)
