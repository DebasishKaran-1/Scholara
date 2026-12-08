# Scholara M4-A: Architecture Decisions for Approval (A1–A12), Revision 3 (Groq Free tier)

**Status:** approved and implemented in M4-A (2026-12-08). A9 was rewritten to match the implementation, including the security correction that provider-reported limits never raise configured limits (see A9 and §8).

**What changed:** Revision 3 replaces Anthropic with **Groq's Free API tier** and a **$0 AI API budget**, as you instructed on 2026-12-08. Changes are tagged **[R3]**, and the change log is in §8.

**No paid AI, anywhere in the design:**
- no Anthropic or other paid provider;
- no paid fallback provider;
- no payment method or paid plan required;
- no automatic upgrade.

**What was not touched while preparing this revision:** application code, dependencies, API keys, the storage schema, project data and commits. No live API calls were made.

**Direction:** Scholara stays web-first. M4-A adds no desktop framework, database, embeddings, RAG pipeline or UI redesign.

**Sources:** Groq's official docs, listed under [Sources](#sources), read on 2026-12-08; the Next.js 16.5 docs bundled in `node_modules/next/dist/docs/`; MDN, WebKit and web.dev for browser storage; and the codebase.

**Labels used throughout:**
- **Verified:** stated on an official page or seen in the code.
- **Assumption:** our judgement, to be tested.
- **Unknown:** no source we read states it. No figure has been invented to fill the gap.

**Numbering:** **A1–A12** are decisions that need your approval. **S0–S11** are implementation and verification steps that follow from them; they are not separate decisions.

---

