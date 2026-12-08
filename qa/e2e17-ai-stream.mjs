// M4-A (S9): streaming verification of POST /api/ai/chat in real browsers, against a production server started with
// AI_PROVIDER=mock (no Groq key, no network). Checks: the first event arrives immediately (WebKit's 1 KB buffering is
// defeated by the padded start event), text arrives progressively, Stop aborts and frees the server, a cut-off stream is
// reported as incomplete, errors before streaming come back with real HTTP statuses, and citations are validated.
//
//   AI_PROVIDER=mock AI_LIMIT_RPM=1000 AI_LIMIT_TPM=1000000 AI_LIMIT_RPD=100000 AI_LIMIT_TPD=10000000 \
//     npx next start -H 127.0.0.1 -p 3000
// The raised AI_LIMIT_* values are needed because this suite sends ~15 requests a minute, and aborted or cut-off
// streams keep their full token reservation (A10); the free-tier defaults (8K tokens/minute) would answer 429.
//   BROWSER=webkit node --experimental-strip-types e2e17-ai-stream.mjs
import { BASE, launch, recorder } from "./m3i-lib.mjs";

const { check, summary } = recorder("ai-stream");

const BODY = {
  question: "What do the sources say about attention?",
  scope: "document",
  history: [],
  passages: [
    { kind: "pdf", label: "Vaswani (2017), PDF page 4", text: "Attention scales quadratically with sequence length.", ref: { sourceId: "S1", fileId: "pdf-a", page: 4 } },
    { kind: "evidence", label: "Bengio (2003), p. 12", text: "Neural language models generalise to unseen word sequences.", ref: { sourceId: "S2", evidenceId: "ev-1" } },
  ],
  omitted: 0,
};

/** Runs one request inside the page and records when each chunk and each event arrived. */
const stream = (page, scenario, opts = {}) =>
  page.evaluate(
    async ({ body, scenario, abortAfterText, contentType }) => {
      const t0 = performance.now();
      const ac = new AbortController();
      const res = await fetch("/api/ai/chat", {
        method: "POST",
        headers: { "content-type": contentType ?? "application/json", "x-scholara-mock-scenario": scenario },
        body: JSON.stringify(body),
        signal: ac.signal,
      });
      const out = { status: res.status, headers: Object.fromEntries(res.headers), chunks: [], events: [], aborted: false, json: null };
      if (!res.headers.get("content-type")?.includes("ndjson")) {
        out.json = await res.json().catch(() => null);
        return out;
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          const t = performance.now() - t0;
          out.chunks.push(t);
          buf += dec.decode(value, { stream: true });
          let nl;
          while ((nl = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (line) out.events.push({ t, e: JSON.parse(line) });
          }
          if (abortAfterText && out.events.some((x) => x.e.type === "text")) {
            ac.abort();
            out.aborted = true;
            break;
          }
        }
      } catch (err) {
        out.aborted = out.aborted || err.name === "AbortError";
      }
      out.total = performance.now() - t0;
      return out;
    },
    { body: BODY, scenario, abortAfterText: !!opts.abortAfterText, contentType: opts.contentType },
  );

