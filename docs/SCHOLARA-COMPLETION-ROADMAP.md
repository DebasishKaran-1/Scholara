# Scholara completion roadmap

**Status:** planning and audit only. Nothing was implemented, installed, staged or committed to produce this document. It is the only file created by this task.
**Date:** 2026-12-11.
**Repository audited:** `~/Desktop/Scholara`, branch `main`, HEAD `663063d`.

## How to read this document

Every factual statement carries one of these labels, by tag or by section:

| Label | Meaning |
|---|---|
| **[V]** Verified | Read in the repository, or measured by a command run during this audit. The file or command is named. |
| **[R]** Reported, unverified | Stated in a milestone report or document, or found on a web page, but **not** re-checked now. Treat as a claim. |
| **[P]** Proposed | New functionality or design recommended here. Not approved. |
| **[A]** Assumption | A premise the proposal depends on that cannot be verified yet. |

Prices and free-tier limits for outside services are **[R]**: they come from web search results (third-party write-ups and page captures dated 2026), not from a contract. They change. **No milestone below may assume a free tier stays free or unlimited** (your constraint); every paid commitment is listed in section 7 for explicit approval.

Nothing here is binding until you approve it. No milestone after M4-D S1 starts without your explicit authorisation.

## Contents

0. [What this brief changes about earlier constraints](#0-what-this-brief-changes-about-earlier-constraints)
1. [Audit: the current state](#1-audit-the-current-state)
2. [Remaining AI roadmap](#2-remaining-ai-roadmap)
3. [Database and backend design](#3-database-and-backend-design)
4. [Platform options and recommendation](#4-platform-options-and-recommendation)
5. [Dependency-aware sequence](#5-dependency-aware-sequence)
6. [Milestone specifications](#6-milestone-specifications)
7. [Cost summary](#7-cost-summary)
8. [Risk register](#8-risk-register)
9. [Decisions](#9-decisions-recorded-2026-12-11)
10. [Executive summary](#10-executive-summary)

---

## 0. What this brief changes about earlier constraints

The approved M4-A to M4-D documents were written under "Groq Free only, no backend, no auth, no embeddings, no cloud". Your new brief commits to all of those. This table says what changes and what does **not**.

| Earlier constraint | Source | Status under this brief |
|---|---|---|
| No backend, authentication, cloud sync | M4-A to M4-D task briefs | **Lifted in scope** by your brief. Each step still needs your authorisation. |
| No embeddings, vector search, RAG | M4-A A5, M4-C, M4-D plan section 17 | **Lifted in scope** (M5). A model or provider choice still needs approval. |
| No public AI endpoint until server-side auth **and** shared persistent rate limiting exist | M4-A **A3-P** | **Still binding.** It becomes a hard gate for deployment (M6-F, M7). |
| Groq Free API only, no paid AI | M4-A A1, A2 | **Still binding** unless you approve otherwise. Section 3.13 shows it does not scale to many users. |
| No paid services or infrastructure without approval | your brief | **Binding.** Section 7 lists every cost. |
| Preserve M1 to M4-D design, UI and approved decisions D1 to D16 | your brief | **Binding.** |
| Never expose one user's research to another | your brief | **Binding.** Becomes the top acceptance gate (section 3.10). |
| No destructive migrations, no unnecessary dependencies, secrets server-side | your brief | **Binding.** |

---

## 1. Audit: the current state

### 1.1 Repository state **[V]**

| Item | Finding | How checked |
|---|---|---|
| Branch / HEAD | `main`, `663063d` "docs: correct final M4-C verification counts" | `git branch`, `git log` |
| Recent commits | `663063d`, `d7063e0` (M4-C), `260155c` (M4-B), `ec21ae5` (M4-A), `be8ec26` (M1 to M3-I baseline), `369c10d` (create-next-app) | `git log --oneline` |
| Pushed? | No remote operation was performed in this audit; push state is not checked | not checked |
| Tracked files | 207 | `git ls-files \| wc -l` |
| Modified, uncommitted | `components/research/useAiChat.ts` | `git status --short` |
| Untracked | `docs/M4-D-plan.md`, `docs/M4-D-S0-review.md`, `lib/ai/client/run-turn.ts`, `tests/ai-ask-golden.test.ts`, `tests/golden/`, `tests/m4c-frozen.ts`, `tests/m4c-frozen.test.ts`, `tests/run-turn.test.ts`, `public/pdfjs/` | `git status --short` |
| App source size | about 15,450 lines in `app/`, `components/`, `lib/`, `scripts/` | `wc -l` |
| Tests | 47 files in `tests/`; **Vitest 809/809 passing in 40 files**; `tsc --noEmit` exit 0 | run during this audit |
| Browser QA | 19 suites in `qa/run-matrix.sh` (Chrome and WebKit, Playwright) | read `run-matrix.sh` |

**Important:** the M4-D **S0 work is not committed.** It exists only in the working tree. A reset or checkout would lose it.

### 1.2 M4-D status **[V]**

- `docs/M4-D-plan.md` is **Revision 3**, with decisions D1 to D16 approved, and is **untracked**.
- S0 (baselines, frozen M4-C test, `runTurn` extraction) is implemented in the working tree. Its results were reported in the session; this audit re-ran Vitest (809/809) and tsc (clean) but **not** the browser suites or the build.
- **`docs/M4-D-S0-review.md` has not been deleted.** It is still present (13,590 bytes, modified Dec 10 20:03). I did not delete it, as instructed.
- S1 to S6 have not started. The S2 and S5 review checkpoints (D15) are still owed.

### 1.3 Application architecture **[V]**

| Area | Finding | Evidence |
|---|---|---|
| Framework | Next.js 16.5.0, React 19.3.1, TypeScript, Tailwind 4.3.3, Tiptap 3.35 editor, `pdfjs-dist` 6.5, `groq-sdk` 1.6 | `package.json` |
| Config | `cacheComponents: true`, `partialPrefetching: true` | `next.config.ts` |
| Runtime | Node 22.14.0, npm 10.9.2 | `node -v` |
| Rendering | The whole workspace is **client-only**: `app/page.tsx` renders `WorkspaceClient`, which loads `Workspace` with `dynamic(..., { ssr: false })`. It reads `localStorage` at start. | `components/layout/WorkspaceClient.tsx` |
| Server code | **Only two route handlers exist:** `POST /api/ai/chat` and `GET /api/ai/status`. No other server code, no database, no auth. | `app/api/ai/*`, grep for db/auth libraries returned nothing |
| Runtime dependencies | 11: Tiptap (5), `groq-sdk`, `lucide-react`, `next`, `pdfjs-dist`, `react`, `react-dom` | `package.json` |
| UI | Dark three-panel layout; sidebar sections Home, Writing, Library, Highlights, Insights; right panel tabs Outline, Sources, Evidence, References, AI Chat. **Highlights** shows an empty-state placeholder ("arrives in a later milestone"); **Insights** shows four counters. | `SectionView.tsx`, `RightPanel.tsx` |

### 1.4 Persistence and data model **[V]**

| Data | Where | Shape and facts |
|---|---|---|
| Library payload | `localStorage` key `scholara:v1`, payload version 5 | `PersistedState`: `projects[]` (each with `documents[]`), `sources[]`, `attachments[]` (document-source), `evidence[]`, `evidenceLinks[]` (document-evidence), `activeDocId`, `activeProjectId`. Saved as **one JSON blob**, debounced from `Workspace.tsx`. About 5 MiB browser limit. |
| Migrations | In-browser, versions 1 to 5, with one-time backup keys (`scholara:backup:pre-v3`, `pre-v4`, `pre-v5`) and `scholara:v1:corrupt` | `lib/storage.ts` |
| PDFs | IndexedDB `scholara-files`: stores `files` (metadata), `bytes` (ArrayBuffer), `text` (per-page strings) | `lib/pdf-store.ts` |
| PDF rules | 50 MB cap per file, SHA-256 hash, duplicate detection, extraction status (pending, extracting, done, no-text, failed) | `lib/pdf-files.ts`, `lib/types.ts` |
| AI conversations | **In memory only** (`createMemoryConversationStore`); lost on reload. `exportAll`/`importAll` exist, schema version 1, 500 messages, 64 KB per message, with **no UI** | `lib/ai/conversation.ts`, `useAiChat.ts` |
| Notice flag | `scholara:ai-notice-seen` in `localStorage` | `AIChatPanel.tsx` |
| IDs | **Client-generated strings**: `doc-xxxxxxxx`, `src-xxxxxxxx`, `ev-xxxxxxxx`, `pdf-xxxxxxxx` (8 hex characters of a UUID, unique only against the local set); migrated sources keep `S1`..`S4` | `lib/documents.ts` `generateId` |
| Document content | HTML string; citations are embedded as `data-citation="<sourceId>"` spans | `lib/citations.ts`, `tests/helpers.ts` |
| Relationships | The library (sources, evidence) is **global**; documents attach through `DocumentSource` / `DocumentEvidence` rows. Soft delete for sources (`deletedAt`). `Evidence.sourceId` **may name a source that no longer exists**, by design. | `lib/types.ts` |
| Export / backup | **No user-facing export, download or backup feature found** in `components/` or `lib/` (only internal migration backup keys and the unused conversation export). Not exhaustively verified. | grep |

**Consequence [V/P]:** all user data lives in one browser profile. Clearing site data, a browser eviction, or a device change loses everything. There is no backup path today.

### 1.5 AI architecture **[V]**

| Layer | Finding | Evidence |
|---|---|---|
| Provider seam | `AiProvider.open(req, signal)` returns `{headers, events}`; Groq (streaming only, `maxRetries: 0`) and a deterministic Mock; no tools, no structured output | `lib/ai/server/provider.ts`, `groq.ts`, `mock.ts` |
| Route | `POST /api/ai/chat` → access check → body size cap → `parseChatBody` → manifest and prompt → limiter → provider → NDJSON events (`start/text/citation/statement/flag/warning/done/error`); `maxDuration = 300` | `app/api/ai/chat/route.ts`, `lib/ai/server/chat.ts` |
| Access control | Same-origin / `Sec-Fetch-Site` / optional shared token header. Its own header says **"not authentication"**. | `lib/ai/server/access.ts` |
| Limiter | **In-process memory** counters (30 RPM, 1,000 RPD, 8,000 TPM, 200,000 TPD), concurrency 1, free-plan guard. State is per Node process. | `lib/ai/server/limiter.ts`, `runtime.ts` |
| Budgets | 5,000 input / 1,500 completion tokens, token estimate 3.5 chars/token plus 15% | `lib/ai/budget.ts` |
| Context | Browser builds the context: strict project boundary, `collectCandidates`, BM25 `rankPassages`, `diversify`, `packContext` (max 40 passages), history trimming; **rebuilt per question, no cache** | `research-context.ts`, `retrieval/*`, `context.ts` |
| Citations | Per-request manifest `[P1]..[Pn]`; unknown markers dropped; `[AI]` marks interpretation; class and fingerprints come from the browser snapshot, not the server | `citations.ts`, `chat-state.ts` |
| Grounding (M4-C) | Four statement classes, five check codes, fact flag, reference flags, deterministic sentence segmentation (English only) | `lib/ai/grounding/*` |
| Trust model | **The server holds no library.** Every passage field is browser-asserted; the server can only downgrade a class. | `server/passages.ts`, M4-C plan 1.4 |
| UI | AI Chat tab, scope control, `AnswerView` with chips and tags, `EvidenceCard`, "Sources cited", "Research used", "Back to AI Chat" | `components/research/ai/*` |
| Config | `GROQ_API_KEY`, `AI_PROVIDER`, `AI_CHAT_MODEL`, `AI_SYNTHESIS_MODEL`, token caps, `AI_LIMIT_*`, `AI_FREE_PLAN_*`, `SCHOLARA_AI_TOKEN`, `AI_ALLOWED_ORIGINS`; `.env*` is git-ignored except `.env.example` | `.env.example`, `.gitignore` |
| Bind address | `next dev`/`next start` scripts use `-H 127.0.0.1` | `package.json` |

### 1.6 Reported but unverified **[R]**

| Claim | Where reported | Why unverified now |
|---|---|---|
| Chrome 1,254 and WebKit 1,253 browser checks across 19 suites | M4-C final verification, `qa/README.md` | The full matrix was **not** re-run. Only e2e17/18/19 were re-run, during S0 (93 checks per browser, all passing; saved logs in the session scratchpad). |
| Production build and ESLint (0 errors, 50 warnings) | M4-C and S0 reports | Not re-run in this audit |
| Live Groq behaviour: format compliance, `[AI]` use, reasoning tokens versus the 1,500 cap, latency | M4-A A12, B-D8, C-D12 (all deferred) | **Never measured.** No live Groq call has ever been made. |
| Groq free-tier numbers (30 RPM, 1,000 RPD, 8,000 TPM, 200,000 TPD for the chosen model) | M4-A A9 | Taken from Groq's published page at the time; not re-checked |
| Behaviour in browsers other than Chrome and WebKit (Firefox) | `qa/README.md` | Not in the verified matrix |

### 1.7 What does not exist **[V]**

No database. No user accounts, sessions or auth. No server-side storage of any user data. No cloud file storage. No sync. No embeddings, vectors or semantic search. No user-facing export or backup. No persistent AI conversations. No way to insert AI text into the document. No deployment configuration. No CI configuration found in the repository (not exhaustively checked). The Highlights section is a placeholder.

### 1.8 Findings that shape this roadmap

1. **The product is a single-browser, local-first app.** Everything of value (documents, library, PDFs) is in browser storage with no backup. The most urgent product risk is data loss, not missing AI features.
2. **The server is nearly empty.** There is no server-side data layer to extend; a backend is a new system, not a change.
3. **Trust model.** Today the server is stateless and trusts browser-asserted passage fields. Once the library is stored on the server, the server *can* verify passages. That is an opportunity, not a requirement (section 3.10).
4. **The AI route cannot be exposed publicly as it is** (A3-P): no authentication, and the limiter is per-process memory, which breaks on multi-instance or serverless hosting.
5. **A shared free Groq key cannot serve many users.** Groq's limits are per organisation, about 25 to 30 full requests per day in total (M4-A A10). See section 3.13. This is the biggest cost and product decision in the roadmap.
6. **Client-generated, locally unique IDs.** They collide across users and are referenced by citations inside document HTML. A multi-user database must scope IDs per user and **preserve** existing IDs.
7. **A monolithic client store.** All state is one debounced JSON blob in `localStorage`; moving to a database needs a data-access layer first, or every component changes.
8. **No unit-test coverage of the React wiring**, only the browser suites (S0 report, risk R17). Any large UI-wiring change (auth, sync) is protected mainly by Playwright.

---

## 2. Remaining AI roadmap

### 2.1 M4-D: Research Synthesis (finish S1 to S6) **[P, per approved Revision 3]**

No change to the approved design or decisions D1 to D16. S0 is done and is **not** restarted. What remains:

| Phase | Scope (from Revision 3) | Checkpoint |
|---|---|---|
| S1 Selection | `lib/ai/synthesis/select.ts`, `promptOverheadTokens(task)`, `RetrievalNote` counts | none |
| S2 Prompt, server path, sections | Synthesis prompt, `start.task`, opt-in tracker `sections` option, `section` event and `KNOWN` entry, mock scenarios | **Stop for review** |
| S3 Client state and storage | Reducer handles `section`, `StoredSection`/`StoredSynthesis` | none |
| S4 Derived structure and coverage | Six structure notes, source coverage | none |
| S5 Hook and UI | `sendSynthesis` on `runTurn`, preflight, picker, `SynthesisView`, Copy/Download | **Stop for review** |
| S6 QA and docs | `qa/e2e20-ai-synthesis.mjs`, full matrix | none |

Two interactions with this roadmap to note, **without changing any decision**:

- **D6 (persistence deferred, Copy/Download)** stays as approved. When the platform milestone M6-F stores conversations in the database, syntheses persist with them for free, because a synthesis is an ordinary additive `StoredMessage` (schema version 1). No rework is needed.
- **S0 uncommitted.** Before S1 starts, S0 should be committed (needs your explicit approval; I will not commit on my own).

### 2.2 M4-E: Advanced AI research and writing **[P]**

**What already exists (do not rebuild):** grounded Q&A with citations (M4-B/C), checks and statement classes (M4-C), cross-source synthesis with sections, structure notes and coverage (M4-D), and the evidence card.

**What is genuinely missing [V, by absence in the code]:** AI output cannot reach the document; the user's own draft sentences cannot be matched to evidence; evidence capture is fully manual; there is no assisted editing of the user's prose. These are the real gaps and the whole scope of M4-E. Every item below is optional and independently approvable.

| ID | Capability | Why it is needed | Uses a Groq request? | Build |
|---|---|---|---|---|
| E1 | **Insert answer or synthesis into the document with real citations**, marked as AI-assisted | The loop from research to writing is closed only here. It was explicitly out of scope in M4-B to M4-D. | no | Now (first) |
| E2 | **Claim-to-evidence finder**: select a draft sentence, see the best matching passages from the project's research, insert a citation | Most direct help for academic writing; deterministic first version (existing ranking) needs no AI | no | Now |
| E3 | **Assisted evidence capture from a PDF page**: the AI proposes findings, statistics or quotations, Scholara keeps only those whose excerpt is an exact match of the page text, the user approves each | Removes the largest manual cost in the research workflow, with a deterministic safety check | one per page | After E1 and E2 |
| E4 | **Selection rewrite with preview** (shorten, clarify, tone, grammar): shows a diff, accept or reject, one undo step | Writing assistance on the user's own prose | one per action | Last, optional |

Not proposed: automatic whole-document generation, ghost-writing, citation generation without a source record, grading of sources. They conflict with the product's grounding principle or duplicate M4-D.

**Acceptance criteria (measurable):**

| # | Criterion |
|---|---|
| E1-AC1 | Every inserted citation chip whose `ref.sourceId` resolves becomes a real citation node pointing at that source id (100%, property test). A citation without a source id is inserted as plain text with a visible note, never as a fake node. |
| E1-AC2 | Insertion happens only on an explicit click, is one undo step, and never alters existing document content outside the insertion point (document before and after, minus the insertion, is byte-identical). |
| E1-AC3 | Inserted text carries an AI-assisted marker that survives save and reload, and the user can list or remove all AI-assisted passages. |
| E2-AC1 | On a labelled fixture set, the correct passage appears in the top 3 for at least 70% of 30 queries with the keyword ranker (target to be calibrated on the fixture; later raised by M5 hybrid retrieval), and with M5 enabled it does not drop below the keyword baseline. |
| E2-AC2 | Making no network request: the finder works offline and with AI off. |
| E3-AC1 | A proposed excerpt is saved only if it is an exact (whitespace-normalised) substring of the stated page's text (property test, including adversarial near-matches). 0 non-matching excerpts are ever offered for approval. |
| E3-AC2 | Nothing is written to the library without per-item approval; approved records keep page and file references; origin identifies them as AI-assisted. |
| E3-AC3 | A library saved with the new origin value still loads in the previous payload parser (compatibility test), or the schema change is explicitly versioned (see section 6, M4-E). |
| E4-AC1 | The rewrite keeps the **set of citation nodes** and every number and quotation of the original unchanged; otherwise it is rejected with a clear message. |
| All | No new dependency, no network destination other than the existing route, MockProvider tests for every AI path, M1 to M4-D suites pass unchanged. |

### 2.3 M5: Semantic search and RAG **[P]**

**Fact base [V]:** retrieval today is BM25 with boosts (`rank.ts`), over passages that `collectCandidates` already splits to at most 1,200 characters with stable references (source, evidence, file, page) and classes. Everything downstream (diversity, packing, manifest, citations, M4-C checks) works on these passages.

**Central design idea [P]:** make a **chunk equal to a passage**: same ids, page, class and fingerprint. Semantic retrieval then only changes the *ranking* step. Citation traceability, class labelling, fingerprints and every M4-C check keep working with no change. This is the main hallucination control and why RAG is low-risk here.

| Component | What | Why needed | Build |
|---|---|---|---|
| M5-A Chunking | Reuse the existing passage split; add stable chunk ids from content hash plus (file, page, ordinal); re-embed only changed chunks | Without stable ids, every edit would re-embed everything | Now |
| M5-B Embedding generation | A small open sentence-embedding model run **in the browser** in a Web Worker (about 384 dimensions), so no PDF text leaves the device for embedding, and no API cost | Groq's embedding support is **unconfirmed** (search results conflict, section 7); free hosted embedding tiers carry data-use and limit risks; local avoids both | Now, **needs approval** (one dependency plus a model download; size, speed, licence to be verified in the M5 spike) |
| M5-C Storage | A `VectorStore` interface; IndexedDB implementation holding vectors beside the PDF text; synced as ordinary rows by M6 | Project scope limits candidates to hundreds or a few thousand chunks, so brute-force cosine similarity is enough. `pgvector` is **not required** at first. | Now (interface), sync later |
| M5-D Hybrid retrieval | BM25 and vector ranks merged with reciprocal rank fusion, then the existing diversify, pack and cite pipeline; metadata filters (project, source, class) are the existing boundary logic | Keyword search misses paraphrases; vectors miss exact terms; the union is standard and cheap | After M5-A to C |
| M5-E Evaluation | A labelled fixture corpus and a Vitest harness: recall@5, recall@10, MRR, nDCG@10 for keyword, vector and hybrid; a threshold gate | Without it "semantic search" cannot be shown to help | **First** (before M5-D is accepted) |
| M5-F Grounded generation | No change to answer generation: the model still sees only packed passages with markers. Add a counts-only note when the best similarity is low ("the closest passages were weak matches") calibrated on the evaluation set | Reduces confident answers on thin evidence without new claims | Last |

**Acceptance criteria:**

| # | Criterion |
|---|---|
| M5-AC1 | On the fixture set, hybrid recall@10 is at least 10 percentage points above keyword-only on **paraphrase** queries and no more than 2 points below it on **exact-keyword** queries (thresholds to be fixed in M5-E before building M5-D). |
| M5-AC2 | A retrieved chunk is byte-identical to the corresponding existing passage; every M4-C citation, class, fingerprint and check test passes unchanged. |
| M5-AC3 | Strict project boundary holds: no vector or chunk from another project or another user is ever a candidate (property test). |
| M5-AC4 | Embedding runs offline in a Web Worker without blocking typing: input latency stays under 100 ms at the 95th percentile while a 100-page PDF is embedded (measured). |
| M5-AC5 | Editing or deleting a source, evidence record or PDF removes or re-embeds exactly the affected chunks, never others. |
| M5-AC6 | With the model not downloaded or failing, search falls back to keyword ranking with a visible note and nothing breaks. |
| M5-AC7 | No paid API, no network destination beyond the one-time model download (and none if you choose to bundle it), `package.json` change limited to the approved dependency. |

**Deferred inside M5 [P]:** server-side `pgvector` search, multilingual models (English-centred rules in M4-C remain), re-ranking models, cross-project search (conflicts with the strict boundary), OCR for scanned PDFs (the "no-text" state stays).

---

## 3. Database and backend design

### 3.1 The architectural choice that matters most **[P]**

| | **A. Local-first, replicated (recommended)** | B. Server-authoritative |
|---|---|---|
| Idea | The browser keeps its working copy and keeps working offline; the server stores a durable copy and syncs changes between devices | The server is the only source of truth; the browser fetches and writes through an API |
| Effect on existing code | Keeps `Workspace`, retrieval, grounding and every M1 to M4-D behaviour; adds a sync layer beside them | Every load and save path changes; retrieval would need server data access |
| Editor latency | Unchanged (local) | Network round trip per save, offline editing lost |
| Consistency | Needs conflict rules (section 3.9) | Simple |
| Trust model | Keeps "browser-asserted" passages; server may *optionally* verify | Server can verify everything |
| Regression risk | Lower (existing tests keep their meaning) | High (rewrite of the largest component, 1,027 lines) |
| Risk of data loss | Low once synced | Low |

Recommendation: **A.** It fits how the product already works and protects the existing 809 unit tests and 19 browser suites. B would turn this into a rewrite.

### 3.2 Data-access layer first **[P]**

Before any database: introduce a `LibraryStore` interface (load, mutate by record, subscribe) with the current `localStorage`/IndexedDB behaviour behind it and an in-memory implementation for tests. Without this seam, a backend means editing `Workspace.tsx` directly. It is a behaviour-preserving refactor, done the same way as the S0 `runTurn` extraction (baselines, golden comparisons, then the move). It also fixes the 5 MiB `localStorage` ceiling by moving the local cache to IndexedDB.

### 3.3 PostgreSQL schema (draft) **[P]**

Principles: every row carries `user_id`; primary keys are `(user_id, id)` so existing client-generated ids stay valid and cannot collide across users; **existing ids are preserved** because documents reference sources by id inside their HTML; no foreign key where the current model allows dangling references (`evidence.source_id`); soft deletes stay as they are; timestamps are kept as epoch milliseconds to match the client types (converted at the edge if needed); schema changes are additive.

| Table | Key columns | Notes |
|---|---|---|
| `profiles` | `user_id` (= auth user id), `display_name`, `created_at`, `settings jsonb`, `quota_*` | One per account |
| `projects` | `(user_id, id)`, `name`, `created_at`, `updated_at`, `deleted_at` | |
| `documents` | `(user_id, id)`, `project_id`, `title`, `content text` (HTML), `rev bigint`, `created_at`, `updated_at`, `deleted_at` | `(user_id, project_id)` references `projects` |
| `sources` | `(user_id, id)`, `type`, `title`, `authors jsonb`, `container_title`, `year`, `doi`, `url`, `abstract`, `volume`, `issue`, `pages`, `page_count`, `publisher`, `created_at`, `updated_at`, `deleted_at` | Global per user, as today |
| `document_sources` | `(user_id, document_id, source_id)`, `added_at` | |
| `evidence` | `(user_id, id)`, `source_id` (**no FK**), `type`, `excerpt`, `notes`, `pages`, `section`, `location`, `pdf_file_id`, `pdf_page`, `tags text[]`, `origin`, `created_at`, `updated_at`, `deleted_at` | Dangling `source_id` is valid today |
| `document_evidence` | `(user_id, document_id, evidence_id)`, `added_at` | |
| `pdf_files` | `(user_id, id)`, `source_id`, `filename`, `size`, `sha256`, `page_count`, `imported_at`, `extraction jsonb`, `object_key` | Bytes live in object storage |
| `pdf_pages` | `(user_id, file_id, page)`, `text` | The extracted text used by search and AI |
| `conversations` | `(user_id, id)`, `project_id`, `document_id`, `title`, `schema_version`, `created_at`, `updated_at` | |
| `messages` | `(user_id, conversation_id, id)`, `role`, `status`, `created_at`, `body jsonb` | `body` holds the existing `StoredMessage` JSON unchanged (schema version 1), so the validators and the frozen M4-B/M4-C tests keep applying |
| `chunks` (M5) | `(user_id, id)`, `ref jsonb`, `class`, `content_hash`, `model`, `embedding` (bytes or `vector`) | Optional until needed |
| `ai_usage` | `(user_id, day)`, `requests`, `input_tokens`, `output_tokens` | Per-user quota |
| `rate_limits` | bucket key, window, count | Shared, persistent counters (A3-P) |
| `import_batches` | `(user_id, batch_id)`, counts, status | Idempotent migration (M6-G) |
| `audit_events` | `user_id`, `event`, `at`, `ip_hash` | Security trail, no content |

Sync support: each synced table gets `rev bigint` from a per-database sequence and `deleted_at` tombstones, so a client can ask for "everything changed after revision N".

Sharing between users is a **non-goal** (private accounts only). A later `project_members` table is possible because ownership is explicit on every row.

### 3.4 Authentication and sessions **[P]**

Follows the Next.js 16.5 guidance in `node_modules/next/dist/docs/app/guides/authentication.md` and `authentication-with-cache-components.md` **[V]**: verification belongs in a **Data Access Layer** next to the data, not only in `proxy.ts` (the docs say Proxy "should not be used as a full session management or authorization solution"); because `cacheComponents: true` is on, session reads happen at request time behind `<Suspense>`, and `use cache` cannot call `cookies()`.

- Methods: email plus password and/or magic link first; OAuth later. Sessions in `HttpOnly`, `Secure`, `SameSite=Lax` cookies; short-lived access with rotation; logout everywhere; password reset; email verification.
- The existing same-origin check stays as an extra layer.
- The existing `SCHOLARA_AI_TOKEN` is dropped for hosted use (it is explicitly "not authentication").
- Cost point: transactional email needs a real sender (platform default senders are heavily rate-limited, **[R]**), see section 7.

### 3.5 Backend API architecture **[P]**

No separate backend service at first. **Route Handlers** in the existing Next.js app, all calling a **Data Access Layer** that takes the authenticated user id and cannot be called without it:

| Area | Endpoints (proposed) |
|---|---|
| Sync | `GET /api/sync/pull?cursor=`, `POST /api/sync/push` |
| Files | `POST /api/files/upload-url` (signed upload), `GET /api/files/:id/url` (short-lived signed download), `DELETE` |
| AI | existing `/api/ai/chat` and `/api/ai/status`, now authenticated and quota-checked |
| Account | `GET/DELETE /api/account`, `GET /api/account/export` |
| Migration | `POST /api/import/batch` |

Rules: JSON only, hand-written validators (the repo already has them; no schema library needed), strict body caps, `server-only` modules, no secret in client code (the `gsk_` bundle scan stays and gains patterns for the new secrets). A separate service (for example a Node process) is only justified if long jobs such as server-side embedding or OCR appear; not before.

### 3.6 Private file storage **[P]**

- Object storage, **private buckets**, per-user key prefix `u/<user_id>/pdf/<pdf_id>`; no public URLs.
- Upload directly to storage through a **short-lived signed URL** after the API checks size (50 MB cap, as today), type and the user's quota. Reason: hosted serverless functions commonly cap request bodies at about 4.5 MB (the M4-A document lists Vercel's limit **[R, from M4-A section 1.5]**), so routing a 50 MB PDF through a function does not work.
- Server verifies SHA-256 after upload (it already exists in `PdfFile.hash`), then records `pdf_files`.
- Extracted page text is stored in `pdf_pages`; extraction can stay in the browser (pdf.js, as today) and upload text.
- Per-user storage quota; deletion removes object, row and text together (same rule as `PdfStore.deleteFile`).
- Orphan cleanup job (the local `deleteLeftovers` logic, server side).

### 3.7 Database migrations **[P]**

Plain, ordered **SQL files** in the repository, applied by a small script, with a `schema_migrations` table. **No ORM and no migration framework** (no unnecessary dependencies); a single Postgres driver is the only database dependency. Rules: additive by default; destructive changes (drop column, rewrite) only through the expand → backfill → contract pattern across separate releases, each with a tested rollback; every migration is run against a copy of a realistic dataset in CI; `down` scripts or a documented restore point for each.

### 3.8 Local-to-cloud data migration **[P]**

Non-destructive and idempotent by construction:

1. After first sign-in, detect local data (`scholara:v1`, IndexedDB `scholara-files`). Show a plain summary (counts, size). Nothing uploads without a click.
2. Take a **local backup file** first (the missing export feature, delivered earlier in M6-A) and keep the existing `scholara:backup:*` keys.
3. Upload in batches with a `batch_id`; every record is an upsert by `(user_id, id)` preserving ids; PDFs upload by signed URL with SHA-256 verification.
4. Verify: counts per table, a content hash per document, SHA-256 per PDF; show the report.
5. Only after verification does the app switch to synced mode. **Local data is never deleted automatically**; the user may remove it later by an explicit action.
6. If the account already has cloud data (second device with local data): merge by id, same id with different content keeps both (the older as a "conflicted copy"), report every conflict.
7. Rollback: cloud import can be undone by batch id; the app returns to local-only mode with the untouched local data.

### 3.9 Cross-device synchronisation **[P]**

- **Pull/push with a revision cursor.** Writes go to a local queue (persisted in IndexedDB) and are pushed when online. The server assigns `rev`; the client stores the highest `rev` seen.
- **Conflicts.** Most records (sources, evidence, links, projects) use last-write-wins per record on `updated_at` with the server `rev` as tie-break. **Documents** (the only large, edited-in-place field) use optimistic concurrency: a push names the `rev` it was based on; on mismatch the server returns 409 and the client keeps **both** versions (the other becomes "Title (conflicted copy)"). Nothing is silently overwritten.
- **Deletes** are tombstones with `deleted_at`, so they propagate; evidence deletion gets a tombstone too.
- **Not in scope:** real-time collaborative editing, merging text edits character by character. A CRDT (for example Yjs) is a possible later milestone for the editor only; it adds dependencies and is not justified by single-user multi-device use.
- **Local cache** moves from `localStorage` to IndexedDB (removes the 5 MiB ceiling).

### 3.10 Access control and data isolation **[P]**

This is the hardest requirement ("never expose one user's research to another"). Defence in depth, three layers:

1. **Data Access Layer:** every function takes the verified `userId` from the session and puts it in every query; no function accepts a user id from the request.
2. **Database row-level security (RLS)** on every table: `user_id = current user`. The application connects with a role that is subject to RLS; the privileged (bypass) credential is never used in request handling.
3. **Storage policy:** object keys are prefixed by user id; signed URLs are minted only after a DAL ownership check.

**Hard gate:** an automated **cross-tenant test suite** with two users that, for **every** table and **every** endpoint, attempts reads, writes, deletes, sync pulls, signed URLs and AI context requests as the other user and must get zero rows or an error. It runs in CI and blocks release. Plus a manual penetration checklist (IDOR on ids, forged `user_id`, path traversal in object keys, replayed signed URLs).

Server-side passage verification (optional, later): with the library on the server, the AI route can check that each passage's text matches the stored record, closing the "browser-asserted" gap from M4-C. It is not required for isolation.

### 3.11 Backups and recovery **[P]**

- Database: scheduled logical dumps (`pg_dump`) to a **separate** storage account or bucket with a retention policy; managed daily backups where the plan includes them **[R: reported only on paid tiers]**; point-in-time recovery only if you approve its cost.
- Files: object versioning or a second copy for PDFs.
- **Restore drill** before launch and every quarter: restore into an empty database, run the integrity checks, record the time (target recovery point and time stated in M7).
- User-level: **Export my data** (JSON plus PDFs in a zip) and **Delete my account** (hard delete of rows and objects, with a documented delay), covering privacy-law expectations **[A: legal review needed]**.

### 3.12 Rate limiting and API security **[P]**

| Threat | Control |
|---|---|
| Brute force, enumeration | Per-IP and per-account limits on login, signup, reset; generic error messages; lockout with backoff |
| AI abuse and quota exhaustion | Per-user daily limits in `ai_usage`; a **shared, persistent** upstream limiter (database counters), replacing the in-memory limiter (A3-P) |
| Cross-site requests | `SameSite` cookies, origin checks (existing), no wildcard CORS |
| Injection | Parameterised queries only; hand validators; no string-built SQL |
| XSS from document HTML | The editor already controls schema; sanitise HTML on import and on sync push (new, needs a tested allow-list), CSP header |
| Upload abuse | Size, type, header check, quota, signed URLs with short expiry; optional malware scan **[A: cost]** |
| Secrets | Server-only env, rotated keys, `gsk_`/service-key bundle scan in CI |
| Dependencies | `npm audit` in CI, pinned versions, review of any new dependency |
| Logging | No document text, passages or keys in logs (the AI route already logs counts only) |

### 3.13 The shared-Groq-key problem **[V facts, P options]**

Groq's free limits are **per organisation** (M4-A A3-P, A9, A10). With one shared server key, **all users together** get about 25 to 30 full AI requests per day. That is a hard product constraint for any multi-user hosted version, and it conflicts with "no paid AI APIs without approval".

| Option | How | Trade-offs |
|---|---|---|
| **1. Bring your own key (recommended default)** | Each user adds their own free Groq key; stored encrypted at rest on the server (envelope encryption with a server-held key) and used only for that user's requests | Keeps cost at zero; each user gets their own free quota; the key transits our server; needs key management and a clear privacy notice |
| 2. Invite-only private beta on one shared key | A few trusted users share the quota | Simple; does not scale |
| 3. Paid provider tier | One production key with a paid plan | Scales; **needs your explicit approval and a budget** |
| 4. Self-hosted open model | Run an open model on rented GPU | Costly and operationally heavy; not proposed |

Also **[R, unverified]:** whether Groq's free-tier terms allow serving other end users from one key. This must be read in Groq's current terms before any hosted launch (milestone M6-0).

---

## 4. Platform options and recommendation

### 4.1 Options compared

Criteria weighted for this project: fits Next.js 16 with cache components; row-level isolation; private file storage; fewest new dependencies; portability (no lock-in beyond standard Postgres); operations burden for one maintainer; cost predictability; ability to add `pgvector` later.

| Option | What it is | Strengths | Weaknesses |
|---|---|---|---|
| **A. Supabase** (Postgres, Auth, Storage, RLS in one) | Managed Postgres with auth, object storage and RLS built in | One vendor covers database, auth, storage and isolation; RLS is first-class; `pgvector` available; standard Postgres underneath; fewest moving parts | Free tier pauses idle projects, small database; backups and larger limits need the paid plan; adds a client SDK pair as dependencies; auth and storage are proprietary APIs (the portability risk); email defaults are rate-limited |
| **B. Neon Postgres + separate auth + R2 storage** | Serverless Postgres, an auth library in the app, S3-compatible object storage | Best-of-breed pieces, plain Postgres, free egress on storage (**[R]**), scale-to-zero, branching for migrations | More parts to assemble and secure; auth library plus storage SDK plus driver means more dependencies; RLS and storage policy wiring is manual; you own auth security |
| **C. Custom backend on a VPS/PaaS** (Node service + self-managed Postgres + MinIO/S3) | Everything self-run | Full control, no vendor free-tier risk, lowest long-run unit cost at scale | Highest operations burden (patching, backups, TLS, monitoring) for a one-maintainer project; slowest to a safe launch |
| D. Local-first sync engines (Electric, PowerSync, Zero, CRDT stacks) | Dedicated replication frameworks | Elegant offline and sync | New runtime and concepts, heavy dependencies, still needs Postgres and auth; overkill for single-user multi-device |
| E. Firebase | Document database | Easy auth and sync | Not Postgres, no SQL migrations, harder to preserve the relational model; lock-in |

### 4.2 Recommendation **[P]**

**Postgres, accessed only from the Next.js server, with Supabase as the leading candidate, decided at gate M6-0.** Reasons: it is the only option that gives RLS, auth, private storage and `pgvector` in one managed service with the fewest new dependencies, which fits "no unnecessary dependencies" and a one-maintainer project, and its data is plain Postgres so a move to B or C is a dump and restore.

Conditions that must hold at M6-0, or the recommendation switches to B:
- the plan chosen for production includes backups and does not pause the project (**needs a paid plan, your approval**);
- RLS can be enforced for the application's database role with the cross-tenant test suite passing;
- auth and storage use only documented, replaceable interfaces behind our own thin wrappers (no SDK types leak into `lib/`);
- Groq's terms and the email sender question are resolved.

**Not recommended now:** C (operations burden), D and E (complexity and lock-in). C becomes attractive if the product grows beyond managed-plan economics.

**Hosting [P, decided at M6-0, not now]:** the app is a standard Next.js server (`next start` supports all features, M4-A 1.5 **[V]**). Options are a managed Next host or a container on a small VM. The in-process limiter must be replaced either way. Streaming duration (300 s) and body limits (4.5 MB on one reported host) constrain the choice. **No host is chosen here.**

**Dependencies this would add (all need approval, none exist today) [P]:** one Postgres driver; the auth/storage SDK of the chosen platform (for Supabase, two packages); optionally one embedding runtime (M5). Nothing else.

---

## 5. Dependency-aware sequence

### 5.1 Recommended order

```
M4-D S1→S2 ▶ (checkpoint 1) ▶ S3→S5 ▶ (checkpoint 2) ▶ S6
   │ (during review waits)
M6-0  decision gate (docs and approvals only)
   ▼
M6-A  data-access layer, local export/backup  (no behaviour change)
   ▼
M4-E  E1 insert with citations → E2 claim finder → E3 capture → E4 rewrite
   ▼
M5    E eval harness → A chunks → B local embeddings → C vector store → D hybrid → F weak-match note
   ▼
M6-B  schema, migrations, RLS, cross-tenant test suite
M6-C  authentication and sessions
M6-D  library sync (projects, documents, sources, evidence)
M6-E  cloud PDF storage
M6-F  conversations in the database, AI route auth and persistent quotas, key handling
M6-G  local-to-cloud migration wizard
   ▼
M7    security hardening, reliability, observability, backups, deployment, private beta, launch
```

### 5.2 Why this order

| Decision | Reason |
|---|---|
| Finish M4-D first | It is approved, in flight, and independent of the platform. S0 must be committed (your approval) so it is not lost. |
| M6-0 early, in parallel | It is documents and approvals only; its answers (provider, Groq terms, hosting, cost) change later milestones. It costs no implementation time. |
| M6-A before M4-E | M4-E writes evidence and document content. If it lands before the data-access layer, it must be edited again. M6-A also delivers an **export/backup** immediately, which removes the biggest user risk (section 1.8) long before the backend exists. |
| M4-E and M5 before the backend | They are client-side and do not need accounts. Finishing them first keeps the AI scope complete before the large platform change. |
| M5 uses a local `VectorStore` | Retrieval is project-scoped and small; the existing architecture retrieves in the browser. No server vector database is needed, which removes `pgvector` and one cost line from the critical path. |
| M6-B (schema and isolation) before auth | The cross-tenant test suite is built against the schema first so isolation is proven before accounts exist. |
| M6-F before any public exposure | A3-P: no public AI endpoint until authentication **and** shared persistent rate limiting exist. |
| M6-G last among M6 | The migration needs sync, files and conversations in place to move everything once. |

### 5.3 Alternative order (decision R1) **[P]**

**Platform first**, then AI: M4-D → M6-0 → M6-A → M6-B…G → M7 → M4-E → M5. Advantage: your data is cloud-safe earlier and multi-user launch comes sooner. Disadvantage: AI capability work waits; M4-E and M5 would then be built on top of sync (more constraints, but also pgvector becomes natural). **My recommendation is the order in 5.1**, with M6-A first because it delivers the backup. If data safety or an earlier hosted launch is your priority, choose the alternative.

### 5.4 What can run in parallel **[P]**

Only documentation or analysis (M6-0, M5-E fixture design, legal and pricing research). All implementation stays sequential, with review stops, because the codebase has one active line of work and the browser suites are slow (about 30 minutes for the full matrix).

---

## 6. Milestone specifications

Size: S under a day of focused work, M a few days, L about a week or more, XL several weeks. These are relative estimates **[A]**. Each milestone also ends with: Vitest, `tsc`, ESLint (0 errors), production build and the relevant browser suites green, and a review before the next one starts.

### M4-D: Research Synthesis, S1 to S6 (continues) **[P, approved design]**

1. **Scope:** per Revision 3 (section 2.1). Size L.
2. **Deliverables:** `lib/ai/synthesis/*`, synthesis prompt and server path, `section` event, tracker option, structure notes, coverage, mode control, picker, preflight, `SynthesisView`, Copy/Download, `qa/e2e20-ai-synthesis.mjs`, implementation record in `docs/M4-D-plan.md`.
3. **Dependencies:** S0 (done, uncommitted). Commit of S0 needs your approval first.
4. **Files/modules:** `lib/ai/{prompt,context,citations,events,types,conversation}.ts`, `lib/ai/server/{chat,validate,mock}.ts`, `lib/ai/client/{chat-state,run-turn}.ts`, `components/research/{AIChatPanel,useAiChat}`, `components/research/ai/*`, `qa/`.
5. **Acceptance:** S-AC1 to S-AC29 in the M4-D plan; checkpoint reviews after S2 and S5.
6. **Tests:** Vitest per section 16 of the plan; Chrome and WebKit matrix; manual: a seeded 5-source project through the mock.
7. **Risks and rollback:** tracker option and `useAiChat` wiring touch M4-C; the golden Ask body and e2e17 to e2e19 guard them; roll back by reverting the milestone's commits (each phase ends green).
8. **Cost:** none (MockProvider tests, no live Groq).

### M6-0: Platform decision gate **[P]**

1. **Scope:** decisions and evidence only, no code. Size S.
2. **Deliverables:** a short decision record answering: platform (section 4), hosting target, email sender, Groq key model (section 3.13) and Groq terms for multi-user use, expected storage per user, budget ceiling, legal basics (privacy notice, retention, deletion, sub-processors).
3. **Dependencies:** none; runs beside M4-D review waits.
4. **Files:** `docs/` only.
5. **Acceptance:** every item above answered with a source and a cost; you approve each paid line.
6. **Tests:** none; verification is reading the providers' current official pricing and terms pages.
7. **Risks and rollback:** a wrong platform choice is the main risk; mitigated by keeping Postgres portable (section 4.2). Nothing to roll back.
8. **Cost:** none to decide; may reveal the paid-plan cost (section 7).

### M6-A: Data-access layer and local backup **[P]**

1. **Scope:** a `LibraryStore` interface over today's storage with identical behaviour; the library cache moves from `localStorage` to IndexedDB (removing the 5 MiB ceiling) behind the interface; **Export my data** and **Import** (JSON plus PDFs). No server. Size L.
2. **Deliverables:** `lib/store/*` (interface, local implementation, in-memory test implementation), migration of `localStorage` payload to IndexedDB with the existing backup keys retained, export/import UI placed in the existing sidebar/header style, golden tests of the state mapping.
3. **Dependencies:** M4-D complete (avoid concurrent edits to `Workspace.tsx`).
4. **Files:** `lib/storage.ts`, `lib/pdf-store.ts` (kept), new `lib/store/`, `components/layout/Workspace.tsx`, a new small export/import dialog.
5. **Acceptance:** every existing test passes unchanged; a golden test shows `loadState` output is identical before and after for fixtures of payload versions 1 to 5; export then import into an empty profile reproduces the library byte-for-byte (documents, sources, evidence, links, PDF hashes); a local payload larger than 5 MiB works; quota errors still surface as today.
6. **Tests:** Vitest (golden mapping, round trip, version upgrade); browser suites e2e through e2e16 unchanged; manual: import a real exported file in a clean browser profile.
7. **Risks and rollback:** touching the load path of all user data is the highest risk of the platform track. Mitigations: baselines first (S0 method), the old `localStorage` payload is **never removed or rewritten** until a later explicit step, and a feature flag keeps the old path available. Rollback = flag off.
8. **Cost:** none.

### M4-E: Advanced AI research and writing (E1 to E4) **[P]**

1. **Scope:** section 2.2. Size XL (four independently approvable parts).
2. **Deliverables:** E1 insert with citation nodes and an AI-assisted marker; E2 claim-to-evidence finder; E3 assisted capture with exact-substring verification; E4 rewrite with preview.
3. **Dependencies:** M4-D complete; M6-A (writes go through the store interface); E3 needs approval of a new `EvidenceOrigin` value.
4. **Files:** `components/editor/{extensions,insert-citation,insert-evidence}.ts`, a new AI-mark extension, `lib/evidence.ts` (origin), `lib/ai/*` (prompts, tasks), `components/research/*`.
5. **Acceptance:** E1-AC1 to E4-AC1 in section 2.2.
6. **Tests:** property tests for citation-node mapping and exact-substring verification; MockProvider scenarios per feature; Playwright for insertion, undo, preview; manual: insert a synthesis into a real draft and reload.
7. **Risks and rollback:** E3 changes the evidence record vocabulary, which is stored in the library payload (compatibility test required; schema version bump only if the old parser would reject it); E1 touches the editor schema (a new mark must not break existing documents: golden test over stored HTML). Each of E1 to E4 ships behind its own approval and can be reverted alone.
8. **Cost:** none for E1, E2; E3 and E4 each spend Groq free-tier requests per use.

### M5: Semantic search and RAG **[P]**

1. **Scope:** section 2.3, order M5-E, A, B, C, D, F. Size XL.
2. **Deliverables:** evaluation fixtures and harness; stable chunk ids; Web Worker embedding with a small open model; `VectorStore` plus IndexedDB implementation; hybrid ranker; weak-match note.
3. **Dependencies:** M6-A (vector store interface, IndexedDB); approval of one embedding dependency and the model licence and hosting of its files.
4. **Files:** `lib/ai/retrieval/{collect,rank}.ts` (new hybrid ranker beside, not replacing, BM25), new `lib/ai/embed/*`, a worker file, `lib/ai/research-context.ts` (ranker selection), `qa/` fixtures.
5. **Acceptance:** M5-AC1 to M5-AC7.
6. **Tests:** Vitest for fusion math, chunk ids, fallbacks; an evaluation test with fixed thresholds; Playwright with the model stubbed; manual: embed a real 100-page PDF and measure typing latency.
7. **Risks and rollback:** model download size and slow first run; low-end devices; quality below expectation (the evaluation harness decides before D is accepted). Rollback: a setting turns hybrid off and BM25 is the unchanged default.
8. **Cost:** none if the model is local. If you instead choose a hosted embedding API, section 7 lists the unverified free-tier risks; **not proposed**.

### M6-B: Schema, migrations and tenant isolation **[P]**

1. **Scope:** the PostgreSQL schema (section 3.3), migration runner, RLS policies, and the cross-tenant test suite, against a database you have approved. Size L.
2. **Deliverables:** `db/migrations/*.sql`, a migration script, a DAL skeleton that cannot be called without a user id, a two-user isolation test suite, a documented local development database.
3. **Dependencies:** M6-0 decisions; approval of the Postgres driver dependency and of any paid plan.
4. **Files:** new `db/`, new `lib/server/dal/*`, `package.json` (driver only), CI/test scripts.
5. **Acceptance:** all tables created by migrations only; every table has RLS enabled and a policy; the isolation suite proves zero cross-user rows for every table and operation; migrations apply cleanly to an empty database and to a populated copy; rollback documented per migration.
6. **Tests:** Vitest integration tests against a disposable Postgres (skipped when none is configured, so the offline suite keeps passing); manual penetration checklist (section 3.10).
7. **Risks and rollback:** an RLS gap leaks data (the largest risk of the whole project); mitigated by the suite being a release gate. Rollback: the schema is new, so dropping it affects nothing existing.
8. **Cost:** database plan (section 7).

### M6-C: Authentication and sessions **[P]**

1. **Scope:** sign up, sign in, sign out, reset, email verification, session cookies, a login screen in the existing visual style, DAL session checks, `proxy.ts` optimistic redirects only. Local-only mode must still work for users who are not signed in until migration. Size L.
2. **Deliverables:** auth routes, session module, login/account UI, per-user context in the DAL, account deletion and export endpoints.
3. **Dependencies:** M6-B; email sender (M6-0).
4. **Files:** `app/(auth)/*` or equivalent, `proxy.ts`, `lib/server/session.ts`, `components/layout/*` (account menu).
5. **Acceptance:** no data endpoint answers without a valid session; session cookie attributes verified; login brute-force limits work; password reset and verification work end to end; logout invalidates the session server-side; works with `cacheComponents` (no cached session leakage between users, tested).
6. **Tests:** Vitest for session helpers; integration tests for each flow; Playwright login, logout, expired session; manual: two browsers, two accounts.
7. **Risks and rollback:** auth bugs are security bugs; use the platform's tested primitives, never custom crypto; cached-render leakage under `cacheComponents` (explicit test). Rollback: feature flag keeps the app local-only.
8. **Cost:** email sending volume (section 7).

### M6-D: Library sync **[P]**

1. **Scope:** push/pull sync of projects, documents, sources, attachments, evidence and links with tombstones, the conflict rules of section 3.9, an offline queue, and a visible sync status in the existing header save indicator. Size XL.
2. **Deliverables:** sync endpoints, sync engine in `lib/store/sync/*`, conflicted-copy handling, HTML sanitiser for incoming document content, status UI.
3. **Dependencies:** M6-A, M6-B, M6-C.
4. **Files:** `lib/store/sync/*`, `app/api/sync/*`, `lib/server/dal/*`, `components/editor/EditorHeader.tsx` (status), `Workspace.tsx`.
5. **Acceptance:** two devices converge after concurrent offline edits (randomised convergence test over 1,000 operation sequences); concurrent edits to one document never lose text (a conflicted copy exists); deletes propagate; a 50-document, 500-source library syncs within a stated time; unchanged data causes no upload; the isolation suite still passes with sync endpoints.
6. **Tests:** property-based convergence tests with an in-memory server; Playwright with two browser contexts; manual: edit offline, reconnect.
7. **Risks and rollback:** sync bugs can destroy data; mitigations: server keeps tombstones and the last N revisions of each document for recovery; local backups remain; sync can be disabled per account. Rollback: disable sync and continue local-first.
8. **Cost:** database storage and egress (section 7).

### M6-E: Cloud PDF storage **[P]**

1. **Scope:** private object storage, signed upload and download, per-user quotas, extracted text sync, orphan cleanup. Size L.
2. **Deliverables:** storage bucket policy, upload/download endpoints, quota accounting, `pdf_files`/`pdf_pages` sync, a `PdfStore` implementation that falls back to local until uploaded.
3. **Dependencies:** M6-D; storage approved (M6-0).
4. **Files:** `lib/pdf-store.ts` (new implementation beside the IndexedDB one), `app/api/files/*`, `lib/pdf-import.ts`, `usePdfLibrary.ts`.
5. **Acceptance:** a file uploads, downloads and renders on a second device; SHA-256 is verified; a user cannot fetch another user's file or guess a key (isolation suite); signed URLs expire; a 50 MB file works; deleting removes the object, row and text; quota is enforced.
6. **Tests:** isolation tests; upload/verify/delete integration tests; Playwright cross-device read; manual: interrupted upload resume.
7. **Risks and rollback:** large uploads on slow links; orphan objects; cost growth. Rollback: files stay local; cloud copies are removed by the cleanup job.
8. **Cost:** storage and operations (section 7); the free tiers are small relative to a PDF library, so **a paid tier is likely**.

### M6-F: Conversations, AI route hardening and quotas **[P]**

1. **Scope:** persist AI conversations (the `ConversationStore` interface already fits) in the database; authenticate the AI routes; per-user quotas and a shared persistent upstream limiter; the chosen Groq key model (section 3.13). Size L.
2. **Deliverables:** database-backed `ConversationStore`, conversation list and delete UI in the AI Chat tab style, auth on `/api/ai/*`, `ai_usage` and `rate_limits` tables, key storage and rotation if BYOK.
3. **Dependencies:** M6-C, M6-D; the key model decision from M6-0.
4. **Files:** `lib/ai/conversation.ts` (new store, same interface), `lib/ai/server/{limiter,access,runtime,chat}.ts`, `components/research/useAiChat.ts`.
5. **Acceptance:** a conversation survives reload and appears on another device; schema version stays 1 and the frozen M4-B/M4-C validators accept stored messages; the AI route returns 401 without a session; limits hold across two server instances (concurrency test); one user cannot read another's conversations (isolation suite); A3-P is satisfied.
6. **Tests:** store contract tests run against memory and database implementations; two-instance limiter test; Playwright; manual: exhaust a quota.
7. **Risks and rollback:** shared quota remains the product constraint; stored keys are sensitive (encryption, rotation, no logging). Rollback: AI disabled for hosted users, local mode unaffected.
8. **Cost:** database rows; AI cost depends on the key decision (zero for BYOK on free plans, a budget for a paid plan **only with your approval**).

### M6-G: Local-to-cloud migration **[P]**

1. **Scope:** the wizard and verification of section 3.8. Size M.
2. **Deliverables:** detection, backup prompt, batched idempotent import, verification report, merge handling, undo by batch id.
3. **Dependencies:** M6-D, M6-E, M6-F.
4. **Files:** `lib/store/migrate/*`, `app/api/import/*`, a dialog in the existing style.
5. **Acceptance:** importing the same library twice changes nothing; counts, document hashes and PDF hashes match after import; a library with the pre-v5 payload upgrades first and imports; interrupted imports resume; local data is untouched; undo removes only that batch.
6. **Tests:** Vitest with large synthetic libraries; Playwright migration of a seeded profile; manual: migrate a real exported library.
7. **Risks and rollback:** a partial import; mitigated by batches, verification before switching modes, and local retention. Rollback: undo the batch.
8. **Cost:** one-time upload bandwidth and storage.

### M7: Security, reliability and production launch **[P]**

1. **Scope:** hardening, observability, backups, deployment, a private beta, then launch. Size XL.
2. **Deliverables:** security review and fixes; security headers and CSP; dependency audit in CI; structured logging without content; error monitoring; uptime checks; backup schedule and a **restore drill**; load and soak tests; deployment pipeline with preview and production environments; privacy notice, terms, data deletion and export verified; incident runbook.
3. **Dependencies:** M6-A to M6-G.
4. **Files:** `next.config.ts` (headers), `proxy.ts`, CI configuration, `docs/` runbooks.
5. **Acceptance:** isolation suite green in CI; no high or critical dependency findings; restore drill completed within the target recovery time and point you set; load test meets a stated latency at the stated user count; a manual review of OWASP top risks with every finding fixed or accepted in writing; account export and deletion verified end to end; secret scan clean; documented rollback of a release.
6. **Tests:** full Vitest, full browser matrix, isolation suite, load test, restore drill, a small private beta with real users.
7. **Risks and rollback:** an unknown vulnerability in a fresh multi-user system; mitigated by a staged beta and the ability to disable signups. Rollback: redeploy the previous version; data migrations follow expand-then-contract so the previous version still runs.
8. **Cost:** hosting, monitoring, backups (section 7).

---

## 7. Cost summary

Figures marked **[R]** come from web search results during this audit (mostly third-party write-ups; the official pages were not retrievable in readable form) and must be confirmed on the providers' own pages before any commitment. No milestone assumes a free tier continues.

| Item | Development / private beta | Production | Notes |
|---|---|---|---|
| **AI (Groq)** | Free plan; about 25 to 30 full requests per day in total **[V from M4-A]** | Depends on the key model (section 3.13) | A paid plan needs your approval; Groq terms for serving other users are **unverified** |
| **PostgreSQL** | Supabase Free **[R]**: 500 MB per project, 1 GB file storage, 2 active projects, **projects pause after a week of inactivity**. Neon Free **[R]**: 1 GB per project, 100 compute-hours per project per month, scale to zero (older pages state 0.5 GB). | Supabase Pro **[R]**: $25 per month, 8 GB disk, daily backups with 7-day retention. Neon is usage-priced **[R]**: about $0.106 per compute-hour and $0.35 per GB-month. | A paused or capped free database is not acceptable for real users; budget a paid plan at launch |
| **Object storage** | Cloudflare R2 **[R]**: 10 GB-month free, free egress, 1 million writes and 10 million reads per month; Supabase Storage 1 GB free **[R]** | R2 about $0.015 per GB-month beyond the free amount **[R]** | A PDF library can be large: 100 PDFs at 0.2 to 5 MB each (the code's own estimate **[V]**) is roughly 20 MB to 500 MB per user |
| **Auth email** | Platform default sender is heavily rate-limited **[R]**; use a real sender for any test with several users | A transactional email provider, free tiers exist but are limited **[R, unverified]** | Required for verification and reset |
| **Hosting** | Local, or a free hobby plan; hobby plans of some hosts restrict commercial use **[A, unverified]** | A paid web host or VM | Not chosen; decided at M6-0 |
| **Embeddings** | Local open model: no API cost, a one-time model download | same | Hosted free embedding tiers are **inconsistent or have data-use conditions [R]**; Groq embeddings availability **unconfirmed [R, search results conflict]** |
| **Monitoring and backups** | Free tiers | Small monthly cost | Backup storage and a restore drill are mandatory |
| **Domain and TLS** | none | about a domain registration | |
| **Legal** | none | privacy notice, terms, possibly review | Required once other people's data is held **[A]** |

**Likely minimum recurring cost at launch:** a paid database plan, object storage beyond free, a host, and an email sender. I cannot give a trustworthy total without the M6-0 answers. **No amount above is approved.**

---

## 8. Risk register

| # | Risk | Impact | Likelihood | Mitigation |
|---|---|---|---|---|
| K1 | Cross-user data leak (RLS or DAL bug, IDOR, signed URL misuse) | Critical | Medium | Three-layer isolation, cross-tenant suite as a release gate, penetration checklist, staged beta |
| K2 | Data loss during migration or sync | Critical | Medium | Export first, never delete local data automatically, idempotent batches, verification before switch, tombstones and revision history, restore drill |
| K3 | Shared Groq key cannot serve users | High | Certain at scale | BYOK default, quotas, paid tier only with approval, private beta limits |
| K4 | Groq terms do not allow serving other users from a free key | High | Unknown | Read terms at M6-0 before any hosted launch |
| K5 | Free tiers change, pause or cap (database pause, small storage) | High | Medium | Budget paid plans, portable Postgres dump, no feature depends on a free quota |
| K6 | Regression of M1 to M4-D behaviour | High | Medium | Baselines and golden tests before each refactor (the S0 method), full matrix each milestone, frozen validators |
| K7 | Auth bugs, session leakage under `cacheComponents` | High | Medium | Platform primitives, no custom crypto, explicit cache-isolation tests |
| K8 | Sync conflicts silently overwrite text | High | Medium | Revision-checked document writes, conflicted copies, convergence property tests |
| K9 | Local model quality or performance disappoints (M5) | Medium | Medium | Evaluation harness decides; BM25 remains default and fallback |
| K10 | Unverified live Groq behaviour (format compliance, reasoning tokens) | Medium | High | One approved manual live run after M4-D S6 (D12), re-measure after M5 |
| K11 | One maintainer, large scope | Medium | High | Small reviewed milestones, checkpoints, no parallel implementation |
| K12 | New dependencies (driver, auth SDK, embedding runtime) | Medium | Medium | Each needs approval; thin wrappers so SDK types do not leak into `lib/` |
| K13 | Stored HTML as an XSS vector across users | High | Medium | Server-side sanitisation allow-list on import and push, CSP, tests with hostile documents |
| K14 | Legal and privacy obligations of holding research data | Medium | Medium | Export and delete, retention statement, review before launch **[A]** |
| K15 | The in-process limiter breaks on multiple instances | High | Certain if scaled | Replace with shared persistent counters in M6-F (A3-P) |

---

## 9. Decisions (recorded 2026-12-11)

The user answered R1 to R15. This section is the binding record; where the recommendations in sections 2 to 7 differ, **this section wins**. The recommendation table that followed in the first draft is kept below it as history.

| # | Decision | Status and conditions |
|---|---|---|
| R1 | Work order | **Approved.** M4-D first, then platform preparation (M6-0, M6-A), remaining AI (M4-E, M5), backend (M6-B to G), production (M7). |
| R2 | Commit S0 | **Done.** Commit `7bd704f` "refactor(ai): extract shared AI chat turn runner". Not pushed. `docs/M4-D-S0-review.md` deleted after S0 approval. |
| R3 | Architecture | **Approved.** Local-first, with a future path to replicated, cloud-backed operation. |
| R4 | Database platform | **Conditional.** PostgreSQL is the target. Supabase is a candidate only. Final choice at M6-0 after requirements, cost, security and alternatives are reviewed. |
| R5 | Hosted AI access | **Revised.** Bring your own key (BYOK) for initial hosted AI. **No shared Groq Free key is given to beta or public users** until Groq's terms, rate limits and usage implications are verified. No paid AI provider without explicit approval. (Replaces the "private beta on one shared key" alternative in section 3.13.) |
| R6 | Local embeddings | **Feasibility spike only.** Measure retrieval quality, download size, memory and performance before any model is chosen or dependency added. |
| R7 | Vector storage | **Conditional.** Define a portable `VectorStore` interface and evaluate IndexedDB. No commitment to vector syncing or pgvector until retrieval evaluation justifies it. |
| R8 | M4-E | **E1 and E2 approved.** E3 and E4 each need separate approval before implementation. |
| R9 | Evidence provenance | If E3 is later approved: an `EvidenceOrigin` model that stays compatible with existing evidence records. |
| R10 | Local persistence | **Approved.** Move the main local cache to IndexedDB by a non-destructive migration. Keep existing `localStorage` data until migration is confirmed successful. |
| R11 | Conversation persistence | **Deferred** to M6-F. No interim persistence work. |
| R12 | Paid services | **None** without explicit approval. |
| R13 | Hosting | Decide at M6-0 after deployment requirements and costs. |
| R14 | Dependencies | Each new dependency is reviewed and justified individually. |
| R15 | Security | Cross-tenant isolation tests are **mandatory** before any multi-user release. |

Standing instructions that go with these decisions:
- M4-D S1 to S6 follow Revision 3. The stops after S2 and S5 are mandatory; work does not continue past them without approval.
- M4-E, M5 and M6 implementation do not start. M6-0 may be prepared as a planning-only checklist; no backend code.
- The three-panel workspace and the Night Study visual identity are preserved. No redesign.
- Nothing is pushed without explicit approval.

### Original recommendations (history)


| # | Decision | Recommendation | Alternatives |
|---|---|---|---|
| R1 | Order of work | **Section 5.1:** M4-D, M6-0, M6-A, M4-E, M5, M6-B to G, M7 | Platform first (5.3) |
| R2 | Commit the uncommitted S0 work before S1 | Yes, with your explicit approval and message | Keep uncommitted (risk of loss) |
| R3 | Architecture | **Local-first, replicated** (3.1) | Server-authoritative (rewrite) |
| R4 | Platform | **Postgres via Supabase, confirmed at M6-0** (4.2), fallback Neon + separate auth and storage | Custom backend (C) |
| R5 | AI access model for hosted users | **Bring your own free Groq key**, private beta on one shared key first | Paid Groq plan (needs a budget); no hosted AI |
| R6 | Embeddings | **Local open model in a Web Worker** (new dependency, to be specified in the M5 spike) | Hosted embedding API (data-use and limit risks) |
| R7 | Where vectors live | **Browser (IndexedDB), synced as rows; `pgvector` only if later needed** | `pgvector` from the start |
| R8 | M4-E scope | **E1, E2 first; E3 and E4 each approved separately** | All four together; defer all |
| R9 | `EvidenceOrigin` gets a new value for assisted capture (touches the library payload) | Yes, only with a compatibility test | Reuse `pdf` plus a tag |
| R10 | Local cache moves from `localStorage` to IndexedDB (M6-A) | Yes, old payload never removed automatically | Keep `localStorage` |
| R11 | Conversation persistence | **Database only (M6-F)**, no interim IndexedDB | An interim IndexedDB store now |
| R12 | Paid services | **None approved.** A paid database plan is expected at launch; decide with M6-0 numbers | Stay on free tiers (not suitable for real users) |
| R13 | Hosting | Decide at M6-0 | |
| R14 | Dependencies | Approve case by case: Postgres driver, platform auth/storage SDK, embedding runtime | |
| R15 | Cross-tenant test suite as a blocking release gate | **Yes** | |

---

## 10. Executive summary

**Where Scholara is.** A solid, well-tested **single-browser** research and writing app: editor, sources, evidence, PDFs, and a grounded AI assistant (chat with citations, statement checks, and, once finished, cross-source synthesis). Verified now: 809 unit tests and a clean type check; the browser suites were reported passing earlier. It has **no backend, no accounts, no database, no backup and no semantic search**, and its only server code is the AI route. All user data sits in one browser profile.

**What remains to make it a production multi-user platform:**
1. Finish **M4-D synthesis** (S1 to S6, already designed and approved) and commit the uncommitted S0 work.
2. Add **AI writing tools** (M4-E): insert answers into the document with real citations, find evidence for a draft sentence, assisted evidence capture, optional rewrite.
3. Add **semantic search** (M5): local embeddings and hybrid retrieval that reuses the existing passage and citation pipeline unchanged, proven on an evaluation set.
4. Build the **platform** (M6): data-access layer and backup, PostgreSQL with tenant isolation, authentication, sync, private PDF storage, persistent conversations, a safe AI route, and a non-destructive migration of existing local data.
5. **Harden and launch** (M7): security review, backups with a restore drill, monitoring, a private beta.

**What to build first.**
1. **Finish M4-D** (approved and in flight), after you approve committing S0.
2. **In parallel, M6-0** (no code): confirm the platform, Groq terms and the real recurring cost.
3. **M6-A next**: a data-access layer, a local export/backup and IndexedDB cache. It removes today's biggest risk (total data loss) and is the foundation every later step depends on.

**Three things you should know before approving anything.**
- **The free Groq key cannot serve many users:** about 25 to 30 full AI requests a day in total. A hosted multi-user product needs either each user's own key or a paid plan, and it needs a check of Groq's terms.
- **Free database and storage tiers are not a production plan.** Expect a paid database and storage at launch.
- **The highest-stakes requirement is isolation between users.** The plan makes a two-user cross-tenant test suite a blocking release gate.

**No implementation has started on anything beyond M4-D S0. I am waiting for your review.**
