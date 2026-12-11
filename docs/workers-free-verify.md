# Verifying Scholara on Cloudflare Workers Free (the one check that cannot be done locally)

Local workerd reports `cpu_time_ms: 0` for every request and does not enforce the Free plan's **10 ms CPU per request** limit, so whether the app stays inside it is only knowable on a real Free-plan Worker. Everything else has been tested (see `docs/M6-workers-spike.md` and `docs/FREE-TIER.md`).

What is already done to make the check likely to pass:
- Password stretching moved to the browser (`SCHOLARA_AUTH_MODE=client`): PBKDF2-SHA256, 1,000,000 iterations, then a salted HMAC on the server. Measured server cost in sign-in: about 0.43 ms of Node CPU per request, against about 40 ms for scrypt.
- No cloud PDF storage (`SCHOLARA_OBJECT_STORE=none`): PDFs stay on each device, nothing is reported as an error.
- Per-request database connections, Cache Components off, the 25.6 MiB WASM asset removed (applied only in the generated copy by `scripts/workers-preview.sh`).

Why not Web Crypto PBKDF2 on the Worker itself: in local workerd 600,000 iterations took about 39 ms and 100,000 about 8 ms, both at or over a 10 ms budget before any other work, and published reports say the production runtime caps PBKDF2 at 100,000 iterations (below the 600,000 that OWASP recommends). Hashing in the browser avoids both limits without weakening anything.

## Steps (free account, no card; nothing here upgrades or bills)
1. Create the free accounts yourself: Cloudflare (Workers), Neon (database), and optionally Resend. Do not enter a card anywhere. If any page insists on one, stop.
2. `scripts/workers-preview.sh build` (creates `.local/workers-preview`, nothing deployed).
3. In `.local/workers-preview`: `npx wrangler login`, then set secrets with `npx wrangler secret put <NAME>` for `SCHOLARA_DATABASE_URL_APP`, `SCHOLARA_DATABASE_URL_AUTH` (Neon **pooled** connection strings for the two roles; run `npm run db:migrate` against Neon first with the owner URL), `SCHOLARA_AUTH_MODE` (value `client`), `SCHOLARA_OBJECT_STORE` (value `none`), `GROQ_API_KEY` (free key), and optionally `RESEND_API_KEY`, `SCHOLARA_MAIL_FROM`, `SCHOLARA_APP_URL`.
4. `npx wrangler deploy` publishes to a `*.workers.dev` address on the Free plan. This is a test deployment, not production.
5. In a second terminal run `npx wrangler tail` while you sign up, sign in, sync, and ask the AI a question. Look for `Exceeded CPU` / error 1102 and for each request's CPU time. A pass means no CPU errors across those actions.
6. If it fails, send me the `wrangler tail` output; the fallback is another free host (see `docs/FREE-TIER.md`).
