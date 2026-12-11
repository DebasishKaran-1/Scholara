This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## AI assistant (M4-A server, M4-B research chat, M4-C grounded answers)

Scholara's AI answers questions about your own sources, PDFs, evidence and draft, citing them as `[P#]` markers that the
server checks against the passages it was sent. It uses **Groq's Free tier only**; there is no paid provider and no paid
fallback. AI is **off** until `GROQ_API_KEY` is set.

### Using the AI Chat tab (M4-B)

The **AI Chat** tab in the right panel answers questions from the research in the **active project**:

- **Scope:** *This document* (the open document plus the project's research), *Selected text* (your full
  selection, pinned first) or *This project* (every document of the project).
- **Strict project boundary:** only this project's documents are read, and only library records that belong to them:
  sources attached to or cited in a project document, evidence linked to a project document or taken from one of
  those sources, and PDFs of those sources. Other projects, and library records no project document uses, are never
  searched or sent (the answer reports how many were left out).
- **Every question rebuilds its context** from the current text and library: keyword ranking (no embeddings), the
  open document's outline and opening paragraphs, and the previous question for follow-ups, packed to the free-tier
  budget. HTML is never sent, only plain text.
- **Citations** appear as chips with Scholara's own labels and page numbers; they are re-checked against the library
  every time they are shown (deleted, missing, PDF removed) and never redirected. Clicking one opens the PDF page, the
  evidence record, the source or the paragraph. **Research used** under each answer lists every passage sent, the
  conversation history sent (separately) and what was left out and why. The AI's words are interpretation.
- **One conversation per document**, kept in memory until the page is reloaded (saving conversations is M4-C).
- When nothing in the project can be sent and there is no earlier conversation, **Scholara answers itself** and
  says so ("not an AI answer"); the AI is not called and no quota is used.
- `GET /api/ai/status` is read-only and returns only `available`, `provider`, `model` and `maxInputTokens`; the panel
  uses it to show "AI is off" before you type. It never returns the key or any other setting.
- Limitation: if `SCHOLARA_AI_TOKEN` is set, the panel cannot send it, so AI requests from the panel are refused
  (the panel says so).

### Grounded answers and citation checks (M4-C)

Every AI answer is split into **statements**, and each statement gets exactly one of four labels:

- **cited**: one sentence with a `[P#]` marker (solid underline).
- **follows N sentences**: one marker after several sentences (dashed underline). Scholara cannot tell which of them the
  marker is meant for, so it says so instead of guessing.
- **AI interpretation**: the model tagged its own reasoning `[AI]`. This is the AI's label, never evidence.
- **uncited**: plain text. A separate flag, *No citation. May state a fact.*, is added when such a sentence has a number,
  a quotation or a reporting phrase ("the study found"). It is a prompt to look, not a verdict.

Scholara also compares text, and only text:

- A quotation of four or more words is looked for **word for word** (case, spacing, quote and dash styles ignored) in the
  cited passage: *Quotation found word-for-word.*, *… in a different sent passage than the one cited.*, or
  *Quotation not found in sent text.*
- A number is looked for in the cited passage: *Number found in cited passage.* or *Number not found in cited passage.*

**Matching text or numbers does not show that a statement is correct or that a passage supports it.** Scholara checks that
words and figures appear in what was sent; it does not judge meaning. References the model wrote itself are marked
*not checked*.

Click **passage** after a statement to see the cited passage as it was sent, its class (source quotation, captured
finding, your paraphrase, your note, PDF text, source details, your draft, your selection), and whether the live record has
changed since. **Research used** lists every passage with its class and marks those that were sent but not cited.
Opening an evidence record or source from an answer shows **Back to AI Chat**.

Limits: sentence splitting is rule-based (English; a few abbreviations are listed) and a wrong split never changes
whether a citation is valid; fingerprints (a 53-bit non-cryptographic hash) detect accidental edits only; older answers
recorded before M4-C show the M4-B view with a note. Details and decisions: `docs/M4-C-plan.md`.

### Setup

1. Create a Groq organisation on the **free plan** (no payment method) and create an API key.
2. `cp .env.example .env.local` and set `GROQ_API_KEY=` there. Never commit `.env.local`, and never prefix the key with
   `NEXT_PUBLIC_`: it stays on the server and is never sent to the browser.
3. Restart Scholara (`npm run dev` or `npm run build && npm start`). Configuration is read once at start.

### Free-tier limits

- Scholara starts from Groq's published free-tier limits (30 requests/minute, 1,000/day, 8,000 tokens/minute,
  200,000 tokens/day for `openai/gpt-oss-120b`). Limits Groq reports in its `x-ratelimit-*` response headers can
  tighten these, never raise them. `AI_LIMIT_*` (see `.env.example`) can lower them; with Groq and the free-plan
  guard on, values above the free tier are ignored. Headers sent by a browser never affect the limits.
- Each request is capped at about 5,000 input and 1,500 output tokens, one request at a time. A request whose answer
  stops early still counts its full reservation.
- When Groq answers 429, Scholara waits for the time Groq gives (`retry-after`). It retries automatically only once,
  and only when the wait is 10 seconds or less. You are warned at 80% of the daily limits.
- **Free-plan guard (on by default):** if Groq's headers report limits above the free plan, which suggests a paid
  plan that could be billed, Scholara stops sending AI requests. `AI_ALLOW_NON_FREE_PLAN=1` turns the guard off.
- Scholara never upgrades a plan or switches provider or model by itself.

### Data handling

The question, recent conversation turns and the selected passages from the active project (text from your document
or selection, evidence excerpts and your notes, source details and extracted PDF page text) are sent to Groq to produce
the answer. The AI Chat tab explains this in a first-use notice and lists what was sent with every answer. Groq's own terms and privacy policy govern that data; Scholara makes **no
zero-retention claim**. Server logs record only counts, timings, status codes and token usage, never questions,
passages, titles or keys.

### Security

- `npm run dev` and `npm start` bind to `127.0.0.1`, so only this computer can reach the app.
- `/api/ai/chat` accepts only same-origin JSON requests. The optional `SCHOLARA_AI_TOKEN` adds a shared token. Neither
  is authentication.
- **Do not expose Scholara on a network or the internet** while AI is on: anyone who can reach it could use your Groq
  quota. A public deployment needs server-side authentication and reliable rate limiting first.

### Tests

All automated tests use the deterministic `MockProvider`: `npm test` needs no key and no network.
`qa/e2e17-ai-stream.mjs` (streaming), `qa/e2e18-ai-chat-context.mjs` (the AI Chat tab: context, project boundary,
citations, report, history, local reply, Stop, rate limits) and `qa/e2e19-ai-grounding.mjs` (statement classes, result chips,
passage card, way back to the chat) and `qa/e2e20-ai-synthesis.mjs` (research synthesis: source picker, preflight, sections, coverage, plain-text export) run in Chrome and WebKit against a server started with
`AI_PROVIDER=mock` (see `qa/README.md`).

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