## Contents
1. [Background](#1-background)
2. [Decisions A1–A12](#2-decisions-a1a12)
3. [Proposed architecture](#3-proposed-architecture)
4. [M4-A steps (S0–S11)](#4-m4-a-steps-s0s11)
5. [Risks and open technical questions](#5-risks-and-open-technical-questions)
6. [Sources](#sources)
7. [Approval checklist](#7-approval-checklist)
8. [Change log](#8-change-log)

---

## 1. Background

### 1.1 [R3] Groq models (Verified: models and deprecations pages)

**Production text models:**

| Model ID | Developer | Context window | Max completion | Note |
|---|---|---|---|---|
| `openai/gpt-oss-120b` | OpenAI | 131,072 | 65,536 | Production |
| `openai/gpt-oss-20b` | OpenAI | 131,072 | 65,536 | Production |
| `llama-3.3-70b-versatile` | Meta | 131,072 | 32,768 | Still listed as production, **but the deprecations page gives a shutdown date of 08/16/26, which has passed**. Replacement: `openai/gpt-oss-120b` or `qwen/qwen3.6-27b`. |
| `llama-3.1-8b-instant` | Meta | 131,072 | 131,072 | Still listed, **shutdown 08/16/26** (passed). Replacement: `openai/gpt-oss-20b`. |

**Preview text models.** Groq says these "should not be used in production environments":

| Model ID | Context window | Max completion | Note |
|---|---|---|---|
| `qwen/qwen3.8-27b` | 131,072 | 16,384 | A price is listed ($0.80 / $4.00 per million tokens). Free-plan availability: **Unknown**. |
| `openai/gpt-oss-safeguard-20b` | 131,072 | 65,536 | Safety model |
| `minimaxai/minimax-m2.7` | 196,608 | 131,072 | "Enterprise pricing" |
| `meta-models/muse-spark-open` | 131,072 | 131,072 | "Enterprise pricing" |

**Older models, already shut down:**
- `qwen/qwen3.6-27b`: shut down 09/14/26.
- `groq/compound` and `groq/compound-mini`: shut down 09/21/26.

### 1.2 [R3] Groq rate limits (from the rate-limits page)

**Verified:**
- **Limit types:** requests per minute (RPM), requests per day (RPD), tokens per minute (TPM) and tokens per day (TPD). Some organisations instead have separate input-token and output-token per-minute limits (ITPM/OTPM), shown on the account's **Limits** page. Whichever limit is reached first applies.
- **Scope:** "Rate limits apply at the organization level, not individual users." Every API key in a Groq organisation shares them.
- **Cached tokens:** "do not count towards your rate limits".
- **When a limit is exceeded:** the API returns **HTTP 429 Too Many Requests**, with these headers:

  | Header | Meaning |
  |---|---|
  | `retry-after` | Seconds to wait. Sent on 429 only. |
  | `x-ratelimit-limit-requests`, `x-ratelimit-remaining-requests` | Requests per day |
  | `x-ratelimit-limit-tokens`, `x-ratelimit-remaining-tokens` | Tokens per minute |
  | `x-ratelimit-reset-requests`, `x-ratelimit-reset-tokens` | When the limits above reset |

  The page says the example header values are "illustrative".
- **Paid upgrade:** "Upgrade to Developer plan to access higher limits."

**Published limits table:**

| Model | RPM | RPD | TPM | TPD |
|---|---|---|---|---|
| `openai/gpt-oss-120b` | 30 | 1K | 8K | 200K |
| `openai/gpt-oss-20b` | 30 | 1K | 8K | 200K |
| `qwen/qwen3.8-27b` | 30 | 1K | 8K | 200K |

**Ambiguous: which plan this table describes.**
- The page has "Free Plan Limits" and "Developer Plan Limits" tabs, but the table shown carries no plan label. The text above it says "the limits shown below are the base limits for the Developer plan".
- Against that, the models page lists the **Developer plan** for these models as "250K TPM, 1K RPM".
- **Assumption:** the 8K TPM / 200K TPD table is the Free plan, because it is far below the stated Developer figures.
- **How this gets settled:** the account's **Limits** page shows the real values. Scholara also reads the live `x-ratelimit-*` headers (A9 and A10).

**Not stated on any page we read:**
- whether the Free plan needs a payment method;
- whether anything can bill automatically;
- whether `qwen/qwen3.8-27b` is available on the Free plan.

### 1.3 [R3] Groq API features

**Verified:**
- **SDK:** the official JavaScript/TypeScript SDK is **`groq-sdk`**. Groq is "OpenAI-compatible", with base URL `https://api.groq.com/openai/v1`.
- **Streaming:** `stream: true` sends data-only server-sent events ending with `data: [DONE]`.
- **Output limit and stops:** the output-length parameter is `max_completion_tokens`; `max_tokens` is deprecated. `stop` accepts up to 4 sequences.
- **Usage reporting (non-streaming):** responses include `usage` with `prompt_tokens`, `completion_tokens`, `total_tokens` and timing fields.
- **Structured outputs:** `response_format` with `json_schema` (`strict: true` for constrained decoding) on the gpt-oss models. **"Streaming and tool use are not currently supported with Structured Outputs."**
- **Documents and citations:** the Chat Completions request has a `documents` field ("Each document contains text that can be referenced by the model") and a `citation_options` field (`enabled` or `disabled`; "the model will include citations for information retrieved from provided documents").
- **Errors:**

  | Code | Meaning (from the errors page) | Retry advice |
  |---|---|---|
  | 429 | Too many requests | "respect rate limits" |
  | 498 | "Flex tier is at capacity" | Try later |
  | 502 | Server error | "retrying the request might resolve it" |
  | 503 | Server error | "Wait before retrying" |

  Server errors are not charged.

**Unknown:**
- **Documents and citations:** the shape of a `documents` item, the shape of the citations returned in responses and in streamed chunks, and which models support the feature. The relevant sections of the API reference were collapsed and could not be read.
- **Streamed usage:** whether `stream_options.include_usage` is supported, and where usage appears in a stream.
- **Token counting:** no token-counting endpoint is documented.

### 1.4 [R3] Groq data handling

**Verified** (the "Your Data in GroqCloud" page and the privacy policy):
- **Inputs and outputs:** not retained by default. Usage metadata is always collected.
- **Inference logs:** may be kept "up to 30 days" to troubleshoot reliability problems or investigate suspected abuse. You can opt out under **Data Controls**.
- **Zero Data Retention:** "All customers may enable Zero Data Retention". It disables features that need retention, such as batch and fine-tuning.
- **Location:** data is stored in Google Cloud Platform in the **United States**.
- **Governing terms:** customer data falls under the Groq Services Agreement and DPA. The privacy policy "does not apply" to it.

**Unknown:**
- whether API data is used for training (not stated on either page);
- your organisation's actual Data Controls settings.

### 1.5 Hosting and streaming (Verified; unchanged from Revision 2)

**From the Next.js 16.5 docs:**
- **Self-hosting:** `next start` or Docker supports **all** Next.js features.
- **Buffering:** proxies and compression can buffer a stream. nginx needs `X-Accel-Buffering: no`.
- **Compression:** `next start` gzips by default, and gzip "can buffer chunks".
- **Safari/WebKit:** "buffers streaming responses until 1024 bytes have been received".
- **Duration:** a stream ends at `maxDuration`.
- **Bind address:** `next dev` and `next start` default to `-H 0.0.0.0`, which is reachable from the network.

**From the hosts' own docs:**

| Host | Request duration limit | Request body limit |
|---|---|---|
| Vercel | 300 s (Hobby), 800 s (Pro/Enterprise) | 4.5 MB |
| Netlify | Streaming functions stop at **60 s** | Not checked |
| Cloudflare Workers | No wall-clock limit while the client stays connected; 5 min CPU (paid) | Not checked |
| Render, Fly.io, Amplify | **Unknown** | **Unknown** |

### 1.6 Browser storage (Verified; unchanged)

- **Quota:** per origin. Roughly 60% of disk on Chromium and Safari. On Firefox, best-effort storage gets the smaller of 10% of disk or 10 GiB.
- **`localStorage`:** about 5 MiB.
- **Eviction:** removes **the whole origin**.
- **Safari:** deletes script-written storage after 7 days without user interaction (installed home-screen apps are exempt).
- **`persist()`:** Firefox asks the user; Chromium and Safari decide automatically.
- **Scholara today:** handles `QuotaExceededError` reactively in `pdf-store.ts` and `pdf-import.ts`.

---

## 2. Decisions A1–A12

### A1. [R3] Provider architecture
- **Decision:** which provider, and how it is integrated.
- **Recommendation:**
  - Use Groq through its official **`groq-sdk`** package, behind Scholara's own **`AiProvider`** interface.
  - Build two implementations:
    - **`GroqProvider`**, server-only, which streams chat completions;
    - **`MockProvider`**, deterministic, with timed streams and scripted errors (429 with `retry-after`, 498, 5xx, cut-off streams), used by **every** automated test.
  - **No other provider is configured.**
  - The dependency is installed in M4-A only after this decision is approved.
- **Rationale:** it's Groq's official client, and the interface keeps Scholara independent of the provider.
- **Alternatives:**
  - Plain `fetch` against the OpenAI-compatible endpoint. No dependency, but we would maintain our own SSE parsing and error types.
  - The `openai` package pointed at Groq's base URL.
  - The Vercel AI SDK.
- **Trade-offs:** one new dependency.
- **Risks:** the SDK's default retry and timeout behaviour is **Unknown**. S7 configures it explicitly (A9 and A10).
- **Facts:**
  - **Verified:** the package name, OpenAI compatibility and the base URL (§1.3).
  - **Unknown:** the SDK's defaults.

### A2. [R3] Model selection
- **Decision:** which Groq Free-tier model to use for chat and synthesis.
- **Recommendation:**
  - **`openai/gpt-oss-120b`** for both research chat and synthesis.
  - Make the model configurable (`AI_CHAT_MODEL`, `AI_SYNTHESIS_MODEL`). **`openai/gpt-oss-20b`** is the documented lighter alternative.
- **Rationale:**
  - It is a **production** model, not a preview.
  - It is the largest production text model not past its shutdown date.
  - It supports a 131,072-token context, 65,536-token output and strict structured outputs.
  - It appears in the published 30 RPM / 1K RPD / 8K TPM / 200K TPD table.
- **Alternatives rejected:**
  - `llama-3.3-70b-versatile` and `llama-3.1-8b-instant`: the shutdown date has passed, even though the models are still listed.
  - `qwen/qwen3.8-27b`: preview, priced, and Free-plan availability unknown.
  - Other preview models: "Enterprise pricing", or a safety model.
- **Trade-offs:**
  - One model serves both tasks.
  - Under the free limits, the 131K context can't be used in practice. A10 explains why.
- **Risks:**
  - Free-plan availability of `gpt-oss-120b` is likely but **not confirmed** (the plan label on the limits table is ambiguous, §1.2).
  - Model availability changes. Groq retired four models in 2026.
  - S0 asks you to check your account's **Limits** page. At runtime, Scholara shows Groq's error if a model is unavailable and **does not switch models or providers automatically**.
- **Facts:**
  - **Verified:** model IDs, limits and shutdown dates.
  - **Unmeasured:** answer quality and latency on Scholara's questions.
  - **Assumption:** the 8K TPM table is the Free plan.
  - **Unknown:** whether gpt-oss reasoning tokens count toward `max_completion_tokens` and the limits, and which reasoning-effort setting applies.

### A3. [R3] Security and access

**A3-L: Local development (M4-A to M4-C)**

| Item | Rule |
|---|---|
| Bind address | Both the development and production servers listen on **`127.0.0.1`** only (`-H 127.0.0.1`). The default `0.0.0.0` is reachable from the network. |
| API key | **`GROQ_API_KEY` lives on the server only.** It is stored in `.env.local` (already excluded by `.gitignore` `.env*`), read only in `server-only` modules, and never given the `NEXT_PUBLIC_` prefix. A bundle scan in S10 fails the build if the key or any `GROQ` variable appears in `.next/static`. |
| AI disabled until configured | AI stays **off unless `GROQ_API_KEY` is set on the server**. Without it, the route returns `not_configured` and the chat shows setup guidance. The key is never asked for or stored in the browser. |
| Origin check | Rejects requests from other origins. This is **browser-request protection, not authentication**. |
| Local token (optional) | Defence in depth only. It is **not production authentication**. |
| Getting a key | You create a free Groq account and key yourself. Scholara never asks for a payment method. |

**A3-P: Public deployment (outside M4)**
- **No publicly reachable AI endpoint** until two things exist:
  1. server-side authentication;
  2. reliable rate limiting with shared, persistent counters.
- Both need separate approval.

- **Rationale:**
  - Groq limits are per organisation. An exposed endpoint would let anyone use up your free quota.
  - It would also send your research through your account.
- **Alternatives:** a browser-held key, which was rejected because it exposes the key.
- **Trade-offs:** no remote access to the AI features.
- **Risks:**
  - QA suites written against `localhost` may not reach a server bound to `127.0.0.1` (§5). This is checked in S11.
- **Facts:**
  - **Verified:** the default bind address, `.env*` in `.gitignore`, and that only `NEXT_PUBLIC_` variables reach the browser.

### A4. Hosting approach (preserved)
- **Recommendation:**
  - **A host-neutral route:**

    | Setting | Value |
    |---|---|
    | `maxDuration` | 300 s |
    | First event | Sent immediately, padded past 1 KB |
    | Request body | At most 4 MB, enforced by the route |
    | Server state | None needed between requests |
    | Headers | `application/x-ndjson`, `Cache-Control: no-cache, no-transform`, `X-Accel-Buffering: no` |

  - **Host choice:** made later, behind A3-P. Netlify is excluded for long answers.
- **Rationale:** the design stays portable.
- **[R3] Note:** with `max_completion_tokens` capped by A10, answers will be short, so the 300 s limit is very unlikely to matter (**Assumption**: Groq's latency on Scholara's questions has not been measured).
- **Facts:** §1.5.

### A5. Research context retrieval (preserved)
- **Recommendation:**
  - Assemble context in the browser from the existing stores:

    | Material | Read from |
    |---|---|
    | Active document | `htmlRef` |
    | Selection | Untrimmed copy |
    | Project documents | `findDocument` |
    | Sources | `activeSources` and `sourcesForDocument` |
    | Evidence and notes | `evidence` and `evidenceForDocument` (notes kept separate) |
    | PDF pages | `readPages` |

  - Rank with keyword scoring (BM25-style), boosting items that are attached to, linked to or cited in the active document.
  - Everything stays in memory. **No embeddings or index.**
- **[R3] Consequence:** the free limits allow about 5,000 input tokens per request (A10). Ranking therefore matters even more. Only the top-ranked paragraphs and page excerpts fit, and everything left out is listed.
- **Risks:** with a small budget, recall suffers on broad questions. It will be measured during optional live testing (A12).
- **Facts:**
  - **Verified:** the helpers exist; 100 PDFs × 200 pages scan in about 200 ms.

### A6. Conversation storage (preserved)
- **M4-A/B:** a `ConversationStore` interface (§3) with an **in-memory implementation only**. **Persistence is deferred to M4-C** and needs separate approval.
- **Stored data:** citation references, plus a quote snapshot of up to 500 characters. One write per finished message.
- **Storage limits:**

  | Limit | Value |
  |---|---|
  | Messages per conversation | 500 |
  | Size of one message | 64 KB |
  | Storage per project | 25 MB |
  | Total | 50 MB, and never more than 10% of the `estimate()` quota |
  | Warning | At 80% of any limit |

- **`QuotaExceededError` handling:**
  - The answer stays on screen, marked "Not saved — storage full".
  - Existing data is never altered.
  - Export and Delete are offered as explicit user actions.
- **No eviction:** chat storage never deletes or evicts PDFs, extracted text, sources, evidence, documents, or the `scholara:v1` / `scholara-files` data. It never auto-deletes conversations either.
- **Export and import:**
  - `exportAll()` writes versioned JSON.
  - `importAll()` is idempotent by ID and validates its input.
  - Together they also form the future path to server-side storage.
- **[R3] History under the free limits:** later turns carry previous answers as plain text, and only as much as fits the A10 input budget. Typically that's the last 1–2 turns, condensed to their cited points. Each turn rebuilds its context.
- **Facts:**
  - **Verified:** §1.6.
  - **Assumption:** the limit values.

### A7. Persistent storage (preserved)
- `navigator.storage.persist()` is requested **only when you choose to**, through an explained settings action. The explanation covers:
  - it applies to all Scholara data;
  - the browser may refuse;
  - Firefox shows a prompt.
- It is **never requested automatically.** It would be built in M4-C or later, with UI approval.

### A8. [R3] Citation validation

The architecture is preserved and the format adapted. **Technical issue found:** the Anthropic native citation format that Revision 2 relied on (content blocks, block indices with an exclusive end, a guaranteed `cited_text`) does not exist on Groq. Groq documents `documents` and `citation_options` fields, but **not the shape of the citations it returns, or which models support them** (§1.3). We don't build on undocumented shapes.

**Recommended design (manifest-based, provider-neutral):**

1. **Passages.** The server labels every context unit with a short, unique ID in the prompt:
   - `[P1]`, `[P2]`, … for one PDF page excerpt, evidence excerpt, source abstract, draft paragraph or note.
   - Each label is recorded in a **per-request manifest**:

     ```
     P7 → {kind: "pdf", fileId, sourceId, page: 12, text}
     ```

2. **Model instructions.** The system prompt tells the model to cite only with `[P#]` markers, placed immediately after each claim, and never to write author names, years or page numbers itself.
3. **Server validation.** As the stream arrives, a parser extracts the `[P#]` markers. Each marker is checked against the manifest:
   - **Unknown ID:** removed and flagged "unverified reference".
   - **Known ID:** mapped to `{record, page}` and sent as a `citation` event attached to the preceding text span.
   - **Invented formats** such as "(Smith, 2020)" or `[P99]`: flagged.
4. **Browser re-validation.** Every displayed citation is re-checked against the live library (`resolveCitation`, `evidenceSourceState`, `pdfRefState`), so deleted, missing and removed items show their existing states. A citation is never redirected to another item.
5. **Display.**
   - The quote shown is **Scholara's own stored passage text** for that page or excerpt, never text the model generated.
   - The model's sentence is labelled **interpretation**.
   - Draft and note citations are labelled "your draft" / "your note" and never count as evidence.
   - Author and year come from `Source` (APA 7).
6. **Optional native feature.** Groq's native `documents` and `citation_options` are **not used** until their response shape is verified. If you opt in to live testing (A12), it can be evaluated there and adopted later with separate approval.

**What this guarantees, and what it doesn't:**
- Every displayed citation points to a real passage that was actually sent, and to the correct record and page.
- Precision is **per passage**, meaning a page or an excerpt, not a sentence.
- **It does not prove support.** The model can attach a valid marker to the wrong passage. This risk is **higher than with Revision 2's native citations**. The UI labels interpretation separately, and the documentation states that a valid citation is not the same as evidential support.

**Required tests** (all using `MockProvider` and recorded fixtures; no live calls):

| # | Test |
|---|---|
| T1 | Several citations in one answer pointing to **different pages of different PDFs** map to the right file and page |
| T2 | **A page split into several passages** (a long page excerpted twice) maps both to the same page; one claim cites several passages (`[P3][P5]`) |
| T3 | **Marker parsing edge cases**: markers split across stream chunks (`[P` / `12]`), adjacent markers, markers inside code or quotes, malformed `[P]` or `[P-1]`, and the first or last passage of the manifest (off-by-one ID mapping) |
| T4 | **Deleted source, missing evidence, removed PDF**: shown in their existing states, never redirected |
| T5 | **Wrong-page reference**: the model writes "p. 12" in text or cites a passage whose page differs from the claim. Pages always come from the manifest; free-text page numbers are flagged. |
| T6 | **Streaming citation events**: `citation` events appear in order, attached to the right text span; a stream cut off mid-marker leaves only validated citations |
| T7 | **Valid structure vs actual support**: a valid marker on an unrelated claim is shown as valid with an "interpretation" label. No "supported" badge appears anywhere. Documented as a known limit. |
| T8 | Citations of the draft or notes are labelled and excluded from evidence counts |
| T9 | Unknown IDs and IDs from a previous request's manifest are rejected |
| T10 | Made-up text such as "(Smith, 2020)" is flagged as an unverified reference |

- **Alternatives:**
  - Groq's native `documents` and citations (shape unknown);
  - structured JSON output with a citation field (not possible while streaming, §1.3);
  - matching quotes after the answer is written;
  - a second "judge" model call (doubles quota use).
- **Facts:**
  - **Verified:** streaming and structured outputs can't be combined, and the native citation shape is undocumented.
  - **Assumption:** gpt-oss will follow the marker instructions reliably enough. This is unmeasured.

### A9. [R3] Free-tier limits and privacy (revised: header-based limits, as implemented)
- **Decision:** how Scholara stays within Groq's free limits, handles 429s, protects privacy, and avoids paid usage. This section describes the approved header-based design **as implemented in M4-A** (`lib/ai/server/{config,limiter,chat,runtime,mock}.ts`), including the security correction made before the M4-A commit.

**$0 guarantees:**
- **No dollar budgets or Anthropic controls.** All of them have been removed.
- **No paid fallback.** No other provider is configured, and Scholara never switches provider or model automatically.
- **No payment method or plan upgrade** is requested, required or automated.
- **Free-plan guard (on by default).** See *Free-plan guard* below. Turning it off is an explicit setting (`AI_ALLOW_NON_FREE_PLAN=1`).

**Configured limits (the ceiling).** Read once from the server environment at start; restart to change them.

| Counter | Variable | Default (published free tier, `openai/gpt-oss-120b`) |
|---|---|---|
| Requests per minute | `AI_LIMIT_RPM` | 30 |
| Requests per day | `AI_LIMIT_RPD` | 1,000 |
| Tokens per minute | `AI_LIMIT_TPM` | 8,000 |
| Tokens per day | `AI_LIMIT_TPD` | 200,000 |

- These values can always be **lowered**.
- Against Groq with the free-plan guard on, values **above** the published free-tier figures are clamped to those figures. Raising them is possible only with the mock provider (`AI_PROVIDER=mock`, QA) or when the operator has turned the guard off.
- The configured values are a **ceiling** for the rest of the process's life: nothing reported by Groq can raise them (next item).

**Provider-reported limits (Groq response headers).** After every Groq response (success or error), Scholara reads:

| Header | Meaning (per Groq's docs) | Effect |
|---|---|---|
| `x-ratelimit-limit-requests` | requests per day | requests-per-day limit becomes `min(configured, reported)` |
| `x-ratelimit-limit-tokens` | tokens per minute | tokens-per-minute limit becomes `min(configured, reported)` |
| `x-ratelimit-remaining-requests` + `x-ratelimit-reset-requests` | requests left today, time to reset | no request is sent while the remaining count is 0, until the reported reset (UTC midnight if no reset is given) |
| `x-ratelimit-remaining-tokens` + `x-ratelimit-reset-tokens` | tokens left this minute, time to reset | no request is sent whose reservation exceeds the remaining tokens, until the reported reset (60 s if none) |
| `retry-after` (on 429) | seconds to wait | see *When Groq answers 429* |

- **Security correction (Item 1):** provider-reported limits can only **tighten** Scholara's limits. A lower report lowers the effective limit; a later, higher report brings it back up only as far as the configured value, never above it. This holds with the guard on or off. A unit test enforces it.
- **Only Groq's responses are read.** The limiter receives headers exclusively from the provider's HTTP response (`upstream.headers`, or the headers of a provider error). **No request header sent by a browser or other client is ever passed to the limiter**, so a client cannot raise, reset or bypass any limit. A route test sends forged `x-ratelimit-*` and `retry-after` request headers and shows that the limits are unchanged and requests are still refused once a limit is reached.
- Reset durations such as `2m59.56s`, `7.66s` or `120ms` are parsed; unreadable values are ignored.

**Server-side validation before any Groq call.** In order, every one of these is answered with a JSON error and a real HTTP status, and none of them calls Groq:
1. AI off (no `GROQ_API_KEY`): **503** `not_configured`.
2. Access check (A3): non-JSON **415** `bad_request`; other origin, cross-site fetch or wrong optional token **403** `forbidden`.
3. Body over 4 MB: **413** `too_large`. A larger `Content-Length` is rejected at once; otherwise the bytes are counted as they are read, so a missing or false `Content-Length` cannot get past the limit.
4. Invalid JSON or schema: **400** `bad_request`. Hard caps on question, history and passages: **413** `too_large`.
5. Estimated input above the per-request budget (A10) plus 10%: **413** `too_large`.
6. Limiter admission, which **reserves** estimated input + `max_completion_tokens` (A10):
   - free-plan guard tripped: **403** `non_free_plan`;
   - another answer in progress (concurrency 1): **429** `busy`, `retryAfter: 2`;
   - blocked after an earlier Groq 429: **429** `local_limit`;
   - any configured or header-reported limit would be exceeded: **429** `local_limit` with `counter` and `retryAfter`.

**Error body.** `{ "error": { "code", "message", "retryAfter"?, "counter"? } }`, with a `Retry-After` header when `retryAfter` is set. **`counter`** names the limit concerned: `requests_per_minute`, `requests_per_day`, `tokens_per_minute` or `tokens_per_day` (Item 2: this replaces the `scope: "minute" | "day"` field of the earlier draft; it is more precise and is what a countdown needs). The browser keeps the question in the input box; the UI for this is M4-B.

**When Groq answers 429:**
1. Read `retry-after`.
2. If the wait is **10 s or less** (and nothing has been streamed, which is always true at this point), wait and retry **once**.
3. Otherwise: return **429** `rate_limited` with `retryAfter` (60 s if Groq gave none) and `counter` (`requests_per_day` if Groq reported 0 remaining requests, else `tokens_per_minute`). Scholara then refuses locally (`local_limit`) until that time, without calling Groq again.
4. **498** (capacity): **503** `capacity`, no retry.
5. **5xx:** one retry after 1 s, then **502** `server`.
6. Other failures: 401/403 → **502** `auth`; 404 or a decommissioned model → **502** `model_unavailable`; other 400 → **502** `bad_request`; connection failure → **502** `network`. Stop pressed before the answer starts → **499** `incomplete`.
- A request refused before streaming still counts as a **request**, but its token reservation is released.

**Counting and settling tokens:**
- **Completed answer** (`finish: stop` or `length`) with usage reported by Groq (`x_groq.usage`): the reservation is replaced by the reported usage.
- **No usage reported, cut-off stream, mid-stream error, or Stop/abort:** the **full reservation is kept** (A10). An aborted stream keeps the full reservation even if Groq reported usage before the abort. Tests cover both.
- The `done` event reports the usage and whether it is `estimated`.

**Day boundary (Item 3).** Scholara's own daily counters reset at **UTC midnight**. Independently, while Groq reports 0 remaining requests, Scholara sends nothing until Groq's reported reset time. Whichever is stricter applies. **Unknown:** Groq's exact daily reset rule.

**Warnings.** At the start of each stream, a `warning` event (`near_limit`) is sent for each daily counter at **80%** or more: requests per day (the higher of Scholara's own count and the count implied by Groq's remaining requests) and tokens per day. It does not block.

**Free-plan guard.** If Groq's `x-ratelimit-limit-tokens` or `x-ratelimit-limit-requests` reports more than `AI_FREE_PLAN_MAX_TPM` / `AI_FREE_PLAN_MAX_RPD` (defaults 8,000 and 1,000), the organisation appears to be on a paid plan. Scholara stops: the response that revealed it is cancelled before anything is streamed (**403** `non_free_plan`), and every later request gets the same answer until the server restarts. **Assumption:** Groq's header semantics are as documented (its example values are "illustrative").

**Test-only overrides and how they are isolated:**
- **Mock provider.** Enabled only by the **server** setting `AI_PROVIDER=mock`. Automated tests and QA use it; it makes no network calls and needs no key.
- **Scenario header.** `x-scholara-mock-scenario` is read **only** in mock mode. With Groq, or with AI off, it is ignored; a test covers this.
- **Raised limits for QA.** e2e17 sends about 15 requests a minute, so its test server is started with raised `AI_LIMIT_*` values in the **server environment** (see `qa/README.md`). They take effect only because `AI_PROVIDER=mock`; against Groq with the guard on they are clamped to the free tier (above). No request header can raise a limit.
- **Mock rate-limit headers.** On the dev/QA server the mock sends no `x-ratelimit-*` headers (only `retry-after` on its 429 scenarios), so it does not overwrite the QA limits. Unit tests exercise the header path with mock and fake-Groq headers. The `non_free_plan` scenario always sends its headers.

**Why the local counters aren't the real limit:**
- They live in memory, so they **reset when the server restarts**, and they are **separate for each serverless instance**.
- Limits apply **per Groq organisation**; other keys or apps in the same organisation count too. Groq's headers reflect that, which is why they can tighten the local limits.
- Groq enforces the real ceiling with a 429. The local counters exist to avoid hitting it and to give clear messages.

**What users are told about the free tier.** M4-A: the README section *AI assistant*. M4-B (UI): a first-use notice and an AI settings panel explaining that the AI uses **Groq's free tier** with no cost or payment; that limits are small (about **8,000 tokens per minute** and **200,000 per day**, roughly 25–30 full questions a day) and shared across the organisation; that answers can be refused temporarily (429) and models retired; and that Scholara never upgrades the plan or switches to a paid service.

**Disclosure and privacy:**
- **What is sent:** **the selected research material** (document text, selection, notes, evidence excerpts, source details, PDF page text), the question and recent turns **are sent to Groq** (stored in GCP, United States). Listing what was sent with each answer is M4-B UI; the `start` event already reports the passage and omitted counts.
- **Retention statement** (from §1.4):
  - inputs and outputs are not retained by default;
  - logs may be kept up to 30 days for troubleshooting or abuse investigation, and you can opt out in Data Controls;
  - Zero Data Retention is available to all customers.
  - Scholara **doesn't claim** zero retention unless your organisation has enabled it.
  - Training use is not stated by Groq; Scholara reports it as unknown and doesn't assume it.
- **Redacted logs:** one JSON line per request (`scholara.ai.chat`) with request ID, model, provider, status, finish reason, error code, token counts and whether they are estimated, Groq's remaining values, item counts and duration. **No content, titles, authors, IDs, keys or tokens.** A unit test enforces this.
- **Prompt injection:** the model gets **no tools**, answers are rendered as plain text, citations are validated, and nothing is inserted without a user action.

**Facts:**
- **Verified:** §1.2 and §1.4; the behaviour above is covered by `tests/ai-server.test.ts`, `tests/ai-route.test.ts` and `qa/e2e17-ai-stream.mjs`.
- **Assumptions:** the table describes the Free plan; header semantics; the guard thresholds.
- **Unknown:** the daily reset rule, training use. (Streamed usage is now known: `x_groq.usage` in the final chunk.)

### A10. [R3] Request budgets (derived from the free limits)
- **Decision:** per-request token limits under Groq's free limits.
- **Recommendation.** All values are configurable **upper bounds**, not targets.
  - **Binding constraint:** **8,000 tokens per minute** across the organisation.
  - **Assumption:** a request's input and output both count toward TPM. Some organisations have separate input and output limits instead (§1.2).
  - So one request must fit well inside 8K:

  | Limit | Default | Reason |
  |---|---|---|
  | Input (system, instructions, context, history, question) | **≤ 5,000 tokens** (estimated) | Leaves room for output within 8K TPM |
  | `max_completion_tokens` | **≤ 1,500** | Output headroom. **Unknown:** whether gpt-oss reasoning tokens count here. If they do, answers may be cut short, so S7 makes this configurable and A12 measures it. |
  | Per-request total reserved | ≤ 6,500 | About one full request per minute at the TPM limit |
  | Concurrency | 1 request at a time | Two at once would exceed 8K TPM |
  | Request body | 4 MB hard limit; a hard server-side character cap on the assembled prompt (about 20,000 characters) | Independent of the token estimate |
  | Model context window | 131,072 (Verified) | **Not the binding limit.** TPM is. |

- **Token estimation:**
  - **No Groq token-counting endpoint is documented** (§1.3).
  - Scholara estimates with a conservative character heuristic of **3.5 characters per token, plus a 15% margin**.
  - **Assumption:** the error stays within about 15%. It will be measured against the reported `usage` in A12.
  - Settlement always uses Groq's reported `usage` when it is available.
- **Failed or aborted streams:**
  - When usage isn't reported, the **full reservation is counted**.
  - The answer is marked "Stopped" or "Incomplete", and the partial text is kept.
  - There is never a retry once streaming has begun.
- **Timeouts and SDK behaviour:**
  - The route's `maxDuration` is 300 s.
  - The browser shows "still working" after 60 s without any events.
  - In S7, SDK retries are set to **0**, and Scholara applies the A9 retry policy itself (**Unknown:** the SDK defaults).
- **Rationale:**
  - These budgets come from the verified free limits, not from the earlier Anthropic figures (60K / 16K), which **don't apply**.
- **Trade-offs:**
  - Much smaller context: only top-ranked excerpts, and 1–2 turns of history.
  - Shorter answers.
  - Roughly 25–30 full-size requests a day under 200K TPD.
- **Facts:**
  - **Verified:** TPM, TPD and context.
  - **Assumptions:** how TPM is counted, the reasoning-token question, and the heuristic's accuracy.

### A11. Compression contingency (preserved)
- Test in S9 whether `next start` gzip buffers the stream.
- If it does, bring a specific fix (for example `compress: false`, or a header-based fix) **for separate approval**.

### A12. [R3] Live testing (optional, free tier only)
- **Decision:** whether live calls happen, and on what terms.
- **Recommendation:**
  - **No live calls in M4-A.** All tests use `MockProvider`.
  - In M4-B, live testing is **optional, Groq Free tier only**, using **your** key, **with no budget and no paid calls**.
  - It runs with the free-plan guard (A9) on, against a dedicated test project with **fixture PDFs only**.
  - It should use well under one day's quota, aiming for about **50,000 tokens** (about 25% of TPD) in at most 20 requests.
- **What it would confirm:**
  1. the real Free-plan limits and header values, including checking your **Limits** page;
  2. streamed `usage` behaviour;
  3. reasoning-token accounting against `max_completion_tokens`;
  4. how reliably the model follows the `[P#]` markers, plus A8 tests T1–T6 on live output;
  5. latency;
  6. optionally, the response shape of Groq's native `documents`/citations.
- **Alternative:** no live testing. The app ships with only mock-verified behaviour, and you try it manually.
- **Facts:**
  - **Unknown:** every quality and latency figure until this runs.

---

## 3. Proposed architecture

```
BROWSER (research data stays here)
  Workspace state + htmlRef + PdfStore.getPages
   → retrieval (keywords + boosts, in memory) → context packed to ≤ 5,000 est. tokens; omitted list
   → POST /api/ai/chat   [same origin; optional local token; ≤ 4 MB]
SERVER  (127.0.0.1 in dev; stateless; GROQ_API_KEY server-only; AI off unless key set; maxDuration 300 s)
   origin check → validate → free-tier limiter (reserve; free-plan guard; concurrency 1)
   → prompt with [P#] passages + manifest
   → AiProvider: GroqProvider (openai/gpt-oss-120b, stream, max_completion_tokens ≤ 1,500, SDK retries 0)
                 | MockProvider (deterministic; all tests)
   → marker parser → validate against manifest → NDJSON events (start/text/citation/done/error)
   → settle usage + sync x-ratelimit-* headers → redacted log
BROWSER
   stream-client → chat states (incl. rate_limited with countdown) → citation re-check → usage display
   ConversationStore: memory (M4-A/B) → IndexedDB "scholara-ai" with quotas (M4-C, separate approval)

interface AiProvider {
  stream(req: ProviderRequest, signal: AbortSignal): AsyncIterable<ProviderEvent>;
  // ProviderEvent: text | usage | rateLimit(headers) | error(kind: rate_limited|capacity|server|auth|model_unavailable)
}

interface ConversationStore {
  listConversations(q: { projectId: string }): Promise<ConversationSummary[]>;
  getConversation(id): Promise<Conversation | undefined>;
  createConversation(meta): Promise<Conversation>;
  appendMessage(conversationId, message): Promise<void>;   // atomic; quota-checked
  renameConversation(id, title): Promise<void>;
  deleteConversation(id): Promise<void>;                    // user-initiated only
  usage(): Promise<{ conversations; messages; approxBytes }>;
  exportAll(): Promise<ConversationExport>;
  importAll(data): Promise<ImportReport>;                   // idempotent by id
}
```

---

## 4. M4-A steps (S0–S11)

**Scope:** no UI change, no storage-schema change, no database, no embeddings, no desktop framework, no live API calls.

| Step | Work | Verification |
|---|---|---|
| **S0** Preflight | **Done:** M1–M3-I baseline committed as `be8ec26` on 2026-12-08. Untracked by design: `docs/` and the generated `public/pdfjs/`. At M4-A start, a read-only re-check of `git status` plus Vitest, tsc, lint and build. **You (optional, not code):** check your Groq account's **Limits** page for `openai/gpt-oss-120b` and confirm Free-plan values. | Report to you |
| S1 | `lib/ai/types.ts`, `lib/ai/events.ts`: provider-neutral events, padded `start` | Round trips, partial lines, padding |
| S2 | `lib/ai/document-text.ts` | Headings, lists, citations, empty and very large documents |
| S3 | `lib/ai/retrieval/*` | Ranking, boosts, exclusions, performance |
| S4 | `lib/ai/context.ts`, `lib/ai/budget.ts`: packing to ≤ 5,000 estimated tokens; heuristic plus 15% margin | Budget edges, priority, omitted list, history trimming |
| S5 | `lib/ai/citations.ts`, `lib/ai/server/passages.ts`: `[P#]` manifest, streaming marker parser, validation | **A8 tests T1–T10** |
| S6 | `lib/ai/conversation.ts`: `ConversationStore` plus in-memory store with A6 limits | CRUD, quota errors, export/import, no automatic deletion |
| S7 | `lib/ai/server/{config,access,validate,limiter,log,provider,mock,groq}.ts` | Key absent → `not_configured`; origin check; 4 MB limit; **free-tier limiter** (RPM/RPD/TPM/TPD reserve, settle, header sync, 80% warnings, local 429); **Groq 429 + `retry-after`**, 498, 5xx handling; **free-plan guard**; concurrency 1; SDK retries 0; **log redaction**; `GroqProvider` against an injected fake SSE stream |
| S8 | `app/api/ai/chat/route.ts` | Direct `POST` with the mock: every event and error code, abort, streamed citations (T6) |
| S9 | Local streaming verification | `curl -N` with and without gzip; new `qa/` suite in Chrome and WebKit (first event, progressive text, Stop, cut-off stream, rate-limited countdown) |
| S10 | `.env.example` (`GROQ_API_KEY=` empty, plus limit names); README sections on AI, the free tier, data and security; npm scripts bound to `127.0.0.1`; bundle scan for the key and `GROQ` variables | Build plus a scan of `.next/static`; no network address printed |
| S11 | Full regression | Vitest (493 plus new), tsc, lint, build, all 16 `qa/` suites plus the new one, Chrome and WebKit, against `127.0.0.1` |

---

## 5. Risks and open technical questions

### Open questions
1. **Free vs Developer table.** Groq's rate-limits page doesn't clearly label which plan the 8K TPM / 200K TPD table describes (§1.2). Your account's Limits page settles it. The design adapts through configuration and header sync.
2. **Free-plan model availability.** Whether `gpt-oss-120b` is on the Free plan is **likely but not confirmed** (same reason).
3. **Native citations.** The shape and model support of `documents`/`citation_options` aren't documented in readable form. A8 doesn't depend on them.
4. **Streamed usage.** `stream_options.include_usage` and where usage appears in a stream are unknown. A9 and A10 fall back to the reservation.
5. **Reasoning tokens.** Whether gpt-oss reasoning counts toward `max_completion_tokens` and TPM is unknown. It could truncate answers at 1,500 tokens.
6. **Header semantics.** The example values are "illustrative", and the free-plan guard depends on reading them correctly.
7. **Payment method.** Whether the Free plan needs one isn't stated. You create the account; Scholara never asks.
8. **Training use.** Groq's position on training with API data isn't stated on the pages we read.
9. **Still open from earlier revisions:** compression buffering (A11), and timeouts on Render, Fly.io and Amplify (A4).

### New risks in Revision 3
- **Weaker citation guarantee.** A8 can prove a citation points to a real passage, but the model may attach it to the wrong one. That is more likely than with native citations. Mitigation: interpretation is labelled, passages are shown verbatim, and T7 documents the limit.
- **Small context.** About 5,000 input tokens limits answer depth and recall (A5, A10).
- **Low daily capacity.** About 25–30 full requests a day, shared across the Groq organisation.
- **Model churn.** Groq shut down four model families in 2026, and some shut-down models are still listed. Scholara won't switch models automatically. A retired model shows an error and needs a configuration change.
- **QA and `127.0.0.1`.** 17 QA files use `http://localhost:3000`. Checked in S11; QA isn't changed without approval.

### Carried over
- Quality and latency are unmeasured.
- Browser eviction removes everything on the origin at once (existing risk; A7).
- Keyword retrieval misses paraphrases.

---

## Sources

**Groq** (official, read 2026-12-08):
- [Models](https://console.groq.com/docs/models) · [Rate limits](https://console.groq.com/docs/rate-limits) ([markdown](https://console.groq.com/docs/rate-limits.md)) · [Deprecations](https://console.groq.com/docs/deprecations)
- [Libraries](https://console.groq.com/docs/libraries) · [Overview](https://console.groq.com/docs/overview) · [Text chat](https://console.groq.com/docs/text-chat) · [API reference](https://console.groq.com/docs/api-reference) · [Structured outputs](https://console.groq.com/docs/structured-outputs) · [Errors](https://console.groq.com/docs/errors)
- [Your data in GroqCloud](https://console.groq.com/docs/your-data) · [Privacy policy](https://groq.com/privacy-policy) · [llms.txt](https://console.groq.com/llms.txt)

**Next.js 16.5** (bundled at `node_modules/next/dist/docs/`):
- `getting-started/deploying.md`
- `guides/self-hosting.md`
- `guides/streaming.md`
- `guides/deploying-to-platforms.md`
- `api-reference/config/next-config-js/compress.md`
- `api-reference/cli/next.md`

**Hosting:**
- Vercel: [limitations](https://vercel.com/docs/functions/limitations) · [duration](https://vercel.com/docs/functions/configuring-functions/duration) · [streaming](https://vercel.com/docs/functions/streaming-functions)
- Netlify: [Functions API](https://docs.netlify.com/build/functions/api/)
- Cloudflare: [limits](https://developers.cloudflare.com/workers/platform/limits/)
- [Render](https://render.com/docs/web-services) · [Fly.io](https://docs.fly.io/networking/services.md) · [AWS Amplify](https://docs.amplify.aws/nextjs/deploy-and-host/amplify-hosting/)

**Browser storage:**
- [MDN quotas and eviction](https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria) · [WebKit storage policy](https://webkit.org/blog/14403/updates-to-storage-policy/) · [web.dev storage](https://web.dev/articles/storage-for-the-web)

**Codebase** (read, not modified):
- `lib/`: `pdf-store.ts`, `storage.ts`, `types.ts`, `citations.ts`, `citation-style.ts`, `attachments.ts`, `evidence.ts`, `documents.ts`, `pdf-files.ts`
- `components/`: `layout/Workspace.tsx`, `research/AIChatPanel.tsx`, `research/usePdfLibrary.ts`
- Config: `next.config.ts`, `package.json`, `.gitignore`
- QA: `qa/m3i-lib.mjs`

---

## 7. Approval checklist

Tick, amend or reject each item. M4-A doesn't start until every item has a decision.

- [ ] **A1:** Groq via the official `groq-sdk`, behind Scholara's `AiProvider`; `GroqProvider` plus deterministic `MockProvider`; no other provider configured
- [ ] **A2:** `openai/gpt-oss-120b` for chat and synthesis (production model); `openai/gpt-oss-20b` as the configurable alternative; no automatic model switching; quality and latency unmeasured; Free-plan availability to be confirmed on your Limits page
- [ ] **A3:** `GROQ_API_KEY` server-only; AI off until the key is configured; `127.0.0.1` binding; origin check and optional token are not authentication; no public endpoint until server-side authentication and reliable rate limiting exist
- [ ] **A4:** Host-neutral streaming design preserved
- [ ] **A5:** Keyword retrieval preserved, packed to the A10 budget; no embeddings
- [ ] **A6:** In-memory `ConversationStore` in M4-A/B; persistence in M4-C; quotas, `QuotaExceededError` handling, export/import, no eviction of research data
- [ ] **A7:** `persist()` only as an explained, user-initiated action
- [ ] **A8:** Manifest-based `[P#]` passage citations validated on the server and in the browser; tests T1–T10 with the mock; native Groq citations not used until verified; valid structure ≠ support
- [ ] **A9:** No dollar budgets or paid controls; enforce Groq free limits (30 RPM / 1,000 RPD / 8,000 TPM / 200,000 TPD by default, synced from headers); 429 with `retry-after` handling; 80% warnings; free-plan guard on; never upgrade or switch to a paid provider; free-tier explanation for users; Groq data disclosure without zero-retention claims; redacted logs
- [ ] **A10:** ≤ 5,000 input / ≤ 1,500 completion tokens per request, concurrency 1, hard size caps; heuristic estimate plus 15% margin (no token-count endpoint); aborted streams count the full reservation
- [ ] **A11:** Streaming and compression verification preserved; any fix needs separate approval
- [ ] **A12:** No live calls in M4-A; optional M4-B live test on Groq Free tier only, fixture data, about 50K tokens or less, no budget, no paid calls

**Removed in Revision 3:** the $10/month Anthropic Console limit (no paid provider).

---

## 8. Change log

| Item | Revision 3 change |
|---|---|
| §1 | Anthropic background replaced with verified Groq models, limits, features and data handling. Hosting and storage background unchanged. |
| A1 | Anthropic → `groq-sdk` behind `AiProvider`; `GroqProvider` plus `MockProvider` |
| A2 | Sonnet/Opus → `openai/gpt-oss-120b` (production); retired Llama and preview Qwen models rejected |
| A3 | `ANTHROPIC_API_KEY` → `GROQ_API_KEY`, server-only; AI off until the key is set; local/public split kept |
| A4 | Preserved; note on short answers |
| A5 | Preserved; consequence of the ~5K-token budget noted |
| A6 | Preserved; history trimmed to fit the free budget |
| A7 | Preserved |
| A8 | **Technical issue:** Anthropic native citations unavailable → provider-neutral `[P#]` manifest markers; tests T1–T10 adapted; weaker guarantee stated |
| A9 | Dollar caps, the 500K/100K/50 Anthropic guardrails and Console limit removed → Groq free-limit enforcement, 429 handling, free-plan guard, user explanation, Groq data disclosure |
| A10 | 60K/16K Anthropic budgets removed → ≤ 5,000 / ≤ 1,500 derived from 8K TPM; heuristic estimation (no count endpoint) |
| A11 | Preserved |
| A12 | $5 paid evaluation removed → optional free-tier-only live test |
| S0 | Marked done (`be8ec26`); optional Limits-page check added |
| S7 | Groq provider, limiter, header sync, 429/498 handling, free-plan guard |
| A9 (M4-A, as implemented) | Rewritten to match the code: header table; configured limits are a ceiling that Groq headers can only tighten (security correction); client headers never reach the limiter; validation order and HTTP statuses; error body uses `counter` (not `scope`); UTC-midnight day counters plus Groq's remaining/reset; full reservation kept on abort; QA-only overrides (mock mode, server env) isolated; UI notices deferred to M4-B |

Revision 1 and Revision 2 (Anthropic-based) are superseded.
