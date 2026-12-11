# Provider setup: email (Resend) and PDF storage (Cloudflare R2)

Free tiers only. Nothing here enables billing; the code has caps that keep usage inside the free allowance. Production deployment is not part of this document.

## Email: Resend

Used for address confirmation, password reset and the "password changed" notice. Behind a `Mailer` interface (`lib/server/mail/mailer.ts`); Resend is one implementation (a single HTTPS call, no SDK).

| Variable | Purpose |
|---|---|
| `RESEND_API_KEY` | Server-side only. Never sent to the browser. |
| `SCHOLARA_MAIL_FROM` | e.g. `Scholara <noreply@your-domain>`. The domain must be verified in Resend before real delivery. |
| `SCHOLARA_APP_URL` | Base URL used in emailed links (default `http://localhost:3000`). |
| `SCHOLARA_MAIL_MODE=console` | Development only: print messages instead of sending. Ignored in production. |
| `SCHOLARA_MAIL_MODE=file`, `SCHOLARA_MAIL_DIR` | Browser tests only: write messages to `<dir>/outbox.jsonl` instead of sending. Ignored when a Resend key is set. Tokens are readable in that file, so never use it on a real server. |
| `SCHOLARA_MAIL_DAILY_MAX` / `SCHOLARA_MAIL_MONTHLY_MAX` | Send caps (defaults 90 and 2900, under Resend's 100/day and 3000/month). |

Behaviour: verify tokens last 24 h, reset tokens 1 h, both single-use, stored only as SHA-256, and carried in the URL fragment (`/#verify=…`, `/#reset=…`). A new link cancels the earlier one. Reset answers identically for known and unknown addresses, ends every session and notifies the owner. Requests are rate limited per account, address and source. With no key configured, sign-up still works and reset reports that email is unavailable. Tests use the memory mailer or a mocked `fetch`; none send email.

Steps: create a Resend account (free), add and verify your sending domain (DNS records), create an API key, set the variables above on the server.

## PDF storage: Cloudflare R2

Selected when all four are set; otherwise the local-disk store (`SCHOLARA_OBJECT_DIR`) is used.

| Variable | Purpose |
|---|---|
| `R2_ACCOUNT_ID` | Cloudflare account id. |
| `R2_BUCKET` | Bucket name. Keep it **private** (no public access, no custom public domain). |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | An R2 API token scoped to that bucket (Object Read & Write). Server-side only. |
| `R2_ENDPOINT` | Optional, local testing only: point at an S3-compatible fake instead of Cloudflare. Leave unset in real use. |
| `SCHOLARA_USER_QUOTA_MB` | Per-account allowance (default 500). 50 MB per file. |

Flow: the browser asks the server for a five-minute signed PUT URL (allowance checked first), uploads straight to R2, then calls `complete`; the server reads the object back and keeps it only if size, `%PDF-` header and SHA-256 match the record, otherwise deletes it. Downloads use a two-minute signed GET URL. Credentials never reach the browser. If the browser cannot reach R2 directly, upload and download fall back to passing through the server. Transient failures retry with backoff. Object keys are `u/<userId>/pdf/<fileId>`; ownership and metadata live in the database, so source ids, page references and evidence links are untouched.

Browser access needs a CORS rule on the bucket allowing `PUT` and `GET` from your app origin, with `Content-Type` allowed. Without it the app uses the server path.

Orphan cleanup: `cleanupOrphans()` in `lib/server/objects/orphans.ts` deletes objects no live record refers to (older than a one-hour grace period; `dryRun` available) and reports records whose bytes are missing. Run it on a schedule.

## Verification status

Verified: SigV4 signing against the AWS-documented presigned-URL vector; the R2 client, signed flow, tamper/expiry/other-account refusals, orphan cleanup and account deletion against a local signature-checking S3 fake. **Not verified against real R2 or real Resend** (no credentials in this environment); first real use should be a small manual check of upload, download, CORS and one delivered email.

## Hosting-related settings
| Variable | Purpose |
|---|---|
| `SCHOLARA_AUTH_MODE=client` | The browser stretches the password (PBKDF2-SHA256, 1,000,000 iterations) and the server verifies a salted HMAC of the result. For hosts with a small CPU budget. Default `server` (scrypt on the server). A deployment uses one mode; accounts made in the other mode must reset their password. |
| `SCHOLARA_OBJECT_STORE=none` | No cloud PDF storage; PDFs stay on each device. For hosts with no disk and no free object store. |
