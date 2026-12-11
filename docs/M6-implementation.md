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
