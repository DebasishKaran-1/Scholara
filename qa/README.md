# Scholara browser regression suites

End-to-end regression suites that drive the real app in **Chrome** and **WebKit** with `playwright-core`.
They complement the Vitest unit tests in `tests/` (which cover the pure data layer only).

Suites 1–13 are the M1–M3-H suites recovered after the original QA folder was lost (two of them in M3-I
variants, see below). Suites 14–16 were written for M3-I (unified research search). Every suite prints one
`PASS`/`FAIL` line per check and ends with a summary: `N/N checks passed` (1–13) or
`<suite> [browser]: N/N passed` (14–16).

## Requirements

- Node 22.6+. Suites 14–16 and `gen-fixtures.mjs` import `tests/pdf-fixtures.ts` directly, so they run with
  `--experimental-strip-types` (the runner passes it to every suite; it has no effect on plain `.mjs`).
- Google Chrome installed (the suites use Playwright's `channel: "chrome"`).
- Playwright's WebKit build for `playwright-core` 1.65.2 (revision 2388 in `~/Library/Caches/ms-playwright`).
  If it is missing, Playwright's installer can fetch it (`npx playwright-core install webkit` from this folder).
- The `timeout` command, used by the runner (found at `/usr/bin/timeout` on the machine these were verified
  on; otherwise install GNU coreutils).
- Firefox is supported by `launch.mjs` (`BROWSER=firefox`) but is not part of the verified matrix.

## Run

```sh
# 1. Production build of the app, served on port 3000 (the suites expect http://localhost:3000)
npm run build
# Test-server environment for e2e17 to e2e22 (AI streaming, the AI Chat tab, synthesis, writing tools and semantic search): the built-in mock, no Groq key, no network. The raised
# AI_LIMIT_* values take effect only because AI_PROVIDER=mock; against Groq they are clamped to the free tier.
env -u GROQ_API_KEY AI_PROVIDER=mock AI_LIMIT_RPM=1000 AI_LIMIT_TPM=1000000 AI_LIMIT_RPD=100000 AI_LIMIT_TPD=10000000 \
  npm start -- -p 3000          # binds to 127.0.0.1; leave running in another terminal

# 2. In qa/: install the two test dependencies (once)
cd qa
npm ci

# 3. Full matrix: all 22 suites in Chrome, then all 22 in WebKit (about 30 minutes)
./run-matrix.sh                 # same as: ./run-matrix.sh chrome webkit
./run-matrix.sh chrome          # one browser only
./run-matrix.sh webkit

# One suite on its own
BROWSER=webkit node e2e11-pdf.mjs
BROWSER=webkit node --experimental-strip-types e2e14-m3i-search.mjs
```

Suites 1–13 always use `http://localhost:3000`. Suites 14–16 default to it too and accept `BASE=<url>`.

The runner prints one line per suite (exit code, seconds, load average, failures, `N/N checks passed`),
writes each suite's full output to `logs/<browser>-<suite>.log`, prints the log tail of any suite that did
not pass, and exits non-zero if any suite failed. On a failure, suites also write a screenshot, the DOM and
the console to `diag/`. `e2e7-responsive` also saves phone and tablet screenshots (`m3c-*.png`) on every
run. All of these outputs are git-ignored.

Suites run one at a time on purpose. Under heavy machine load WebKit can hit 30-second click timeouts that
are not app failures; rerun the affected suite on a quiet machine before investigating.

## Suites (all 18 run by `run-matrix.sh`, current app)

| Suite | Area | Checks (Chrome / WebKit) |
|---|---|---|
| `e2e.mjs` | Editor basics, persistence | 54 / 54 |
| `e2e2.mjs` | Documents, storage | 60 / 60 |
| `e2e3.mjs` | Sources | 62 / 62 |
| `e2e4.mjs` | Source forms, validation, import | 74 / 74 |
| `e2e5-kb-m3i.mjs` | Keyboard-only use | 53 / 53 |
| `e2e6-citations.mjs` | Citations | 85 / 85 |
| `e2e7-responsive.mjs` | Responsive layout | 108 / 108 |
| `e2e8-panel-toggle.mjs` | Panel toggles | 135 / 135 |
| `e2e9-references.mjs` | Reference list | 40 / 39 |
| `e2e10-evidence.mjs` | Evidence | 106 / 106 |
| `e2e11-pdf.mjs` | PDF import, reader, extraction | 126 / 126 |
| `e2e12-polish.mjs` | Polish, contrast (axe) | 63 / 63 |
| `e2e13-search-m3i.mjs` | Research search (M3-H checks, M3-I labels) | 47 / 47 |
| `e2e14-m3i-search.mjs` | M3-I unified search: live updates, caps and "show more", every result type and its navigation, deleted and missing sources, missing or unreadable PDFs, PDF storage unavailable, exact phrase vs the Evidence tab's all-words search | 67 / 67 |
| `e2e15-m3i-responsive.mjs` | M3-I search at 1440, 1280, 1100, 768 and 390 px: panel layout, overflow, result navigation and return to the search | 60 / 60 |
| `e2e16-m3i-regression.mjs` | Cross-feature smoke: editor and autosave, citations, references, library search, source add/delete/restore/edit, evidence, PDF extraction, reader and library-wide PDF search, panel toggles, storage version | 21 / 21 |
| `e2e17-ai-stream.mjs` | M4-A AI route with the mock provider: NDJSON headers, immediate padded first event, progressive text, Stop frees the server, cut-off and mid-stream errors, HTTP statuses, citation mapping and flags, Groq 429 and local waiting | 16 / 16 |
| `e2e18-ai-chat-context.mjs` | M4-B AI Chat tab with the mock provider (scenarios injected by request routing, no app hooks): first-use notice under its own key, read-only status route, plain-text context, strict project boundary, PDF and evidence passages with pages, citation chips and "Research used" report, click-through, history as labels, one conversation per document, project and selection scope, local "not an AI answer" reply with no request, Stop, cut-off, deleted source state, rate-limit countdown with the question restored, AI off, contrast, 320/768 px | 44 / 44 |
| `e2e19-ai-grounding.mjs` | M4-C grounded answers with the mock provider: statement classes (cited, grouped, AI interpretation, uncited), the fact flag, quotation and number result chips, "not checked" for model-written references, the passage card, counts line and disclaimer, "Research used" classes and "sent, not cited", Back to AI Chat, claim-level wording guard, scroll and open card restored after PDF, evidence and source | 33 / 33 |
| `e2e20-ai-synthesis.mjs` | M4-D research synthesis with the mock provider: Ask \| Synthesize mode (Ask unchanged), picker (project sources only, preselection, 2–8 cap, disabled when fewer than 2), free preflight that sends nothing, Cancel and focus handling, one synthesis request (task, project scope, no history, no client-only fields, sources contiguous), sectioned answer with chips and a passage button per marker, structure notes, unknown heading kept as "other", banner, source coverage and way back, plain-text Download, changed project: no request and the preview is rebuilt, Ask still works | 41 / 41 |
| `e2e21-ai-writing.mjs` | M4-E writing tools with the mock provider: Find evidence mode (no request, shared words listed, project boundary, Insert citation creates a real citation node, Open, no-match message); Insert into document (answer and synthesis inserted after the current paragraph with real citation nodes, unlinked passages as plain text with a note, marked AI-assisted, rest of the document untouched, one undo step, redo, mark survives reload, AI-assisted list, Remove all marks keeps the text) | 27 / 27 |
| `e2e22-ai-semantic.mjs` | M5 opt-in semantic search with the mock provider and a real model download (**needs internet on each run**: about 23 MB model plus runtime files from the Hugging Face Hub and a public CDN; nothing of the user's is sent): off by default with a disclosure, nothing external before it is switched on, model loads, a paraphrased question retrieves evidence the keyword search misses, another project's evidence is never sent, provenance kept, claim finder matches by meaning, vectors in their own IndexedDB, switching off returns to keyword search | 15 / 15 |
| **Total** | | **1,254 / 1,253** |

`e2e9-references` has one Chrome-only check: reading the real system clipboard back, which needs the
clipboard permissions `launch.mjs` grants in Chrome only.

### M3-I variants and the M3-H originals

M3-I intentionally changed two things the M3-H suites asserted, so two suites have M3-I versions. The
originals are kept unchanged as the M3-H baseline:

- `e2e5-kb.mjs` → `e2e5-kb-m3i.mjs`: adds one check for the new "Search research" tab stop
  (offered whenever the library has sources). All original checks are kept.
- `e2e13-search.mjs` → `e2e13-search-m3i.mjs`: same checks, adapted to the unified search's labels
  ("Search research", "Include deleted sources", "All sources"), its single status line (PDF counts are
  read exactly from the PDF section), "Show N more in this PDF" in place of "Showing the first 20", and
  the search button being offered without PDFs.

`run-matrix-m3h.sh` runs the original 13 (`e2e5-kb.mjs`, `e2e13-search.mjs`). Use it only against an
M3-H build; against the current app those two suites fail by design.

## Other files

- `launch.mjs`: starts the browser chosen by `BROWSER` (`chrome` default, `webkit`, `firefox`). Suites 1–13.
- `m3i-lib.mjs`: helpers for suites 14–16: browser launch, seeding localStorage and IndexedDB directly
  (sources, evidence, PDFs with or without stored text), and the check recorder.
- `diag.mjs`: collects console errors, page errors and failed requests; writes `diag/` on failure.
- `fixtures/`: PDFs and other files the PDF and search suites upload. Generated by `gen-fixtures.mjs`
  from `tests/pdf-fixtures.ts` (the same generator the unit tests use). To regenerate:
  `npm run fixtures` (byte-identical output).

## Database-backed suites (M6)
e23 runs with or without a database; e24 (sync), e25 (PDF sync), e26 (AI conversations), e27 (integration) and e28 (email, also needs `SCHOLARA_MAIL_MODE=file SCHOLARA_MAIL_DIR=<dir>` on the server and `MAIL_DIR=<dir>` for the test) need one and skip
otherwise. They are not in `run-matrix.sh`. Start the private database, migrate it, and start a server that uses it:
```
npm run db:start && npm run db:migrate
# SCHOLARA_DATABASE_URL_APP / _AUTH are the same URL as `scripts/dev-postgres.sh url` with the user scholara_app / scholara_auth
env -u GROQ_API_KEY SCHOLARA_DATABASE_URL_APP=... SCHOLARA_DATABASE_URL_AUTH=... AI_PROVIDER=mock \
  AI_LIMIT_RPM=1000 AI_LIMIT_TPM=1000000 AI_LIMIT_RPD=100000 AI_LIMIT_TPD=10000000 npx next start -H 127.0.0.1 -p 3000
psql "$(scripts/dev-postgres.sh url)" -c "delete from rate_limits"   # before each run: sign-ups are limited to 10 per hour per address
```
