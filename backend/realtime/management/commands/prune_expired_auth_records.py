from __future__ import annotations

from django.core.management import call_command
from django.core.management.base import BaseCommand

from realtime.services import prune_expired_ws_tickets


class Command(BaseCommand):
    help = "Delete expired WebSocket tickets and expired refresh token records."

    def handle(self, *args, **options):
        tickets = prune_expired_ws_tickets()
        # Blacklisted rows cascade with their expired outstanding token.
        call_command("flushexpiredtokens", stdout=self.stdout)
        self.stdout.write(f"Deleted {tickets} expired WebSocket ticket(s).")
