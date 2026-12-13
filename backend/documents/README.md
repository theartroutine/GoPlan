# Private trip documents

Overview and Timeline open the same vault. Choosing an activity filters the list
and links the next upload to that activity. Removing the activity clears the
link without deleting the original. Linking never changes access.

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

- GET returns `{documents, activities, terminal}`. Each document has `id`,
  `name`, `content_type`, `size`, `activity_id`, `is_owner`, `shared` and `version`.
- POST accepts one multipart `file`, optional `activity_id` and optional
  `shared` (default false). Web uploads are private. Use PATCH to share.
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
media path, photo records, provider inputs or client storage. Deleting a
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
