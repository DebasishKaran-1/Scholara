# Phase 5 integration review (M6)

The chain under test: **account → project → document → source → PDF → evidence → retrieval → AI answer → citation → synthesis →
bibliography**, plus offline behaviour, synchronisation, migration safety, authorisation and data integrity.

## How it was tested
- `qa/e2e27-integration.mjs`: two browsers on one account against a real PostgreSQL, the production build, and the mock AI provider
  (Chrome and WebKit, 27 checks each).
- Database suites (`npm run test:db`, 71 tests): isolation of every table, accounts, routes, sync between two simulated devices, PDF
  object storage, conversations.
- Unit suites for the pure parts: sync core, PDF sync rules, persistent conversation queue, cloud merge.
- The 23 earlier browser suites (local-only behaviour) re-run in both browsers after the M6 UI changes.

## What the integration run proves
| Step | Checked |
|---|---|
| Account + migration | A library that only existed in the browser is copied to a new account with a count check; the local copy is untouched. |
| Sync | A second device receives projects, documents, sources, attachments, evidence and links with ids unchanged. |
| PDFs | Files arrive verified by SHA-256, the receiving device reads the text itself, evidence still points at the same file id and page. |
| Retrieval | Questions on the second device are answered from the synced library; text of another project (a planted marker) is never sent, in the chat request or the synthesis preview. |
| Citation / synthesis / bibliography | A synthesis inserts real citation nodes for exactly the two chosen sources; the References list shows those two and no others, on both devices. |
| Conversations | The question and answer saved on one device are restored on the other after a refresh. |
| Offline + conflict | A device edits offline, shows "Offline", keeps the edit, and on reconnecting keeps both texts as a conflicted copy; both devices converge; citations survive. |
| Authorisation | A different account sees no documents, sources, files or conversations and gets 404 for another account's file. |
| Export | The account export contains documents, sources, evidence, PDF records and conversations. |

## Findings during the review
1. **The sync indicator said "Synced" for up to three seconds after an edit** (the wait before an upload starts). It now shows
   "Syncing…" as soon as a change is waiting.
2. Test-only: three checks raced against asynchronous steps (answer shown before the request was sent; indicator already "Synced"
   before the delayed upload). The checks now wait for the observable event.
3. Verified, not a defect: sign-ups are limited to 10 per hour per address by design; repeated e2e runs need the limiter cleared.

## Known limits (unchanged by the review)
- **Rate limiting by address trusts `X-Forwarded-For`.** Behind a trusted proxy that is right; exposed directly, a client can spoof
  it. Sign-in is also limited per email, so password guessing is still bounded. Decide before any public deployment.
- Email verification and password reset are not built (no mail provider selected). Hosting, Supabase and a mail sender remain open.
- Sync pulls everything since the cursor in one response, and files travel whole (50 MB cap, no resume).
- Non-document records edited on two devices resolve by `updatedAt` (clock skew can pick the older edit).
- Deletions of sources are soft; other deletions are tombstones that other devices apply only to records they have not edited.
- Conversations edited on two devices at once interleave by arrival order rather than merging.
- The browser matrix does not include the database suites (e24–e27); run them with a database-backed server.
