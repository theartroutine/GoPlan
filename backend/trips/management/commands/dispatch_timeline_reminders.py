from django.core.management.base import BaseCommand, CommandError

from trips.services import (
    DEFAULT_REMINDER_BATCH_SIZE,
    DEFAULT_REMINDER_MAX_BATCHES,
    dispatch_due_timeline_reminders,
)


class Command(BaseCommand):
    help = "Dispatch due unsent timeline activity reminders."

    def add_arguments(self, parser):
        parser.add_argument(
            "--batch-size", type=int, default=DEFAULT_REMINDER_BATCH_SIZE,
            help="Maximum reminders per transaction (default: %(default)s).",
        )
        parser.add_argument(
            "--max-batches", type=int, default=DEFAULT_REMINDER_MAX_BATCHES,
            help="Maximum transactions per run (default: %(default)s).",
        )

    def handle(self, *args, **options):
        batch_size = options["batch_size"]
        max_batches = options["max_batches"]
        if batch_size < 1 or max_batches < 1:
            raise CommandError("--batch-size and --max-batches must be positive.")
        count = dispatch_due_timeline_reminders(batch_size=batch_size, max_batches=max_batches)
        self.stdout.write(f"Dispatched {count} timeline reminder notification(s).")
