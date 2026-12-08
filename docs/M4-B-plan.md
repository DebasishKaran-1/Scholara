# Scholara M4-B: Context-Aware Research Chat — Architecture Inspection and Implementation Plan

**Status:** approved (B-D1–B-D7; B-D8 deferred) and implemented, not committed. See §15 for what was built, deviations from this plan and verification.
**Date:** 2026-12-08. **Baseline:** `ec21ae5` (M4-A), on top of `be8ec26` (M1–M3-I).
**Prepared without:** application code changes, new packages, live API calls or commits.

**Scope in one sentence:** connect the AI Chat tab of the existing three-panel workspace to the M4-A pipeline, so that every question is answered from freshly retrieved, ranked, budgeted research context, with every passage traceable and every citation re-validated against the live library.

**Constraints carried over:** Groq Free tier only, with no paid provider or fallback. `GROQ_API_KEY` stays server-side. No embeddings, vector database, database, authentication or cloud sync. No UI redesign. No new dependencies. Every automated test runs with no key and no network.

Decisions that need your approval are labelled **B-D1 … B-D8** (§14). Everything else follows from approved M4-A decisions (A1–A12 in `docs/M4-A-decisions.md`).

---

## Contents
1. [Existing architecture and reusable components](#1-existing-architecture-and-reusable-components)
2. [Proposed M4-B architecture](#2-proposed-m4-b-architecture)
3. [Context retrieval and ranking strategy](#3-context-retrieval-and-ranking-strategy)
4. [Context budget and token management](#4-context-budget-and-token-management)
5. [Conversation-history strategy](#5-conversation-history-strategy)
6. [Context freshness and invalidation](#6-context-freshness-and-invalidation)
7. [UI changes within the AI Chat panel](#7-ui-changes-within-the-ai-chat-panel)
8. [Citation and research traceability](#8-citation-and-research-traceability)
9. [Error handling and privacy](#9-error-handling-and-privacy)
10. [Implementation milestones](#10-implementation-milestones)
11. [Files expected to change](#11-files-expected-to-change)
12. [Test strategy](#12-test-strategy)
13. [Acceptance criteria](#13-acceptance-criteria)
14. [Decisions for approval and architectural risks](#14-decisions-for-approval-and-architectural-risks)

---

## 1. Existing architecture and reusable components

### 1.1 The key finding

**M4-A built the whole server pipeline and most of the browser-side libraries, but nothing in the UI uses them yet.**

`components/research/AIChatPanel.tsx` is still the M1 placeholder. It matches keywords against `MOCK_REPLIES` in `lib/mock-data.ts`, waits 900 ms and shows canned text with `[S#]` markers. It never calls `/api/ai/chat`. M4-B is therefore mainly **integration and orchestration** work: it adds no new retrieval, storage or citation engine.

### 1.2 Inventory (inspected in the code)

| Area | Existing code | State | M4-B use |
|---|---|---|---|
| Chat API | `app/api/ai/chat/route.ts` → `lib/ai/server/chat.ts` `handleChat` | Done, tested (route + e2e17) | **Reused unchanged.** Validation, manifest, limiter, provider, NDJSON stream. |
| Provider | `lib/ai/server/{provider,groq,mock,runtime,config}.ts` | Done | Unchanged. The mock cites the first passages in the prompt, so the full citation path runs in QA. |
| Free-tier limiter | `lib/ai/server/limiter.ts` | Done; configured limits are the ceiling | Unchanged. The UI only *displays* its `warning` and `error` events. |
| Request validation | `lib/ai/server/validate.ts` | Done; caps passages (40), history (4 turns), characters | Unchanged. Note: it **drops passages with empty text**, which would shift `[P#]` numbering (§8.3). |
| Stream protocol | `lib/ai/events.ts` (`readEvents`, `EventDecoder`, padded `start`) | Done | **Reused** by the new browser client. |
| Document text | `lib/ai/document-text.ts` `documentParagraphs` | Done; strips HTML, writes citations out as APA text, tracks headings | **Reused** for the active document, the selection's document and project documents. |
| Candidate collection | `lib/ai/retrieval/collect.ts` `collectCandidates(snapshot, scope, selection)` | Done; drafts, sources, evidence excerpts, notes and PDF pages; skips deleted sources, evidence of missing sources and PDFs without text, and **counts** what it skipped | **Reused.** Extended only through a thin wrapper (§3). |
| Ranking | `lib/ai/retrieval/rank.ts` BM25 + coverage + boosts (attached 1.6×, cited 1.3×), `pinned` | Done | **Reused.** One small, backward-compatible extension (§3.4). |
| Tokenizer | `lib/ai/retrieval/tokenize.ts` | Done | Reused. |
| Packing | `lib/ai/context.ts` `packContext`, `trimHistory` | Done; question → history (20%) → pinned → ranked, skipping what does not fit, counting `omitted` | **Reused**, with a selection cap and reserved shares (§4). |
| Budget | `lib/ai/budget.ts` (5,000 input / 1,500 output, 3.5 chars/token + 15%) | Done | Reused. No new numbers. |
| Prompt | `lib/ai/prompt.ts` (system prompt, passage format, "(none: nothing matched)") | Done | Unchanged. |
| Citations | `lib/ai/citations.ts` (streaming marker parser, manifest validation, free-text flags, `citationDisplayState`) | Done; server side used; **display-time check unused** | **Reused** in the browser for live re-checks. |
| Conversations | `lib/ai/conversation.ts` `ConversationStore` + `createMemoryConversationStore` (A6 limits, quote snapshots) | Done, unused by the UI | **Reused** as the panel's store (memory only; persistence is M4-C). |
| Active document and editor | `Workspace.tsx`: `htmlRef` (live HTML per document), `latest` ref (projects, sources, attachments, evidence, links, active ids), Tiptap `onSelectionUpdate` | Done | Read at send time through a getter (§2). |
| Selection | `Workspace.tsx` `selectionText` (**truncated to 280 characters**, display copy) | Done | Display only. M4-B reads the **full** selection from the editor at send time (A5: "untrimmed copy"). |
| Projects and documents | `lib/documents.ts` `findDocument`, project state | Done | Read-only. |
| Sources and attachments | `lib/sources.ts` `activeSources`, `lib/attachments.ts` `sourcesForDocument` | Done | Read-only, through `collectCandidates`. |
| Evidence and links | `lib/evidence.ts` `evidenceForDocument`, `evidenceSourceState` | Done | Read-only, through `collectCandidates`. |
| PDF text | `usePdfLibrary().readPages` → IndexedDB `scholara-files`, `PdfFile.extraction.status` | Done | Read-only, through `collectCandidates`. |
| Research search | `lib/research-search/*`, `useResearchSearch` (phrase/all-words matching, snippets, live updates) | Done (M3-I) | **Not reused for ranking.** It answers a different question (exact matches for a user's query, unranked by relevance) and has no budget logic. Its PDF `readPages` access path is shared. M4-B neither duplicates nor changes it. |
| Navigation | `Workspace.tsx` `openPdf(fileId, page, excerpt)`, `showSource(id)`, `setEvidenceFocus`, `setTab` | Done | Reused for citation clicks. |
| QA | `qa/run-matrix.sh` (17 suites, server started with `AI_PROVIDER=mock`), `qa/e2e.mjs` check 6 uses the chat panel | Done | e2e17 unchanged; one new suite (§12). |

### 1.3 Gaps M4-B must close

1. **No browser client** for `/api/ai/chat`: fetch, NDJSON reading, pre-stream JSON errors, Stop, stall detection.
2. **No orchestration** joining snapshot → collect → rank → pack → send → render.
3. **Generic questions retrieve nothing.** "Summarise the main argument of this document" shares almost no keywords with the draft, so BM25 scores most passages at 0 and `rankPassages` drops them. Document-level questions need anchor context (§3.3).
4. **Follow-up questions retrieve nothing.** "What about its limitations?" has no topical terms (§3.4).
5. **A large selection can disappear silently.** `packContext` skips any passage that does not fit, and that includes the pinned selection (§4.3).
6. **One long PDF can crowd out everything else** in the ranked list (§3.5).
7. **No transparency record.** `StoredMessage.context` keeps counts only, so the UI cannot show which records informed an answer (§7, §8).
8. **No way for the UI to know whether AI is configured** before the first question (B-D4).
9. **Old mock chat code** (`MOCK_REPLIES`, `FALLBACK_REPLY`, `ChatMessage`, `RetrievedPassage`, and `ChatScope` in `lib/types.ts`) becomes dead code (B-D5).

---

## 2. Proposed M4-B architecture

```
BROWSER
 Workspace (unchanged state; adds two getters and three navigation callbacks for the panel)
   getResearchSnapshot(): ResearchSnapshot   ← latest ref + htmlRef + pdfLib.files/readPages (read at send time)
   getSelection(): { text, documentId } | null ← editor.state, untruncated, read at send time
        │
 AIChatPanel (same tab, same layout) ── useAiChat (hook: state + store + abort)
        │                                 │
        │                 lib/ai/research-context.ts  buildResearchContext()   [NEW, pure, no React]
        │                   1. collectCandidates(snapshot, scope, selection)      (existing)
        │                   2. anchors for document-level questions               (new, §3.3)
        │                   3. rankPassages(question, candidates, followUpTerms)  (existing + small extension)
        │                   4. diversify + dedupe                                 (new, §3.5)
        │                   5. packContext(... reserved shares, selection cap)    (existing + small extension)
        │                   → { body, report: ContextReport }  (what is sent, what was left out and why)
        │                 lib/ai/history.ts  historyFor(conversation)                       [NEW, pure]
        │                 lib/ai/client/chat-client.ts  streamChat(body, signal) → AiEvent  [NEW]
        │                 lib/ai/client/chat-state.ts   reducer: events → message state     [NEW, pure]
        │                 ConversationStore (memory, existing)  ← one per document (B-D1)
        ▼
 POST /api/ai/chat  (UNCHANGED server: validate → manifest → limiter → Groq/mock → citations → NDJSON)
 GET  /api/ai/status (NEW, optional B-D4: { mode: "off"|"mock"|"groq", model }; no secrets)
```

**Why it is shaped this way:**
- **The server stays unchanged.** Research data already stays in the browser (A5), and the server already re-validates everything. Changing the route would mean re-verifying the security work of M4-A for no gain.
- **All new logic is pure functions** (`research-context`, `history`, `chat-state`), so it is unit-testable without React, a DOM, a key or a network. React code is limited to a thin hook and presentational components.
- **Workspace changes are getters, not state.** The panel reads the latest data at the moment of sending. That makes stale context impossible by construction (§6), and it avoids adding more state to `Workspace.tsx` (already 940 lines).

---

## 3. Context retrieval and ranking strategy

### 3.1 Sources of context (all existing, read-only)

| Kind | Read from | Evidence? | Label (shown to model and user) |
|---|---|---|---|
| `selection` | editor selection, full text | No (user's words) | "Your selection" |
| `draft` | `documentParagraphs` of the active document; all project documents in project scope | No | "Your draft “Title”, Heading" |
| `source` | non-deleted sources: title, container, year, abstract | Yes | APA narrative, e.g. "Vaswani et al. (2017)" |
| `evidence` | evidence excerpts (quote, paraphrase, finding, statistic, note type) of live sources | Yes | "Vaswani et al. (2017), PDF page 4" / ", p. 12" |
| `note` | evidence `notes` (user's interpretation), kept separate from the excerpt | No | "Your note on …" |
| `pdf` | extracted PDF page text, split into ≤ 1,200-character pieces, 1-based page | Yes | "Vaswani et al. (2017), PDF page 4" |

**Project context:** "Include relevant project context where appropriate" is delivered by the existing `project` scope, which collects the drafts of every document in the active project. The library (sources, evidence, PDFs) is global in Scholara, so it is always searched. Relevance boosts favour what is attached, linked or cited in the active document.

### 3.2 Ranking (existing)

BM25 (k1 1.2, b 0.75) over text plus keywords (authors, tags), multiplied by query coverage (matched terms ÷ query terms) and by the relationship boost: attached source or linked evidence 1.6×, source cited in the document 1.3×. Deterministic, and passages scoring 0 are dropped. **Not changed.**

### 3.3 Anchors for document-level questions (new; closes gap 3)

When the scope is `document` or `project`, a small, fixed set of **anchor passages** is added even if their keyword score is 0:
- the active document's **heading outline**, as one passage of headings only;
- its **first paragraph under each top-level heading**, in document order, until the anchor share runs out (§4).

**Not anchored:** sources, evidence and PDFs are only included by relevance (score > 0), so generic questions never flood the request with unrelated library material.

**Why:** without anchors, "Summarise this document" sends the model nothing from the document and the model correctly answers that it has no context. Anchors are the user's own draft, labelled as such, so they never count as evidence.

### 3.4 Follow-up queries (small extension to `rankPassages`; closes gap 4)

`rankPassages(query, items, opts?)` gains an optional `secondaryQuery`: the previous user question in the same conversation, at **half weight** for term frequency and coverage. Without `opts`, the behaviour and output are byte-for-byte unchanged, so the existing tests keep passing.

**Why:** "What about its limitations?" should still find the passages on the topic of the previous question. Only the previous *user question* is used, never the assistant's answer, so the model's own wording cannot steer retrieval.

### 3.5 Diversity and deduplication (new post-ranking step; closes gap 6)

After ranking and before packing:
- **Per-file cap:** at most 3 PDF pieces per file, and at most 4 passages per source of any kind among the first N packed. Lower-ranked extras stay eligible only if budget remains after every other candidate.
- **Duplicate removal:** an evidence excerpt captured from a PDF page (`ref.fileId` and `ref.page` equal) suppresses a PDF piece of that page whose normalised text contains the excerpt. Identical normalised texts are kept once.

**Why:** with about 5,000 input tokens, three near-identical pieces of one page waste a third of the context.

### 3.6 Exclusions (existing, now surfaced)

`collectCandidates` already excludes and **counts**:
- deleted sources;
- evidence whose source is deleted or missing;
- PDFs of deleted sources;
- PDFs without extracted text (status `pending`, `extracting`, `no-text` or `failed`, or text missing in IndexedDB).

M4-B adds one more counted reason: **the PDF library is unavailable or still loading**. In that case `readPages` is not called and PDFs are counted as "not searched". All of these counts are shown to the user (§7.3).

### 3.7 Performance

`collectCandidates` reads extracted page text from IndexedDB for every question, one file at a time. A5 measured about 200 ms for 100 PDFs × 200 pages. M4-B adds no index or cache (none is approved), shows "Gathering research…" while collection runs, and aborts collection if the user presses Stop.

---

## 4. Context budget and token management

**All figures are existing M4-A values (A10). M4-B adds no new limit.** Budget: **5,000 estimated input tokens**; 1,500 completion tokens; the server reserves input + 1,500 against the free-tier limiter.

| Slice (in priority order) | Cap | Behaviour when over |
|---|---|---|
| System prompt + headings | fixed, about 340 tokens (1,029 characters + 40) | — |
| Question | ≤ 4,000 characters (existing) | Input blocked above the limit, with a counter |
| History | ≤ 20% (1,000 tokens), ≤ 4 turns, ≤ 1,200 characters per turn (existing) | Oldest turns dropped first |
| Selection (pinned) | **≤ 30% (1,500 tokens), new cap** | Cut at a sentence boundary and marked "selection shortened to fit", **never silently dropped** (closes gap 5) |
| Anchors (§3.3) | **≤ 15% (750 tokens), new reserved share** | Fewer anchor paragraphs |
| Ranked passages | the remainder | Skip-and-try-next (existing); every skipped item counted as `omitted` |

- **Estimation:** 3.5 characters per token plus a 15% margin (existing). The server re-checks independently: it refuses above 110% of the budget, and above the hard character cap.
- **Before sending:** the browser makes sure the packed request passes `maxPromptChars`, so the server's 413 is never reached in normal use. If it still happens, the error is shown (§9).
- **Displayed after an answer:** the `done` event's usage (reported or estimated) appears in the context report. The `warning` event (80% of a limit) appears as a one-line notice.
- **Zero-cost refusal (B-D3):** if packing yields **no passages at all** (empty project, nothing matched, no selection), the browser does **not** call Groq and answers locally: "Nothing in your research matched this question." This saves free-tier quota on answers that could only say "insufficient context".

---

## 5. Conversation-history strategy

- **Store:** the existing in-memory `ConversationStore`, created once in the panel's hook. It is lost on reload (A6; persistence is M4-C).
- **Granularity (B-D1, recommended):** **one active conversation per document**, which the existing `Conversation.documentId` already supports. Switching documents shows that document's conversation, and switching back restores it. "New conversation" starts an empty one; the old one is kept in memory until reload, and is never deleted automatically.
- **What is sent as history:** `historyFor(conversation)` builds `HistoryTurn[]` from stored messages:
  - user questions verbatim;
  - assistant answers with each citation **written out as its label in parentheses**, e.g. "… quadratic cost (Vaswani et al. (2017), PDF page 4)". **Never as `[P#]`**: markers are per-request and the server rejects stale ones (A8 T9);
  - `error` answers and locally answered "nothing matched" replies are excluded; `stopped` and `incomplete` answers are included with "(answer incomplete)" appended;
  - then trimmed by the existing `trimHistory` (newest first, 20% share, 4 turns).
- **History is not research.** It is sent in its own prompt section ("EARLIER IN THIS CONVERSATION"), never as passages, so it can never be cited or count as evidence. Research is **re-retrieved for every question** (A6: "each turn rebuilds its context").

---

## 6. Context freshness and invalidation

**Principle:** there is no context cache to invalidate. Every question builds its context from scratch at the moment Send is pressed.

| Change | Handling |
|---|---|
| Document edited | `htmlRef` holds the live HTML; the next question reads it. |
| Active document switched | The next question uses the new document; the conversation switches with it (B-D1). An answer still streaming finishes into the conversation it was asked in. |
| Document deleted | Its conversation is no longer reachable; any in-flight request is aborted. |
| Source, evidence or PDF added, edited, deleted or restored | Read fresh on the next question. Existing answers re-check every citation against the live library **each time they render** (`citationDisplayState`), and show deleted, missing or PDF-removed states. A citation is never redirected. |
| PDF extraction finishes | The file's pages are included on the next question. |
| Selection changed after sending | No effect: the selection was copied when the question was sent. |
| `[P#]` markers | Per request only; never stored or resent. |
| Earlier answer quotes | Quote snapshots (≤ 500 characters) are kept for display only, labelled "as it was when asked" if the live text differs. They are never resent as passages. |

**Why not cache:** a cache would need invalidation hooks into every store (projects, sources, attachments, evidence, links, PDFs), which means more coupling to the M1–M3 code and more ways to send stale research. Collection is fast enough (§3.7).

---

## 7. UI changes within the AI Chat panel

**No redesign.** Same tab, same message layout, same composer, same colours and components (`Collapsible`, existing buttons). The changes are:

### 7.1 Composer
- Scope control: "This document" and "Selected text" as now, **plus "This project" (B-D2)**. The selection preview keeps its 280-character display copy, but the full selection is sent.
- While answering, the Send button becomes **Stop**. One request at a time (the free-tier concurrency of 1).
- After a rate limit, the question is restored to the input and a countdown appears ("Groq's free-tier limit was reached. Try again in 42 s."). Send is disabled until it ends.

### 7.2 Answer
- Streaming text, with "Gathering research…" → "Thinking…" → text. "Still working…" appears after 60 s without events (A10).
- Inline citation chips at the citation `at` offsets, showing the **label from the manifest** (APA from the live `Source`), never model-written text. State styles: ok / deleted / missing / PDF removed.
- Flags ("unverified reference") shown inline in a muted style for unknown or malformed markers and model-written "(Smith, 2020)" or "p. 12".
- Status line for `stopped`, `incomplete`, `length` ("answer cut short at the free-tier output limit") and `error`.
- A small "Interpretation by AI. Check the cited passages." caption (A8: no "supported" badge anywhere).

### 7.3 Context report (collapsible, under each answer; replaces the mock "Other passages retrieved")
- **"Research used (N)"**, grouped as: Your document / Sources / Evidence / PDF pages / Your notes / Your selection. Each item shows its label and the snapshot text the model received, and is clickable (§8.4). Cited items are marked "cited".
- **"Conversation history: K earlier turns sent"**, a separate line. It is not research.
- **"Not included"**: "12 passages over the free-tier budget", "2 PDFs have no extracted text", "1 deleted source", "PDF library not loaded".
- **No research found:** an explicit notice ("No sources, evidence or PDF pages matched. The answer uses only your draft." or the zero-cost local reply from B-D3).
- Usage: "≈ 3,900 tokens sent · 420 generated" (estimated or reported).

The heading **"Sources cited"** is kept for the cited-records group, so `qa/e2e.mjs` check 6 stays valid unchanged.

### 7.4 Panel-level notices
- **AI off** (B-D4): input disabled, with a one-line setup hint ("Add GROQ_API_KEY to .env.local and restart"). The rest of the workspace is unaffected.
- **First use** (A9, B-D6): a one-time notice of what is sent to Groq, that it is the free tier with no cost, the approximate limits, and that Scholara never upgrades the plan.
- **Near limit:** the `warning` event as a one-line banner.

---

## 8. Citation and research traceability

### 8.1 Guarantees (from A8, now visible)
1. Every displayed citation maps to a passage that was actually sent, with its Scholara ids and page.
2. Page numbers and authors only ever come from the manifest and the live library.
3. Unknown, malformed and stale markers are dropped and flagged (server, existing).
4. Draft, note and selection citations are labelled as the user's own words and never count as evidence.
5. A valid citation is **not** proof of support. The UI says "interpretation".

### 8.2 Recorded per answer (extends `StoredMessage`, B-D7)
An optional `context` report: `{ passages: number; omitted: number; sent: { marker, kind, label, ref, quote }[]; skipped: {...counts}; historyTurns: number; anchors: number }`. `quote` is the existing ≤ 500-character snapshot. **This stores references plus a short snapshot, never whole records** (A6), and stays within the 64 KB per-message limit (40 passages × ~700 bytes ≈ 28 KB worst case). `validMessage` accepts the new optional field; old messages without it remain valid.

### 8.3 Marker numbering integrity (risk found during inspection)
The server numbers passages in the order received, **after dropping passages whose text is empty** (`validate.ts`). If the browser ever sent an empty passage, every later marker would be off by one.

**Mitigations:**
- the browser drops empty passages before sending;
- the client checks `start.passages === body.passages.length` and, if they differ, shows citations without the snapshot mapping (labels from the event only) and records a warning;
- the client also matches each `citation` event's `ref` and `label` against the sent passage it maps to.

A unit test covers this.

### 8.4 Click-through
- **PDF:** opens the reader at the page, with the passage highlighted (`openPdf(fileId, page, quote)`).
- **Evidence:** switches to the Evidence tab and focuses the record (`setEvidenceFocus`).
- **Source:** opens the source detail (`showSource`).
- **Draft or selection:** if it is the active document, scrolls to the paragraph when it is still found, otherwise shows the snapshot.
- **Deleted, missing or removed:** shows the snapshot with its state. It never opens a different record.

---

## 9. Error handling and privacy

### 9.1 Error and edge states

| Condition | Behaviour |
|---|---|
| AI not configured (503 `not_configured`) | Panel notice, input disabled (or shown on first send if B-D4 is declined) |
| Empty document | No draft passages; library still searched; report says "This document is empty." |
| Empty project / no research at all | Zero-cost local reply (B-D3) |
| Selection scope with no selection | Send disabled (as now) |
| Deleted or missing sources, evidence of missing sources | Excluded and counted (existing); old citations show their state |
| PDF without extracted text / extraction running or failed | Excluded and counted, with the reason |
| PDF library loading or unavailable | PDFs not searched; counted; answer still sent |
| Insufficient context | The model is instructed to say so (existing prompt); UI shows "no research matched" |
| 413 `too_large` | "Too much context. Ask a narrower question." Question kept |
| 429 `rate_limited` / `local_limit` | Countdown from `retryAfter`; names the counter (per minute or per day); question kept |
| 498 `capacity`, 5xx, `network` | Message, question kept, a manual Retry button (no automatic retries from the browser; the server already retries once, A9) |
| 403 `non_free_plan` | The server's message, verbatim; no retry offered |
| 403 `forbidden` (token) | "Local AI access token missing or wrong" |
| Mid-stream `error` / `incomplete` | Partial text kept, marked incomplete |
| Stop | Abort; partial text kept, marked stopped. The server keeps the full reservation (A10) |
| `length` | "Answer cut short at the free-tier output limit" |
| Store full (`ConversationStoreError("limit")`) | Answer stays on screen, marked "Not saved" (A6) |
| Malformed stream line | Skipped (existing `parseEventLine`) |

### 9.2 Free-tier respect
- The browser never retries automatically and sends one request at a time.
- It honours `retryAfter` and the zero-cost refusal.
- The server limiter (unchanged) is the authority. The UI only reflects it.

### 9.3 Privacy
- Research stays in the browser. Only the packed passages, the history and the question are sent, and the context report shows the user **exactly** what was sent.
- The key stays server-side. The client sends no secrets, and the optional status route returns only `mode` and `model`.
- The server logs counts only (existing redacted log). The browser logs nothing.
- Prompt injection: passages are data (existing system prompt). The model cannot cause navigation, writes or tool calls; citation chips only open records by validated id.
- Conversations are in memory only. Nothing is written to `scholara:v1` or `scholara-files`. The first-use flag (B-D6) uses its own key, `scholara:ai-notice-seen`, and never touches the existing payload.

---

## 10. Implementation milestones

Each step ends with Vitest, tsc and lint passing. Browser QA runs at B6.

| Step | Work | Verification |
|---|---|---|
| **B0** Preflight | Read-only: `git status`, Vitest (599), tsc, lint, build at `ec21ae5` | Report |
| **B1** Context builder | `lib/ai/research-context.ts`: anchors, diversity/dedupe, selection cap, reserved shares, `ContextReport`; `rankPassages` `secondaryQuery`; `packContext` options (backward compatible) | Unit tests §12.1; existing ai-context/ai-retrieval tests unchanged and green |
| **B2** History and record | `lib/ai/history.ts`; optional `context` report on `StoredMessage` + validation | Unit tests |
| **B3** Client | `lib/ai/client/chat-client.ts` (fetch, JSON errors, NDJSON, abort, stall timer); `lib/ai/client/chat-state.ts` (pure reducer); optional `GET /api/ai/status` | Unit tests + integration against `handleChat` with the mock (§12.2) |
| **B4** Panel wiring | `useAiChat` hook; `AIChatPanel` rewritten internally (same layout); `RightPanel` props; Workspace getters and callbacks; remove old mock chat code (B-D5) | tsc, lint, existing e2e suites |
| **B5** Transparency and citations | Citation chips, live state, context report, click-through, notices | Unit tests on the view-model helpers; e2e18 |
| **B6** Graceful states and QA | All §9.1 states; new `qa/e2e18-ai-chat-context.mjs`; README, qa/README, run-matrix | Full Chrome and WebKit matrix |
| **B7** Regression | Vitest, tsc, lint, build, bundle scan for `GROQ`, full matrix | Report to you, then stop for approval before any commit |
| *B8 (optional)* | A12 live test on Groq Free tier with your key and fixture data only, ≤ 20 requests, about 50K tokens | Only with separate explicit approval |

---

## 11. Files expected to change

**New**
- `lib/ai/research-context.ts`: orchestration, anchors, diversity, `ContextReport`
- `lib/ai/history.ts`: conversation → `HistoryTurn[]`
- `lib/ai/client/chat-client.ts`: browser stream client
- `lib/ai/client/chat-state.ts`: pure answer-state reducer
- `components/research/useAiChat.ts`: hook (store, send, stop, retry, countdown)
- `components/research/ai/AnswerView.tsx`, `components/research/ai/ContextReport.tsx`: presentational pieces of the existing panel
- `app/api/ai/status/route.ts` and `lib/ai/server/status.ts` (only if B-D4 is approved)
- `tests/ai-research-context.test.ts`, `tests/ai-history.test.ts`, `tests/ai-chat-client.test.ts`, `tests/ai-chat-state.test.ts`, `tests/ai-chat-integration.test.ts`
- `qa/e2e18-ai-chat-context.mjs`

**Modified**
- `components/research/AIChatPanel.tsx`: internals replaced; layout and classes kept
- `components/research/RightPanel.tsx`: panel props
- `components/layout/Workspace.tsx`: two getters, three callbacks passed down; no new persistent state
- `lib/ai/retrieval/rank.ts`: optional `secondaryQuery` (backward compatible)
- `lib/ai/context.ts`: optional selection cap and reserved shares (backward compatible)
- `lib/ai/conversation.ts`: optional `context` report on messages, plus validation
- `lib/types.ts`, `lib/mock-data.ts`: remove dead mock-chat types and replies (B-D5); `SUGGESTED_QUESTIONS` kept
- `README.md`, `qa/README.md`, `qa/run-matrix.sh` (add e2e18), `docs/M4-B-plan.md` (status)

**Not changed:** `lib/ai/server/{chat,validate,limiter,groq,mock,config,access,runtime,log,passages,provider}.ts`, `lib/ai/{citations,events,prompt,budget,document-text}.ts`, `lib/ai/retrieval/collect.ts` (wrapped, not edited), all M1–M3 libraries, storage schemas, `package.json`.

---

## 12. Test strategy

All tests use the MockProvider or pure functions. No key, no network: run under the same `sandbox-exec` network deny used for M4-A.

### 12.1 Unit (Vitest)
- **Context builder:**
  - generic question → anchors present, labelled draft;
  - attached/linked boost ordering;
  - follow-up `secondaryQuery` finds the previous topic, and without it ranking is unchanged;
  - per-file cap and evidence/PDF dedupe;
  - selection over 30% is shortened with a marker, never dropped;
  - reserved shares respected at budget edges;
  - empty document, empty project, deleted source, evidence of missing source, PDFs pending/no-text/failed, library unavailable — each counted in the report;
  - zero passages → `nothingToSend`;
  - empty passages never emitted;
  - deterministic output.
- **History:** labels instead of markers; errors excluded; stopped marked; trimming; no `[P#]` in output.
- **Conversation:** the optional `context` field validates; old messages remain valid; 64 KB limit with 40 passages.
- **Chat client:** NDJSON across chunk boundaries; JSON error bodies for every code with `retryAfter` and `counter`; abort; stall timer; `start.passages` mismatch handling.
- **Chat state reducer:** every event type; citation offsets; flags; finish reasons; error transitions; countdown.

### 12.2 Integration (Vitest, in process)
`streamChat` driven against `handleChat` + MockProvider through an injected `fetch`, across all mock scenarios (default, slow, cutoff, length, bad_markers, no_usage, rate_limited, capacity, server_error, stream_error, non_free_plan). Checks: snapshot → context → request → events → stored message, with citations mapped to the right file and page (A8 T1–T10 end to end).

### 12.3 Browser QA (Chrome + WebKit, `AI_PROVIDER=mock`, no key)
New `qa/e2e18-ai-chat-context.mjs`, with mock scenarios injected per request through Playwright request routing (no app test hooks):
- ask in document, selection and project scope;
- progressive text, then citation chips;
- context report lists the expected groups;
- PDF citation opens the reader at the right page;
- evidence citation focuses the Evidence tab;
- delete a cited source → chip shows "deleted" and is not redirected;
- empty project → local "nothing matched" reply with no request sent (asserted with request counting);
- PDF without text reported;
- Stop keeps partial text;
- 429 countdown restores the question;
- tab switch and document switch keep the right conversations;
- AI-off notice (separate server run with no key, or via B-D4 status);
- axe colour-contrast on the new elements;
- 320–1440 px layouts.

Plus the full existing matrix (17 suites) with **no changes to existing suites**. `qa/e2e.mjs` check 6 stays valid because the "Sources cited" heading is kept.

---

## 13. Acceptance criteria

1. Asking a question in the AI Chat tab sends a real request to `/api/ai/chat`. No mock-data reply path remains.
2. The request contains only plain text (no HTML) from the active document, the full selection when in selection scope, and ranked sources, evidence, notes and PDF pages, within 5,000 estimated input tokens.
3. Generic document questions include anchor passages from the active document. Follow-up questions retrieve material related to the previous question.
4. Every question rebuilds context from the current state. Edits, deletions and switches made before Send are reflected, and no `[P#]` marker is ever resent.
5. Each answer's context report shows every passage sent (grouped by kind, with label and snapshot), the history turns sent (separately), what was left out and why, and a clear notice when no research matched.
6. Every citation chip shows a manifest label, re-checks the live library on render, opens the correct record and page, and is never redirected.
7. Unknown, malformed and model-written references are flagged. Nothing labelled as a reference comes from model text.
8. All §9.1 states behave as specified. The question is kept on every failure before streaming.
9. No request is sent when there is nothing to send (if B-D3 is approved). One request at a time. No browser auto-retry.
10. No changes to the server route's behaviour, to the M1–M3 libraries or storage, or to `package.json`.
11. Vitest (599 existing + new), tsc, ESLint (no errors), production build and the bundle scan pass, with `GROQ_API_KEY` unset and the network blocked for Vitest.
12. Full Chrome and WebKit matrix passes: 17 existing suites unchanged, plus e2e18.

---

## 14. Decisions for approval and architectural risks

### 14.1 Decisions

| # | Decision | Recommendation | Why |
|---|---|---|---|
| **B-D1** | Conversation granularity | One conversation per document (memory only), plus "New conversation" | Avoids history about document A being sent when asking about document B; uses the existing `documentId` field |
| **B-D2** | Add a "This project" scope option | Yes | Delivers "project context"; the server and collector already support `project` |
| **B-D3** | Zero-cost local reply when nothing can be sent | Yes | Saves the ~25–30 daily free-tier questions |
| **B-D4** | `GET /api/ai/status` (mode and model only) | Yes, with the same same-origin checks | Lets the panel show "AI is off" before the user types; returns no secrets |
| **B-D5** | Remove the M1 mock chat code (`MOCK_REPLIES`, `FALLBACK_REPLY`, `ChatMessage`, `RetrievedPassage`, `ChatScope` in `lib/types.ts`) | Yes | Dead code once the panel is wired; the welcome text and `SUGGESTED_QUESTIONS` are kept |
| **B-D6** | First-use notice remembered in `localStorage` key `scholara:ai-notice-seen` | Yes | A9 requires the notice; a separate key leaves `scholara:v1` untouched |
| **B-D7** | Add the optional `context` report to `StoredMessage` | Yes | Required for transparency; backward-compatible; stays within A6 limits |
| **B-D8** | Optional live test (A12 / B8) | Decide later | Not needed for acceptance; free tier only, your key, separate approval |

### 14.2 Risks

| Risk | Impact | Mitigation |
|---|---|---|
| Keyword retrieval misses paraphrases and synonyms (no embeddings) | Relevant passages not sent | Anchors, follow-up terms and boosts; the context report makes misses visible; embeddings only by separate proposal |
| Small budget (5,000 tokens) | Shallow answers on broad questions | Diversity and dedupe; "omitted" shown; project scope used deliberately |
| Marker off-by-one if an empty passage reaches the server | Wrong record cited | Empty passages dropped client-side; `start.passages` check; ref/label match; test |
| Model attaches a valid marker to the wrong claim | Misleading support | "Interpretation" label; passages shown verbatim; no "supported" badge (A8 T7) |
| Model ignores markers or invents references | Uncited or flagged text | Server flags; free-text references never become chips; measurable only in B8 |
| Prompt injection inside PDF text | Model follows embedded instructions | Existing "treat passages as data" prompt; the model has no tools; output is only text and validated ids |
| Reading all PDF text per question | Latency with large libraries | Sequential reads (existing), "Gathering research…" status, Stop aborts; measured in QA; cache only by separate proposal |
| `Workspace.tsx` size and coupling | Regressions in M1–M3 | Read-only getters and existing callbacks only; logic in pure modules; full existing matrix |
| Answer streaming while the user switches or deletes a document | Answer lands in the wrong place | Answer bound to the conversation it was asked in; delete aborts |
| Free-tier quota exhaustion (shared organisation-wide) | AI unavailable for hours | Countdown and counter shown; zero-cost refusal; no auto-retry; server limiter unchanged |
| In-memory conversations lost on reload | User surprise | Stated in the first-use notice; persistence is M4-C |
| History carries text about since-deleted research | Old content resent as history | History is the user's own conversation, sent as history and never as evidence; it is trimmed to 4 turns |

---

## 15. Implementation record (M4-B, not committed)

### 15.1 Additional requirements given at approval
1. **Strict project boundary** in all retrieval (§15.2, deviation D1).
2. The B-D3 local reply never fabricates findings or poses as AI: it is labelled "Scholara · not an AI answer", states that the question was not sent, and lists only factual reasons (counts), never content or references (`lib/ai/client/local-reply.ts`).
3. `/api/ai/status` is read-only and returns an allow-list only: `available`, `provider`, `model`, `maxInputTokens`. A unit test asserts that the key, token, limits, origins and guard never appear.
4. The first-use notice states what is sent (question, recent turns, and from this project only: document or selection text, evidence excerpts and notes, source details, PDF page text with pages), to whom (Groq / GroqCloud, data in Google Cloud in the US, free tier, logs up to 30 days unless opted out), and that each answer lists what was sent. With the mock provider it says nothing is sent to Groq.
5. Stored answers keep every sent passage (`marker`, `kind`, `label`, `ref` with source/evidence/file ids and page, ≤ 500-character snapshot) and every citation with its ids and page (B-D7).

### 15.2 Deviations from this plan
| # | Plan said | Implemented | Why |
|---|---|---|---|
| D1 | §3.1: the global library is always searched, with boosts | **Only records that belong to the active project** are collected: sources attached to or cited in a project document (live editor HTML), evidence linked to a project document or of those sources, PDFs of those sources. Other projects' documents and unused library records are never read; `readPages` refuses files outside the project. Counts are reported. | Additional requirement 1 |
| D2 | §3.5: per-source cap of 4 for all kinds | The per-source cap applies to evidence, notes and source details; PDF text is limited by the per-file cap (3) only | Found in testing: PDF pieces counting toward the source cap pushed that source's own evidence behind its page text |
| D3 | §11: `lib/ai/server/access.ts` unchanged | `checkAccess` gained an optional `{ requireJson }` (default true, chat route unchanged) | So the GET status route reuses the same origin and token checks |
| D4 | B-D4: status returns mode and model | Also `maxInputTokens` | The browser packs to the server's configured budget; not sensitive |
| D5 | §11: M1–M3 UI unchanged | `components/ui/Collapsible.tsx`: count colour `text-muted/70` → `text-muted` | Failed WCAG AA colour contrast (axe) once answers show collapsible sections; affects the Sources panel count too (slightly brighter) |
| D6 | §7.3: report lists duplicates under "Not included" | Not listed (count kept in the stored report) | Duplicate text was sent once; listing it as "not included" was misleading |
| D7 | §7.4 / B-D6 | The notice is shown until dismissed but does not block sending; hidden when AI is off | Blocking would change existing chat behaviour (e.g. `qa/e2e.mjs` check 6); the notice is visible above the conversation from the first open |
| D8 | — | `SCHOLARA_AI_TOKEN`: the panel cannot send the optional local token; when it is set the panel shows the refusal | No token-entry UI was approved; documented in README |
| D9 | §3.3: first paragraph under each top-level heading | First paragraph under each heading (any level), within the 15% anchor share | Simpler and bounded by the same share |
| D10 | — | Error details of a failed answer are kept with the on-screen thread, not in `StoredMessage` | No schema field was approved for them; the message status is stored |

### 15.3 Files
- **New:** `lib/ai/research-context.ts`, `lib/ai/history.ts`, `lib/ai/client/{chat-client,chat-state,local-reply}.ts`, `lib/ai/server/status.ts`, `app/api/ai/status/route.ts`, `components/research/useAiChat.ts`, `components/research/ai/{AnswerView.tsx,ContextReport.tsx,citation-view.ts}`, `tests/ai-{research-context,history,chat-client,chat-integration}.test.ts`, `qa/e2e18-ai-chat-context.mjs`.
- **Modified:** `components/research/AIChatPanel.tsx` (internals replaced, same layout), `components/layout/{RightPanel,Workspace}.tsx` (props, read-only getters, existing navigation callbacks), `lib/ai/retrieval/rank.ts` (optional `secondaryQuery`; unchanged output without it), `lib/ai/conversation.ts` (optional `origin` and `context.report`, validated), `lib/ai/types.ts` (`AiStatus`), `lib/ai/server/access.ts` (D3), `components/ui/Collapsible.tsx` (D5), `lib/types.ts` and `lib/mock-data.ts` (B-D5: mock chat types and replies removed; `SUGGESTED_QUESTIONS` kept), `README.md`, `qa/README.md`, `qa/run-matrix.sh`.
- **Unchanged:** the chat route and its server modules (other than D3), citations, events, prompt, budget, document text, `collect.ts`, storage schemas, `package.json`.

### 15.4 Robustness fix found in self-review
If gathering research fails unexpectedly (for example the PDF text store), the panel shows "Scholara could not gather the research for this question, so nothing was sent to the AI", labelled as Scholara's message, and returns the question to the input. Nothing is sent.

### 15.5 Verification (final code)
- Vitest: **662 / 662** (599 existing + 63 new), with `GROQ_API_KEY` unset and outbound network denied (`sandbox-exec`).
- TypeScript: clean. ESLint: 0 errors, 50 warnings (all in `qa/`, as before M4-B).
- Production build: passes; `/api/ai/status` is dynamic (`ƒ`). Bundle scan: no key or token values; only the variable names in the panel's setup help text.
- Browser QA, mock server with no key: Chrome **1,221 / 1,221**, WebKit **1,220 / 1,220** (18 suites each; e2e9's clipboard check is Chrome-only). The `qa/README.md` total was corrected: it read 1,161 while its own rows summed to 1,177 before M4-B.
