from django.core.management.base import BaseCommand

from notifications.tasks import dispatch_push


class Command(BaseCommand):
    help = "Queue a bounded batch of due Web Push deliveries and prune expired devices."

    def handle(self, *args, **options):
        dispatch_push()
