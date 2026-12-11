# Cloudflare Workers compatibility spike

Scope: evaluate only. Nothing was deployed, the production build setup (`next build` / `next start`) is unchanged, and no repository code was changed for Workers. The work was done in throwaway copies of the repository (Next 16.5.0, React 19.3.1, Node 22.14.0, wrangler 4.172, `@opennextjs/cloudflare` 1.20.20), run locally in workerd with `wrangler dev` against the private dev Postgres over TCP, with `AI_PROVIDER=mock` and the R2 store pointed at the signature-checking fake.

## Result in one line
OpenNext on Workers is **viable with two required changes** and one asset problem. With those applied in the copy, the account, sync, AI-persistence, PDF and full-journey browser suites pass in Chrome and WebKit. Production adoption needs a separate decision (database host, and the changes below).

## What worked
- `opennextjs-cloudflare build` succeeds on Next 16.5 (supported range: 16.4.5 and later). Worker bundle: about 1.0 MiB gzipped (4.8 MiB raw) by `wrangler deploy --dry-run`, inside the free plan's 3 MiB limit.
- Sign-up, scrypt hashing, sessions and cookies, Postgres over TCP (`pg` with `nodejs_compat`), row-level security paths, sync push and pull.
- Streaming AI responses (mock provider) and saved conversations.
- PDF storage through the R2 store (signed URLs and the through-the-server path), pdf.js assets.
- Browser results against the preview (BASE=http://127.0.0.1:8787): e24 sync 18/18, e26 AI persistence 18/18, e27 full journey 27/27 in Chrome and WebKit; e25 PDF sync 12/12 in Chrome. e23 8/9 in Chrome: the single failure is the check that expects "no server database", which cannot hold because the preview has one.

## Required changes (not made in the repository)
1. **Database connections must not be shared between requests.** `lib/server/db/scope.ts` keeps module-level `pg` pools. Workers cannot reuse I/O objects across requests, so after the first few requests calls hang ("Worker's code had hung"). A fresh pool per call with `idleTimeoutMillis: 1` fixed it completely (8 rounds of me/pull/push all 200). A production design would use Hyperdrive or a per-request client. Hyperdrive and the hosted Postgres are cost/provider decisions not yet made.
2. **Cache Components must be off.** The app sets `cacheComponents: true` (and `partialPrefetching`). On Workers the page route hung and returned 500; OpenNext warns that Cache Components are not fully supported yet (opennextjs/opennextjs-cloudflare#1318). With `cacheComponents: false` pages render and every suite above passes. Turning it off in the real app is a build-config change that needs its own review and test run.
3. **Filesystem object storage cannot run.** `mkdir` is not permitted in Workers, so the local-disk store fails (six e25 checks failed until R2 was configured). R2 is therefore mandatory on Workers; that is already the plan.

## Other findings
- **Asset too large:** the onnxruntime WASM (`ort-wasm-simd-threaded.asyncify…wasm`, 25.6 MiB, used by on-device embeddings) exceeds the 25 MiB per-asset limit, so `wrangler dev` refused to start. For the spike the file was deleted from the copy's assets, which means the semantic-search runtime was not exercised on Workers. A real deployment would host that file elsewhere (for example an R2 public path or another CDN) or trim it.
- `X-Forwarded-For` trust (rate limiting): on Workers the trustworthy header is `CF-Connecting-IP`; the current code trusts `X-Forwarded-For`. Decide before any public deployment.
- Background sync, `online`/visibility triggers and the 60 s timer are client-side and were unaffected. No scheduled work exists server-side yet; orphan cleanup would need a Workers cron trigger (free) or an external scheduler.
- The preview ran with a local database and a local fake of R2; real R2 behaviour (CORS rule, latency) and real Hyperdrive/Postgres behaviour are unverified.

## vinext (evaluated separately)
Current published version is 1.4.8 (peer deps: Vite 8, React 19.3.1, `@vitejs/plugin-rsc`). `vinext init --platform=cloudflare` produced a Vite config in a separate copy, but `vite build` failed to load the config: `@cloudflare/vite-plugin` needs `zlib.createZstdDecompress`, which this machine's Node 22.14.0 lacks. A retry under a newer Node was not run (the command that would download one was blocked by the environment's safety check). **vinext is therefore unverified**; retry on Node 22.15+ or later if wanted. As an independent reimplementation of the Next API it would also need its own coverage of `cacheComponents` and the server routes.

## Recommendation
Keep the current Node build as the production path. If Workers is pursued, do it as its own milestone: choose the Postgres host and connection method (Hyperdrive or per-request client), move the WASM asset, review the `cacheComponents` setting, switch to `CF-Connecting-IP`, then rerun this matrix against a preview. No paid plan or deployment is implied by any of this.
