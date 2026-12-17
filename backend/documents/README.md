# Private trip documents

The web app opens Documents under Timeline. The activity filter only changes
which files are shown. Choose an optional activity separately when adding a
private file. Removing the activity clears the link without deleting the
original. Linking never changes access.

| Actor or state | List, preview and download | Upload or share | Stop sharing or delete |
| --- | --- | --- | --- |
| Active uploader, open trip | Own files and current shares | Yes | Own files only |
| Other active member, including either captain after transfer | Current shares and own files | Own files only | Own files only |
| Anonymous, nonmember, left or removed | No | No | No |
| Rejoined user | Own files and current shares | Same as an active member | Own files only |
| Active member on a completed or cancelled trip | Own files and current shares | No | Own files only |

Leaving or removal resets the departing user's shares to private and increments
their document versions inside the membership transaction. A rejoin does not
restore those shares. A share includes future active members. Revocation cannot
erase downloaded copies. Open dialogs recheck access on shared changes, trip
changes and reconnect. The server checks membership and visibility again for
each batch during a download. Bytes already in transit can still arrive.

## HTTP and references

Use the same-origin BFF under `/api/trips/{tripId}/documents`. All operations
require an authenticated, verified user with a complete profile. Denied
document lookups and missing files both return 404.

- GET returns `{documents, activities, terminal, viewer_id, membership_id}`. Each document has `id`,
  `name`, `content_type`, `size`, `activity_id`, `is_owner`, `shared` and `version`.
- POST accepts one multipart `file`, optional `activity_id` and optional
  `shared` (default false). The web upload dialog starts at **Only you** for
  every chosen file. Choosing **Share with trip** explains that all current and
  future active members can read and download the original and its name, and
  that stopping sharing cannot recall downloaded copies. **Upload and share**
  then sends `shared=true`. Private uploads omit the field. The choice never
  carries to another file or attempt. It resets after cancel, a new file, a
  finished or failed upload and a refresh that closes the dialog. The activity
  link grants nothing. Use PATCH to share or stop sharing later.
- PATCH `/{id}` with JSON `{shared, expected_version}`. DELETE `/{id}` with
  `{expected_version}` returns 204. A stale version or closed-trip restriction
  returns 409. Refresh before acting again.
- GET `/{id}/original` returns a private, non-cacheable attachment. Only JPEG
  and PNG are previewed, via temporary browser object URLs. Open downloaded
  PDFs in a trusted reader. Validation checks structure, not malware.
- Only store a document UUID on a separate feature. Under the trip write lock
  call `documents.services.get_owned_document(trip_id=..., actor=..., document_id=...)`.
  Before displaying a reference, call `get_visible_document` with the same
  arguments and omit the reference on DRF `NotFound`. A reference conveys no
  rights. Use SET_NULL for nullable foreign keys.

## Operations

Apply `python manage.py migrate documents` with the pinned backend requirements.
Migration 0001 adds metadata and ordered 128 KiB chunks in PostgreSQL. Include
the database in private backup and capacity planning. The tables have no public
media path, photo records, provider inputs or automatic client copies. Deleting a
document cascades to its chunks in the same transaction. Backups retain their
own lifecycle. To roll back application code, leave the tables in place.
`python manage.py migrate documents zero` drops both tables and all originals.
Use it only on disposable data or after an approved backup and recovery plan.

Each upload allows 10 MiB plus 64 KiB multipart overhead. The BFF requires a
content length and stages the body in a per-request temporary directory to
allow authentication retry. Django uses a temporary file and validates with
Pillow or pypdf in a Linux subprocess limited to 384 MiB, three CPU seconds and
five seconds elapsed. Reject mismatched names, types, unreadable or encrypted
PDFs, animated images and images over 25 megapixels. Invalid files return 400
and oversized files return 413. No new environment variables are needed.

## Optional offline copies on the web

The list also returns `viewer_id` and `membership_id` for the active reader.
Leaving and rejoining creates a new membership even when the same file remains
shared. Neither ID grants access. The browser checks both, trip state, visibility
and document version before requesting the original and again before saving.
Online access on closed trips is unchanged. Offline saves require an open trip.

On a personal device, choose **Save for offline** on one file in Trip documents.
Use a strong separate passphrase of at least 12 characters for that copy. Open
GoPlan from the same browser profile without a connection and unlock the numbered
copy. Images retain their original resolution. PDFs only offer a download.
**Update offline copy** replaces that file and resets its seven-day expiry.
**Remove offline copy** leaves the server original intact. A forgotten passphrase
cannot be recovered. Remove the copy and save it again online.

The browser stores ciphertext in a dedicated IndexedDB database, outside the
worker's public shell cache. Each save derives a non-exportable AES-256-GCM key
from the passphrase with PBKDF2-SHA256 (600,000 iterations), a fresh 16-byte salt
and a fresh 12-byte IV. The encrypted payload contains the name, MIME type and
original bytes. Authenticated metadata includes an account digest, trip,
membership and file UUIDs, version, save time and random revision. These opaque
identifiers, timing, lock state and approximate size are visible to someone with
browser storage access. No passphrase or key is persisted by the app. The index
and body commit together. Interrupted updates leave the previous copy intact.

The reader locks on exit, tab hiding, expiry, reconnection or changes in other
tabs. Recheck membership and versions online, purge revoked or stale copies, and
clear the account on confirmed session loss, sign-out or account switch. While
disconnected the device cannot learn of revocation. Expiry uses the device clock
and is enforced on access. Browser eviction can remove files early. This is not
protection against an attacker controlling the browser, changing its clock or
guessing a weak passphrase. Files independently downloaded or backed up outside
GoPlan cannot be recalled.
