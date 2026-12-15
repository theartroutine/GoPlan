from datetime import timedelta
from io import StringIO

from django.core.management import call_command
from django.test import TestCase
from django.utils import timezone
from rest_framework_simplejwt.token_blacklist.models import BlacklistedToken, OutstandingToken

from accounts.tokens import RefreshToken
from realtime.models import WebSocketTicket
from realtime.services import issue_ws_ticket
from test_helpers import create_completed_user


class PruneExpiredAuthRecordsTests(TestCase):
    def test_deletes_only_long_expired_tickets_and_refresh_records(self):
        user = create_completed_user("prune@example.test", "prune", "PRN001")
        for _ in range(4):
            issue_ws_ticket(user)
        old, used_old, recent, live = WebSocketTicket.objects.order_by("created_at")
        now = timezone.now()
        WebSocketTicket.objects.filter(pk__in=[old.pk, used_old.pk]).update(expires_at=now - timedelta(hours=2))
        WebSocketTicket.objects.filter(pk=used_old.pk).update(used_at=now - timedelta(hours=2))
        WebSocketTicket.objects.filter(pk=recent.pk).update(expires_at=now - timedelta(minutes=5))

        expired_refresh = RefreshToken.for_user(user)
        expired_refresh.blacklist()
        current_refresh = RefreshToken.for_user(user)
        OutstandingToken.objects.filter(jti=expired_refresh["jti"]).update(expires_at=now - timedelta(days=1))

        output = StringIO()
        call_command("prune_expired_auth_records", stdout=output)

        self.assertEqual(set(WebSocketTicket.objects.values_list("pk", flat=True)), {recent.pk, live.pk})
        self.assertEqual(
            list(OutstandingToken.objects.values_list("jti", flat=True)), [current_refresh["jti"]],
        )
        self.assertFalse(BlacklistedToken.objects.exists())
        self.assertIn("Deleted 2 expired WebSocket ticket(s).", output.getvalue())
