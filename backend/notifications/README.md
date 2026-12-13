# Web Push on a local installation

Push is optional. Without a valid VAPID key and contact address, Settings reports it
unavailable. In-app notifications and realtime still work. Only pending invitations
and current timeline reminders are eligible. Delivery is best effort.

## Local setup

1. Install [requirements](../requirements.txt), migrate the database and use the
   normal PostgreSQL and Redis settings. Keep server secrets out of Next.js.
2. For a new local installation, generate a P-256 scalar once. From `backend/`,
   this writes only to a new private file. Import its value into the server's
   private environment as `WEB_PUSH_PRIVATE_KEY` without printing or committing it.

   ```sh
   umask 077
   python - <<'PY'
   import base64
   import tempfile
   from cryptography.hazmat.primitives.asymmetric import ec

   key = ec.generate_private_key(ec.SECP256R1())
   raw = key.private_numbers().private_value.to_bytes(32, "big")
   with tempfile.NamedTemporaryFile(prefix="goplan-vapid-", delete=False) as f:
       f.write(base64.urlsafe_b64encode(raw).rstrip(b"="))
       print(f.name)
   PY
   ```

   Remove that temporary file after private import. Set `WEB_PUSH_SUBJECT` to a
   monitored `mailto:` address for the operator. The push service sees that address.
   Use the same values in Django, the scheduler and the default Celery worker.
   The authenticated configuration endpoint derives only the public key.
3. Start the local stack. The [scheduler](../../podman-compose.yml) runs
   `python manage.py dispatch_web_push` once per cycle after reminders. A default
   queue worker (`celery -A configs worker -Q celery --concurrency=1`) handles
   delivery. For isolated verification, use the tests below instead of opting a
   real browser into vendor delivery.
4. On HTTPS or localhost, open Settings > Account > Push notifications. On iOS
   and iPadOS open the installed Home Screen app. The user must select Turn on
   and grant browser permission. Turn off before changing the application key,
   then opt in again. A change to Django's secret also invalidates encrypted
   subscription material. Use a stable server secret.

## Boundaries and recovery

- POST and DELETE use the authenticated BFF. The endpoint hash is unique across
  accounts. Browser subscription material is encrypted with a key derived from
  the Django secret. Restrict access to the database, backups and server secrets.
  Never log HTTP bodies, authorization headers, provider responses or endpoints.
- Accept only known Web Push paths at fcm.googleapis.com,
  updates.push.services.mozilla.com and web.push.apple.com. Require verified TLS
  on port 443. Limit worker egress to public provider addresses at the network
  boundary and use trusted DNS. Do not allow redirects or proxy environment
  overrides. Other browser services require explicit review.
- Each opt-in lasts up to 30 days since the last successful renewal, with up to
  eight devices per account. Login and reconnect reconcile an existing grant.
  Browser permission loss, logout and account changes clear local consent.
  Offline removal cannot immediately notify the server. A pending generic
  alert may already be in transit. A disconnected device cannot learn of a
  server revocation until it reconnects. A click leaves an opaque reference for
  up to a minute. The signed-in page consumes it once and asks Django to recheck
  the recipient, device, membership or pending invitation before opening the inbox.
- A post-commit callback stages one delivery per device. No provider or broker
  call runs inside the user request. The scheduler queues up to 100 jobs per
  pass. Workers claim attempts for a minute, retry temporary failures up to
  three attempts total and skip jobs older than ten minutes. The provider TTL
  is five minutes. HTTP 404 and 410 remove the expired endpoint. Other permanent
  failures stop delivery. Check the scheduler, Redis, default worker and clock
  if the queue backs up. Inspect counts only. Do not replay old notifications.
- To disable delivery, unset the push settings in all three processes and restart
  them. Keep the cleanup command running. Migration 0004 adds two tables.
  Reverting it to 0003 deletes device grants and pending deliveries, so prefer
  disabling the feature and retaining the schema for rollback.

## Isolated proof

Use the [verification guide](../../README.md#verification) with disposable services.
Run `python manage.py test notifications --settings=configs.ci_settings` and
[the browser runner](../../frontend/e2e/README.md). The Django tests generate
keys at runtime, verify signatures and decrypt the provider request in memory.
Chromium substitutes subscription provisioning and the operating system click.
Neither test requires real push credentials or a vendor request.
