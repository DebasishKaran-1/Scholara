# M6-0 decision record (implementation basis for M6)

Decided within the approved roadmap (sections 3 and 4) so that building could start. Items that need money or an external account are marked **OPEN** and are not blocking the code.

| Topic | Decision | Basis |
|---|---|---|
| Database | PostgreSQL, plain SQL migrations, no ORM. | Roadmap 3.7 |
| Driver | `pg` (node-postgres), the only new runtime dependency of M6. | Roadmap 4.2; one driver, no SDK types in `lib/` |
| Platform | Portable Postgres. Supabase stays a candidate: everything here is standard Postgres (RLS by `current_setting`, no Supabase API used), so Supabase's database is a connection string away. Supabase Auth/Storage are **not** used; auth and storage sit behind our own interfaces. | Roadmap 4.2 conditions "replaceable interfaces behind thin wrappers" |
| Hosting | **OPEN** (needs your approval of a plan). Development and tests use a private local Postgres started by `scripts/dev-postgres.sh` (own data directory and port, never any other Postgres on the machine). | Roadmap 4.2 |
| Isolation | Three layers: DAL takes a verified user id only through `withUser`; RLS (FORCE) on every data table for a non-owner role; object keys prefixed by user id. Three roles: owner (migrations), `scholara_app` (data, subject to RLS), `scholara_auth` (users and sessions only, no data tables). | Roadmap 3.10 |
| Auth | Email and password. Passwords hashed with scrypt (`node:crypto`, no custom primitive), per-user random salt, constant-time compare. Sessions are random 256-bit tokens; only their SHA-256 is stored; cookie is `HttpOnly`, `SameSite=Lax`, `Secure` when served over HTTPS; sliding expiry; server-side logout. Email verification and password reset use a `Mailer` interface with a console implementation; a real sender is **OPEN** (cost). | Roadmap 3.4, 6 M6-C |
| Sync | Revision cursor from a global sequence; last-write-wins per record; documents use optimistic concurrency and keep both versions on conflict; tombstones for every deletable record. | Roadmap 3.9 |
| Files | `ObjectStore` interface with a filesystem implementation for development; per-user key prefix. A hosted S3-compatible store is **OPEN**. | Roadmap 3.6 |
| AI key model | BYOK only (R5). No shared Groq key for hosted users. | Roadmap R5 |
| Migration | Idempotent batch import with a batch id, undo by batch, local data never touched. | Roadmap 3.8 |
| Cost | Zero so far. | R12 |
