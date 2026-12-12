# Verifying Scholara on Cloudflare Workers Free (the one check that cannot be done locally)

Local workerd reports `cpu_time_ms: 0` for every request and does not enforce the Free plan's **10 ms CPU per request** limit, so whether the app stays inside it is only knowable on a real Free-plan Worker. Everything else has been tested (see `docs/M6-workers-spike.md` and `docs/FREE-TIER.md`).

What is already done to make the check likely to pass:
- Password stretching moved to the browser (`SCHOLARA_AUTH_MODE=client`): PBKDF2-SHA256, 1,000,000 iterations, then a salted HMAC on the server. Measured server cost in sign-in: about 0.43 ms of Node CPU per request, against about 40 ms for scrypt.
- No cloud PDF storage (`SCHOLARA_OBJECT_STORE=none`): PDFs stay on each device, nothing is reported as an error.
- Per-request database connections, Cache Components off, the 25.6 MiB WASM asset removed (applied only in the generated copy by `scripts/workers-preview.sh`).

Why not Web Crypto PBKDF2 on the Worker itself: in local workerd 600,000 iterations took about 39 ms and 100,000 about 8 ms, both at or over a 10 ms budget before any other work, and published reports say the production runtime caps PBKDF2 at 100,000 iterations (below the 600,000 that OWASP recommends). Hashing in the browser avoids both limits without weakening anything.

## Steps (free accounts, no card; nothing here upgrades or bills)
Run from the project root (`cd ~/Desktop/Scholara`). If any page asks for a card or offers a paid plan as a required step, stop and tell me.

**A. Accounts (you, in the browser).** Cloudflare (Workers), Neon (Free plan), Groq (free key). Resend is optional for this test (without it sign-up still works and reset reports "email not set up").

**B. Neon database (once).** In the Neon console create a project, then copy the *direct* (non-pooled) connection string of the owner role as `OWNER_URL`.
```
SCHOLARA_DATABASE_URL='<OWNER_URL>' node --experimental-strip-types --disable-warning=ExperimentalWarning --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/migrate.mjs up
```
The migration creates two login roles with no password. Give them passwords in the Neon SQL editor (use two long random values):
```
alter role scholara_app  password '<APP_PASSWORD>';
alter role scholara_auth password '<AUTH_PASSWORD>';
```
Then build the two application URLs from Neon's **pooled** host (the one with `-pooler` in its name), keeping `?sslmode=require` and removing `channel_binding=...` if present:
`postgres://scholara_app:<APP_PASSWORD>@<pooled-host>/<dbname>?sslmode=require` and the same with `scholara_auth` / `<AUTH_PASSWORD>`.
(Not verified: the migrations on Neon's non-superuser owner, and the app's TLS connection to Neon from a Worker. My local tests used a local, non-TLS Postgres. If the migration or the first sign-up fails, send me the error.)

**C. Build and deploy the test Worker.** (Local `.env*` files are excluded from the copy, and the build refuses to continue if one is present, so none of your local settings reach the Worker.)
```
scripts/workers-preview.sh build
cd .local/workers-preview
npx wrangler login
npx wrangler deploy
```
`wrangler deploy` prints a `https://scholara.<your-subdomain>.workers.dev` address. Deploying with no secrets yet is fine.

**D. Secrets** (three values; each command prompts for the value, which is not echoed. Never paste them into chat, a file in the project, or the command line):
```
npx wrangler secret put SCHOLARA_DATABASE_URL_APP
npx wrangler secret put SCHOLARA_DATABASE_URL_AUTH
npx wrangler secret put GROQ_API_KEY
```
`SCHOLARA_AUTH_MODE=client` and `SCHOLARA_OBJECT_STORE=none` are not secrets; the build script writes them into the generated Worker config as plain settings. `SCHOLARA_APP_URL` is only used in emailed links and is not needed while Resend is not configured.

**E. Measure.** In one terminal (inside `.local/workers-preview`):
```
npx wrangler tail --format json | tee ../tail.jsonl
```
In a browser on the workers.dev address, do this in order: sign up; sign out; **sign in with a deliberately wrong password once** (it must say the email or password is wrong); sign in correctly; create a project and a document and type a little; turn on sync (Settings → Account) and wait until it says Synced; open the AI panel and ask one question (a real Groq answer); import one PDF; refresh the page. Stop `tail` with Ctrl-C, then from the project root:
```
python3 scripts/summarize-tail.py .local/tail.jsonl
```

**Confirm the plan.** In the Cloudflare dashboard open Workers & Pages → Plans (or Billing) and check it says **Workers Free** with no payment method on file and no paid subscription. Send me a screenshot or the words shown. `npx wrangler whoami` shows the account only, not the plan.

**F. Send me:** (1) the output of that command, (2) any red error text from the browser, (3) from the Cloudflare dashboard, Workers & Pages → scholara → Metrics, the **CPU time p50 and p99** numbers and the count of "Exceeded CPU" errors (this is the authoritative number if the tail does not report CPU), (4) the first error if migration, sign-up or sign-in fails.
A pass means no `exceededCpu` outcomes and no CPU-limit errors across those actions.

**G. Cleanup after the test:** `npx wrangler delete` (removes the Worker; free), and delete the Neon project if you do not want to keep it.
