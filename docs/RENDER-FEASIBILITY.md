# Render Free feasibility (assessment only, nothing deployed)

Date: 2026-12-12. Render facts are quoted from render.com/docs/free, /pricing, /node-version (read 2026-12-12).

## Verdict
Scholara runs on Render Free as a conventional Node web service **with no change to application source**. Only two new
files were added (`Dockerfile.render`, `.dockerignore`); the Cloudflare setup is untouched. Measured locally under Render
Free's limits (0.1 CPU, 512 MB; native arm64 image of the same Dockerfile, local Postgres):

| Measurement | Result |
|---|---|
| Container start to first answer | 14 s |
| Memory after sign-up and 5 sign-ins | 143 MiB of 512 |
| Sign-up (server-side scrypt, N=2^15) | 1.8 s |
| Sign-in, right password, 5 runs | 1.6 - 2.4 s |
| Sign-in, wrong password | 1.5 s (401) |
| `/api/auth/me` (warm) | 0.09 s |

No CPU limit is enforced per request, so the strong server-side hashing stays as designed. Concurrent sign-ins would queue
behind each other (0.1 CPU); `SCHOLARA_AUTH_MODE=client` removes that load if it ever matters.
Not measured: the real Render service, Groq streaming through Render's proxy (no documented response-duration cap was found),
the amd64 image running on Render.

## Feature compatibility
| Feature | On Render Free |
|---|---|
| Registration, login, sessions, reset | Works. scrypt on the server (default mode). |
| Neon connections | Works. The normal global pg pools are fine on Node (the per-request pools were a Workers workaround, not needed). |
| Groq chat and streaming | Works in principle (plain Node streaming); to be tested after deploy. |
| Projects, documents, conversations, sources, sync | Works (same code and database as the Workers test). |
| PDF files in the cloud | **Not available**: free disks are ephemeral. Use `SCHOLARA_OBJECT_STORE=none` (PDFs stay in the browser, as on Workers) or R2 if it activates without a card. |
| On-device semantic search | Works (browser side; the model asset is not removed here). |
| Email verification and reset | Resend uses HTTPS, so Render's blocked SMTP ports (25, 465, 587) do not matter. Needs `RESEND_API_KEY`, `SCHOLARA_MAIL_FROM`, `SCHOLARA_APP_URL`. |
| Background or scheduled tasks | None exist. `cleanupOrphans` is never scheduled (it only matters with R2). |

## Cloudflare-specific pieces
None in application source. Cloudflare exists only in `scripts/workers-preview.sh`, `scripts/workers-secrets.sh`, the
`.local/workers-preview` copy and docs. `SCHOLARA_AUTH_MODE=client` and `SCHOLARA_OBJECT_STORE=none` are generic settings.

## Render Free limits (official)
- 0.1 CPU / 512 MB RAM. 750 free instance hours per workspace per month (one service can run all month; exhausted = free services suspended).
- Spins down after 15 minutes without inbound traffic; about one minute to start again. Neon also suspends after 5 minutes, so a first request after idle can take longer.
- Ephemeral filesystem; persistent disks are not available on Free. Render may restart a Free service at any time.
- Outbound bandwidth: 5 GB per month included; with **no payment method** Render suspends the free services for the rest of the month instead of billing.
- Builds: 500 build minutes per month; with no payment method new builds are disabled when used up. Not relevant if we deploy a prebuilt image.
- "Do not use them for production applications"; Hobby is described as for personal projects and prototypes.
- Outbound SMTP ports blocked. Render may suspend a Free service that makes "an uncommonly high volume" of external requests (we make few).
- Not found in the official pages: whether sign-up asks for a card, request timeouts, streaming duration, commercial-use terms.

## Cost and card
$0/month. Sign-up requirement is **not stated in the docs**: if Render asks for a payment method at any point, stop. Do not add one:
without it, overage means suspension, never a charge.

## The deployment problem to decide
Render deploys from a Git host or from a registry image. We have a rule not to push to GitHub, so the plan is a **prebuilt image**
("Deploy an existing image from a registry", supported for web services; free instance type for images is only confirmed by
third-party guides, to be checked in the dashboard). Docker Hub's free plan allows one private repository.
The image contains source and build output but no secrets (`.dockerignore` excludes env files; verified: 0 env files in the image).
All secrets are set as environment variables in the Render dashboard.

## Steps (nothing run yet)
1. Create a Render account (no card; stop if asked) and a free Docker Hub account with one **private** repository `scholara`.
2. Build and push: `docker build --platform linux/amd64 -f Dockerfile.render -t <user>/scholara:test1 .` then `docker push <user>/scholara:test1`
   (needs `docker login`, run by you).
3. Render: New > Web Service > Existing image; image URL, registry credentials (a read-only Docker Hub token), **Free** instance type.
4. Environment variables: `SCHOLARA_DATABASE_URL_APP`, `SCHOLARA_DATABASE_URL_AUTH`, `GROQ_API_KEY`, `SCHOLARA_OBJECT_STORE=none`.
   Enter them in the dashboard yourself; they come from `.env.neon-app` and `.env.local`.
5. Run `qa/workers-live.mjs`, `qa/live-groq.mjs` and suites e23/e24 with `BASE=<service URL>`; measure sign-in latency and a streamed answer.