const browser = await launch();
const context = await browser.newContext();
const page = await context.newPage();
try {
  await page.goto(`${BASE}/__qa_seed__`);

  /* ---------- progressive streaming ---------- */
  const slow = await stream(page, "slow");
  const first = slow.events[0];
  const last = slow.events.at(-1);
  check("200 with NDJSON and anti-buffering headers", slow.status === 200 && slow.headers["content-type"]?.includes("application/x-ndjson") && slow.headers["x-accel-buffering"] === "no" && slow.headers["cache-control"]?.includes("no-transform"), JSON.stringify(slow.headers));
  check("first event is 'start'", first?.e.type === "start", JSON.stringify(first?.e).slice(0, 120));
  check("the start event arrives immediately (< 25% of the total time)", first && first.t < 0.25 * slow.total, `first=${first?.t?.toFixed(0)}ms total=${slow.total?.toFixed(0)}ms`);
  const textTimes = slow.events.filter((x) => x.e.type === "text").map((x) => x.t);
  const distinct = new Set(textTimes.map((t) => Math.round(t / 20))).size;
  check("text arrives progressively over many reads", distinct >= 8 && textTimes.at(-1) - textTimes[0] > 500, `distinctSlots=${distinct} span=${(textTimes.at(-1) - textTimes[0]).toFixed(0)}ms`);
  check("the stream ends with 'done' (finish: stop, reported usage)", last?.e.type === "done" && last.e.finish === "stop" && last.e.usage.estimated === false, JSON.stringify(last?.e));
  const text = slow.events.filter((x) => x.e.type === "text").map((x) => x.e.text).join("");
  check("answer text has the [P#] markers removed", text.length > 20 && !/\[P\d+\]/.test(text), text);
  const cites = slow.events.filter((x) => x.e.type === "citation").map((x) => x.e);
  check("citations map to the right Scholara records and pages", cites.length === 3 && cites[0].ref.fileId === "pdf-a" && cites[0].ref.page === 4 && cites[1].ref.evidenceId === "ev-1", JSON.stringify(cites));

  /* ---------- Stop ---------- */
  const stopped = await stream(page, "slow", { abortAfterText: true });
  check("Stop aborts the stream in the browser", stopped.aborted && !stopped.events.some((x) => x.e.type === "done"), `aborted=${stopped.aborted}`);
  // The server sees the abort and frees its one-at-a-time slot: an immediate new request is accepted, not "busy".
  let next;
  for (let i = 0; i < 20; i++) {
    next = await stream(page, "default");
    if (next.status === 200) break;
    await page.waitForTimeout(50);
  }
  check("the server frees the request slot after Stop (next request is not 'busy')", next.status === 200, `status=${next.status} ${JSON.stringify(next.json)}`);

  /* ---------- incomplete and failing streams ---------- */
  const cut = await stream(page, "cutoff");
  const cutErr = cut.events.find((x) => x.e.type === "error")?.e;
  const cutDone = cut.events.at(-1)?.e;
  check("a cut-off stream reports 'incomplete' and ends with done/error, keeping the partial text", cutErr?.code === "incomplete" && cutDone?.type === "done" && cutDone.finish === "error" && cut.events.some((x) => x.e.type === "text"), JSON.stringify(cutDone));
  const mid = await stream(page, "stream_error");
  check("a mid-stream failure reports an error event after the partial text", mid.events.some((x) => x.e.type === "text") && mid.events.some((x) => x.e.type === "error"), JSON.stringify(mid.events.map((x) => x.e.type)));

  /* ---------- errors before streaming: real HTTP statuses ---------- */
  const cap = await stream(page, "capacity");
  check("capacity (Groq 498) → HTTP 503 JSON, code 'capacity'", cap.status === 503 && cap.json?.error?.code === "capacity", JSON.stringify(cap.json));
  const nonJson = await stream(page, "default", { contentType: "text/plain" });
  check("non-JSON request → HTTP 415", nonJson.status === 415, String(nonJson.status));

  /* ---------- citation validation in the browser ---------- */
  const bad = await stream(page, "bad_markers");
  const flags = bad.events.filter((x) => x.e.type === "flag").map((x) => x.e.reason);
  check("unknown markers and invented references are flagged, never cited", flags.includes("unknown_marker") && flags.includes("free_text_reference") && !bad.events.some((x) => x.e.type === "citation"), JSON.stringify(flags));

  /* ---------- Groq 429 (last: it blocks the server's limiter for 30 s) ---------- */
  const rl = await stream(page, "rate_limited");
  check("Groq 429 → HTTP 429 with Retry-After and a retryAfter for the countdown", rl.status === 429 && rl.headers["retry-after"] === "30" && rl.json?.error?.code === "rate_limited" && rl.json.error.retryAfter === 30, JSON.stringify(rl.json));
  const after = await stream(page, "default");
  check("later requests wait locally instead of calling Groq again (429 local_limit)", after.status === 429 && after.json?.error?.code === "local_limit" && after.json.error.retryAfter > 0, JSON.stringify(after.json));
} catch (e) {
  check("suite ran without an exception", false, String(e?.stack ?? e));
} finally {
  await browser.close();
}
process.exit(summary() > 0 ? 1 : 0);
