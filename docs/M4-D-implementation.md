# M4-D implementation record: research synthesis

Plan: `docs/M4-D-plan.md` (Revision 3, decisions D1 to D16). Status: complete after S6.

## Slices and commits
| Slice | Commit | Content |
|---|---|---|
| S0 | 7bd704f | shared turn runner extracted from the chat hook |
| S1 | f68472f | source selection: 2 to 8 sources, project boundary, ordering, caps, packing |
| S2 | 4301bae | synthesis prompt (version 1, separate from chat), server path, five fixed sections, `section` event |
| S3 | 83692cf | stored sections and synthesis request, strict validators, reducer support (schema stays version 1) |
| S4 | 866353a | six neutral structure notes, source coverage, wording guard |
| S5 | 1906c7f | Ask / Synthesize mode, picker, preflight, changed-preview check, sectioned view, Copy and Download |
| S6 | see git log | e2e20, matrix, READMEs, this record |

## Behaviour
- Synthesize is a mode inside the AI Chat tab. Nothing leaves the browser before **Send to Groq**.
- Preflight is local and free: sources with passage counts, token estimate, exactly the passages that would be sent.
- On Send the selection is rebuilt and compared with the preview. If it differs, no request is made and the preview is refreshed.
- One model call over 2 to 8 sources; no history; the question is a fixed template plus an optional focus (at most 300 characters).
- Sections are the five fixed headings; an unrecognised heading is kept and shown as "Other".
- Structure notes describe the shape of the answer only. Scholara never claims a statement is right, supported or in conflict.
- Copy and Download are plain text, user-initiated, and write nothing into the document.

## Verification (all against the mock provider; no live Groq call)
- `tsc` clean, ESLint 0 errors, Vitest 962/962 in 45 files.
- Prompt budget: real assembled prompts for five worst-case fixtures stay inside the 800-token reserve (`tests/ai-synthesis-s2.test.ts`).
- Source isolation: other-project sources and fields never reach the request (unit and e2e20).
- Full Chrome and WebKit matrix, 20 suites each: all pass, including e2e17/18/19 with counts unchanged (16, 44, 33) and e2e20 (40/40).
- No dependency changes, no secrets, no paid services.

## Limitations
- D12 (one live Groq run) is deferred and needs explicit approval.
- Server-side source-count validation is advisory (the server holds no library).
- The mock groups sources by label text, so two sources with the same author and year merge in the mock only.
- The not-sent reason in coverage is "unknown" when both kinds of omission occurred.
- Keyboard and screen-reader behaviour was checked only through e2e focus checks, not manually.
- Deferred by plan: D5b, D13.
