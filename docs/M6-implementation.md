# M6 — database, accounts and migration: what is built

## Built and verified
- **Schema and migrations** (`db/migrations/0001_init`, `0002_rate_limits`, each with a `.down.sql`). Plain SQL, checksummed, one
  transaction each, run by `npm run db:migrate` with the owner connection. Rollback of every migration is tested.
- **Isolation.** Keys are `(user_id, id)`, so client ids are preserved. Row-level security is enabled *and forced* on every data
  table; the application role cannot bypass it; data access only goes through `withUser`. `tests/db/isolation.test.ts` runs two users
  against every table and operation (read, update, delete, insert with a forged id, no user set = no rows).
- **Data access** (`lib/server/dal/library.ts`): push/pull with a revision cursor, last-write-wins per record, document conflicts
  returned with the server copy, idempotent import, undo by batch, HTML sanitised on the way in.
- **Accounts**: scrypt passwords, hashed 256-bit session tokens, 30-day sliding expiry, lockout, identical errors for unknown email
  and wrong password, audit events without content, sign-out, sign-out-everywhere, deletion that removes every row.
- **Routes** (`app/api/auth|sync|import|account`): same-origin JSON, body caps, hand validation, persistent rate limits, 401 without
  a session on every data route. HttpOnly, SameSite=Lax, Secure over HTTPS cookie.
- **Client**: `lib/store/cloud.ts` (pure mapping and merge), `cloud-client.ts`, and the *Account and backup* dialog (Settings).
  Nothing is uploaded until a button is pressed; a backup file is downloaded first; the local library is never deleted; restores keep
  both versions of a conflicting document and store a safety copy first.

## How to run
`npm run db:start && npm run db:migrate`, then start the server with `SCHOLARA_DATABASE_URL_APP` and `_AUTH` set (the
`scholara_app` / `scholara_auth` roles). Without them the app is local-only and the dialog says so. `npm run test:db` runs the
database suites; plain `npm test` skips them.

## Not done (open)
- **Continuous background sync** between devices. The current workflow is explicit: back up / add to this device.
- **PDF upload** (`ObjectStore`), account-backed conversations, email verification and password reset (needs a real mail sender),
  AI-route authentication and per-user quotas.
- **Hosting and Supabase** decisions stay open (M6-0). No paid service was added.
- Deleting a record locally is not propagated by the one-off merge.
- Known limit: row-level security relies on a per-transaction setting; a SQL-injection bug in the DAL could change it. The DAL is
  parameterised only.

## Continuous sync (M6-D client)
Opt-in per device: Account and backup → "Keep this device in sync". Core rules are in `lib/store/sync.ts` (pure) and
`lib/store/sync-engine.ts`; the React side is `components/layout/useSync.ts`, with the header indicator in `EditorHeader`.
- Change detection by content fingerprint against the last agreed state; deletions are sent as tombstones.
- Remote edit + unchanged local → take it. Both edited the same document → the remote text is kept as a "(conflicted copy)" and the
  local text is pushed on top; no text is lost, nothing is overwritten silently. Other records: later `updatedAt` wins. An edit
  beats a deletion.
- The read-merge-write of the library is one synchronous step, so typing during a request is never overwritten.
- Statuses: Syncing, Synced, Offline, Sync failed · Retry, Sign in to sync. Retries back off to 5 minutes; reconnecting, returning to the
  tab, and a minute timer all trigger a pass; edits trigger one after 3 seconds of quiet.
- Tests: `tests/sync-core.test.ts` (pure), `tests/db/sync.test.ts` (two devices on a real database, including offline, in-flight edit,
  conflict, deletion vs edit, isolation, chunking), `qa/e2e24-sync.mjs` (two browsers on one account; needs a database, skips otherwise,
  not in the default matrix).
- Limits: a pull returns everything since the cursor in one response; PDF files are not synced; two devices that rename the same
  non-document record resolve by timestamp (clock skew can pick the older edit).

## PDF storage (M6-E)
Bytes live in an `ObjectStore` (`lib/server/objects/store.ts`; the only implementation is a directory, `SCHOLARA_OBJECT_DIR`, default
`.local/objects`, so nothing paid). Keys are `u/<user id>/pdf/<file id>`, built server-side from the session and a validated id.
- Routes: `GET /api/files` (list, usage, allowance), `PUT|GET|DELETE /api/files/<id>`. A file's record is pushed first (normal sync);
  the upload must match the record's size and SHA-256 and look like a PDF; downloads are attachments with `nosniff` and a sandbox
  CSP. Allowance per account: `SCHOLARA_USER_QUOTA_MB` (default 500). Account deletion removes the account's directory.
- Client (`lib/store/pdf-sync.ts`): runs after each library sync. Upload what exists only here, download what exists only there
  (verified by SHA-256 before it is stored), delete on one side only what was seen on both, never delete something never synced.
  A receiving device reads the text itself, so text always matches the bytes. Evidence keeps pointing at the same file id and page.
- Tests: `tests/db/files.test.ts` (9, isolation, hash/size/type, quota, traversal, deletion, account deletion), `tests/pdf-sync.test.ts`
  (8), `qa/e2e25-pdf-sync.mjs` (two browsers, with a database; skips otherwise).
- Limits: whole-file requests (50 MB cap, held in memory); no resumable uploads; if a device's browser cannot compute SHA-256
  (non-HTTPS, non-localhost) its uploads are refused by the hash check and stay local; extracted text is not uploaded.

## Account-backed AI conversations (M6-F)
Opt-in, **separate from library sync** (a conversation can contain excerpts of documents and sources): Account and backup →
"Save my AI conversations to my account". Off by default; nothing is stored while off.
- Server: `conversations` / `messages` tables (message body = the app's own `StoredMessage` JSON, validated with the same
  `validMessage` the app uses), routes under `/api/conversations`, owner-only, same-origin, rate-limited. Limits: 2000 conversations,
  500 messages each, 64 KB per message, 50 MB total. Restored messages are byte-for-byte what was stored, including the citation and
  statement snapshots, the context report (what was sent), and synthesis sections.
- Client: the in-memory store stays the source of truth on the page; with saving on, `createPersistentStore` queues each write in
  order and retries with backoff (offline-safe); a 401 pauses it; a write the server will never accept is dropped and counted. The
  queue is in memory only, so conversation text is not written to browser storage. Opening a document restores its latest saved
  conversation; "Earlier conversations about this document" lists and reopens the others.
- Account export includes the conversations. Deleting the account removes them.
- Tests: `tests/db/conversations.test.ts` (9), `tests/ai-persistent-store.test.ts` (7), `qa/e2e26-ai-persist.mjs` (needs a database and
  `AI_PROVIDER=mock`).
- QA note: sign-ups are limited to 10 per hour per address by the persistent rate limiter; when running the database e2e suites
  repeatedly, clear it: `psql "$(scripts/dev-postgres.sh url)" -c "delete from rate_limits"`.
- Limits: a conversation edited on two devices at once is not merged (each device appends; messages are keyed by id, so both
  sets of messages end up in it, ordered by arrival); no per-conversation delete button in the UI yet (the API supports it).
