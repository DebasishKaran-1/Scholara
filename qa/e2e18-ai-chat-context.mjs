// M4-B: context-aware research chat in the AI Chat tab, against a production server started with AI_PROVIDER=mock
// (no Groq key, no network; same server environment as e2e17). Mock scenarios are selected per request by adding the
// x-scholara-mock-scenario header through Playwright request routing: the app has no test hooks.
//
// Checks: first-use notice (own storage key), status route, plain-text context with no HTML, strict project boundary,
// PDF passages with pages, citation chips and the "Research used" report, click-through to the PDF page / evidence /
// document, conversation history as labels (never [P#]), one conversation per document, project scope, the local
// "nothing matched" reply with no request sent, Stop, a cut-off answer, the rate-limit countdown with the question
// restored, a deleted source shown as deleted (never redirected), colour contrast and narrow layouts.
//   BROWSER=webkit node --experimental-strip-types e2e18-ai-chat-context.mjs
import { createRequire } from "node:module";
import { launch, openTab, recorder, seededPage, src, T0 } from "./m3i-lib.mjs";

const { check, summary } = recorder("ai-chat");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const require = createRequire(import.meta.url);
const axeSource = require("fs").readFileSync(require.resolve("axe-core/axe.min.js"), "utf8");

const DOC1 = `<h2>Introduction</h2><p>This chapter reviews attention mechanisms <span data-citation="S1" role="button">[S1]</span> and their quadratic cost.</p><h2>Methods</h2><p>We compare recurrent and attention models on long sequences.</p>`;
const state = {
  version: 5,
  projects: [
    { id: "p1", name: "Thesis", documents: [
      { id: "d1", projectId: "p1", title: "Chapter one", content: DOC1, createdAt: T0, updatedAt: T0 },
      { id: "d2", projectId: "p1", title: "Chapter two", content: "<p>Tokenisation budgets for multilingual corpora.</p>", createdAt: T0, updatedAt: T0 },
      { id: "d3", projectId: "p1", title: "Blank chapter", content: "<p></p>", createdAt: T0, updatedAt: T0 },
    ] },
    { id: "p2", name: "Other project", documents: [{ id: "o1", projectId: "p2", title: "Secret draft", content: "<p>ZEBRASECRET attention draft in another project.</p>", createdAt: T0, updatedAt: T0 }] },
  ],
  sources: [
    src("S1", { title: "Attention is all you need", authors: [{ family: "Vaswani" }], year: 2017, abstract: "Attention replaces recurrence." }),
    src("S2", { title: "Recurrent models", authors: [{ family: "Bengio" }], year: 2003 }),
    src("S9", { title: "ZEBRASECRET other project source", authors: [{ family: "Zed" }], year: 2001 }),
  ],
  attachments: [
    { documentId: "d1", sourceId: "S1", addedAt: T0 },
    { documentId: "d1", sourceId: "S2", addedAt: T0 },
    { documentId: "o1", sourceId: "S9", addedAt: T0 },
  ],
  evidence: [
    { id: "ev-1", sourceId: "S1", type: "finding", excerpt: "Self-attention cost grows quadratically with sequence length.", notes: "Key for my argument.", tags: [], origin: "pdf", pdf: { fileId: "pdf-1", page: 2 }, createdAt: T0, updatedAt: T0 },
  ],
  evidenceLinks: [{ documentId: "d1", evidenceId: "ev-1", addedAt: T0 }],
  activeDocId: "d1",
  activeProjectId: "p1",
};
const pdfs = [
  { id: "pdf-1", sourceId: "S1", filename: "vaswani.pdf", pages: [["Page one introduces the Transformer."], ["The quadratic attention cost limits very long sequence lengths in practice."]] },
  { id: "pdf-2", sourceId: "S2", filename: "bengio-scan.pdf", pages: [["scanned"]], status: "no-text" },
  { id: "pdf-9", sourceId: "S9", filename: "secret.pdf", pages: [["ZEBRASECRET quadratic attention pdf text."]] },
];

/** Waits until the AI route answers again (e2e17 ends with a 30 s local rate-limit block on the shared server). */
async function waitForAi(page) {
  for (let i = 0; i < 60; i++) {
    const s = await page.evaluate(async () => (await fetch("/api/ai/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ question: "ping", scope: "document", history: [], passages: [] }) })).status);
    if (s === 200) return true;
    await wait(1000);
  }
  return false;
}

/** Posted chat bodies, for checking exactly what was sent. */
function capture(page) {
  const bodies = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/api/ai/chat") && r.method() === "POST") {
      try { bodies.push(JSON.parse(r.postData() ?? "")); } catch { /* not JSON */ }
    }
  });
  return bodies;
}

let scenario = "default";
const routeScenarios = (page) =>
  page.route("**/api/ai/chat", (route) => route.continue({ headers: { ...route.request().headers(), "x-scholara-mock-scenario": scenario } }));

const browser = await launch();
try {
  const { page, errors } = await seededPage(browser, { state, pdfs });
  const bodies = capture(page);
  await routeScenarios(page);
  check("AI route ready", await waitForAi(page));
  bodies.length = 0;
  const rp = page.locator("aside").last();
  await openTab(page, "chat");
  const panel = page.locator("#panel-chat");
  const input = panel.getByLabel("Message");
  const ask = async (q, ms = 1500) => { await input.fill(q); await input.press("Enter"); await wait(ms); };
  const answers = () => panel.locator("[data-answer]");

  // ---------- status and first-use notice ----------
  const status = await page.evaluate(async () => { const r = await fetch("/api/ai/status"); return { code: r.status, body: await r.text(), cache: r.headers.get("cache-control") }; });
  check("status route: 200, no-store, only the allow-listed fields", status.code === 200 && status.cache === "no-store" && Object.keys(JSON.parse(status.body)).sort().join() === "available,maxInputTokens,model,provider", status.body);
  const notice = panel.getByRole("region", { name: "About AI answers" });
  check("first-use notice is shown (mock variant: nothing is sent to Groq)", (await notice.count()) === 1 && /Nothing is sent to Groq/.test(await notice.textContent()));
  const v1Before = await page.evaluate(() => localStorage.getItem("scholara:v1"));
  await notice.getByRole("button", { name: "Got it" }).click();
  check("notice dismissed and remembered under its own key; scholara:v1 untouched",
    (await notice.count()) === 0 && (await page.evaluate(() => localStorage.getItem("scholara:ai-notice-seen"))) === "1" && (await page.evaluate(() => localStorage.getItem("scholara:v1"))) === v1Before);
  check("three scopes, This document selected", (await panel.getByRole("radio").allTextContents()).join("|") === "This document|Selected text|This project" && (await panel.getByRole("radio", { name: "This document" }).getAttribute("aria-checked")) === "true");

  // ---------- a document question ----------
  await ask("What limits attention on long sequences?");
  const b1 = bodies.at(-1);
  const sent1 = JSON.stringify(b1 ?? {});
  check("one request was sent", bodies.length === 1);
  check("context is plain text: no HTML or citation markup", !!b1 && !/<\/?(p|span|h2)\b|data-citation/.test(sent1), sent1.slice(0, 300));
  check("strict project boundary: nothing from another project (doc, source or PDF)", !/ZEBRASECRET|S9|pdf-9|o1/.test(sent1));
  check("PDF page text was retrieved with its page", b1?.passages.some((p) => p.kind === "pdf" && p.ref.fileId === "pdf-1" && p.ref.page === 2));
  check("linked evidence was retrieved with its PDF page", b1?.passages.some((p) => p.kind === "evidence" && p.ref.evidenceId === "ev-1" && p.ref.page === 2));
  check("anchors from the open document are sent and labelled as the user's draft", b1?.passages.some((p) => p.kind === "draft" && /Your draft “Chapter one”, outline/.test(p.label)));
  check("no history on the first question", b1?.history.length === 0);
  check("an AI answer with citation chips", (await answers().last().getAttribute("data-answer")) === "ai" && (await answers().last().locator("[data-citation-chip]").count()) >= 1);
  check("answer labelled as interpretation", await answers().last().getByText("Interpretation by AI").isVisible());
  check("'Sources cited' list present", (await answers().last().getByText("Sources cited").count()) === 1);
  await answers().last().getByRole("button", { name: /^Research used/ }).click();
  const report = answers().last().locator('[data-testid="context-report"]');
  const rText = await report.textContent();
  check("report groups what was sent (document, evidence, PDF pages)", ["Your document", "Evidence", "PDF pages"].every((g) => rText.includes(g)), rText.slice(0, 300));
  check("report separates conversation history (none sent)", /Conversation history:\s*none sent/.test(rText));
  check("report lists what was not included (PDF without text, records outside the project)", /PDF without extracted text/.test(rText) && /outside this project not searched/.test(rText), rText);

  // ---------- click-through ----------
  await report.getByRole("region", { name: "PDF pages" }).getByRole("button").first().click();
  await wait(800);
  const dialog = page.getByRole("dialog");
  check("a PDF passage opens the reader at its page", (await dialog.count()) === 1 && (await dialog.getByLabel("Page number").inputValue()) === "2");
  await page.keyboard.press("Escape"); await wait(300);
  await openTab(page, "chat");
  await report.getByRole("region", { name: "Evidence" }).getByRole("button").first().click();
  await wait(500);
  check("an evidence passage opens the Evidence tab", (await page.locator("#tab-evidence").getAttribute("aria-selected")) === "true");
  await openTab(page, "chat");

  // ---------- follow-up: history as labels ----------
  await ask("And what about its cost?");
  const b2 = bodies.at(-1);
  check("follow-up sends the earlier turn as history", b2?.history.length === 2 && b2.history[0].text === "What limits attention on long sequences?");
  check("history never contains [P#] markers; citations written out as labels", b2 && !/\[P\d+\]/.test(JSON.stringify(b2.history)) && /\(Your draft|\(Vaswani|\(Bengio/.test(b2.history[1].text), JSON.stringify(b2?.history));
  await answers().last().getByRole("button", { name: /^Research used/ }).click();
  check("report shows the history turns separately", /2 earlier turns sent/.test(await answers().last().locator('[data-testid="context-report"]').textContent()));

  // ---------- project scope ----------
  await panel.getByRole("radio", { name: "This project" }).click();
  await ask("multilingual tokenisation budgets");
  const b3 = bodies.at(-1);
  check("project scope searches other documents of the same project", b3?.scope === "project" && b3.passages.some((p) => p.ref.documentId === "d2"));
  check("project scope still excludes other projects", !/ZEBRASECRET|o1/.test(JSON.stringify(b3)));
  await panel.getByRole("radio", { name: "This document" }).click();

  // ---------- one conversation per document ----------
  const turnsD1 = await answers().count();
  await page.getByRole("button", { name: "Chapter two" }).first().click(); await wait(500);
  check("another document starts with its own empty conversation", (await answers().count()) === 0);
  await page.getByRole("button", { name: "Chapter one" }).first().click(); await wait(500);
  check("switching back restores the first document's conversation", (await answers().count()) === turnsD1);

  // ---------- nothing to send: Scholara's local reply, no request ----------
  await page.getByRole("button", { name: "Blank chapter" }).first().click(); await wait(500);
  const before = bodies.length;
  await ask("zzqx unmatched words");
  check("nothing matched in an empty document: no request was sent to the AI", bodies.length === before);
  const local = answers().last();
  const localText = await local.textContent();
  check("local reply is labelled as Scholara's, not an AI answer", (await local.getAttribute("data-answer")) === "local" && /not an AI answer/.test(localText) && /did not send this question to the AI/.test(localText));
  check("local reply states reasons only, with no findings or references", /This document is empty/.test(localText) && !/\(Vaswani|Interpretation by AI|Sources cited/.test(localText), localText);
  await page.getByRole("button", { name: "Chapter one" }).first().click(); await wait(500);

  // ---------- selection scope ----------
  await page.locator('[aria-label="Document editor"] p').nth(1).click({ clickCount: 3 }); await wait(200);
  await openTab(page, "chat");
  await panel.getByRole("radio", { name: "Selected text" }).click();
  await ask("Explain this");
  const b4 = bodies.at(-1);
  check("selection scope sends the full selection first", b4?.scope === "selection" && b4.passages[0].kind === "selection" && /recurrent and attention models/.test(b4.passages[0].text));
  await panel.getByRole("radio", { name: "This document" }).click();

  // ---------- Stop and cut-off ----------
  scenario = "slow";
  await input.fill("attention quadratic cost"); await input.press("Enter");
  await panel.getByRole("button", { name: "Stop" }).waitFor({ timeout: 5000 });
  await wait(400);
  await panel.getByRole("button", { name: "Stop" }).click(); await wait(600);
  check("Stop keeps the partial text and marks the answer stopped", /Stopped\. The text so far is kept\./.test(await answers().last().textContent()));
  check("Send is available again after Stop", (await panel.getByRole("button", { name: "Send" }).count()) === 1);
  scenario = "cutoff";
  await ask("attention quadratic cost");
  check("a cut-off answer keeps its text and says it is incomplete", /ended before it was finished/.test(await answers().last().textContent()));
  scenario = "default";

  // ---------- deleted source: shown as deleted, never redirected ----------
  await ask("Vaswani attention quadratic");
  await openTab(page, "sources");
  const row = rp.locator("#source-S2");
  await row.hover();
  await rp.getByRole("button", { name: "Delete Recurrent models" }).click({ force: true });
  await page.getByRole("button", { name: "Delete source" }).click(); await wait(400);
  await openTab(page, "chat");
  await answers().last().getByRole("button", { name: /^Research used/ }).click();
  const rep = await answers().last().locator('[data-testid="context-report"]').textContent();
  const hadS2 = bodies.at(-1)?.passages.some((p) => p.ref.sourceId === "S2");
  check("a source deleted after the answer is shown as 'source deleted' in the report", !hadS2 || /source deleted/.test(rep), rep);

  // ---------- rate limit: countdown and question restored ----------
  scenario = "rate_limited";
  await ask("question that will be rate limited", 1200);
  check("rate limit: the error is shown", /free-tier limit was reached/.test(await answers().last().textContent()));
  check("rate limit: countdown shown and Send disabled", /You can ask again in \d+ s/.test(await panel.textContent()) && (await panel.getByRole("button", { name: "Send" }).isDisabled()));
  check("rate limit: the question is back in the input", (await input.inputValue()) === "question that will be rate limited");
  scenario = "default";

  // ---------- contrast and layout ----------
  // Open every collapsed section of the last AI answer so all new elements are checked.
  const lastAi = panel.locator('[data-answer="ai"]').last();
  for (const name of [/^Sources cited/, /^Research used/]) {
    const b = lastAi.getByRole("button", { name });
    if ((await b.count()) && (await b.getAttribute("aria-expanded")) === "false") await b.click();
  }
  if (process.env.SHOTS) await page.locator("aside").last().screenshot({ path: `${process.env.SHOTS}/chat-${process.env.BROWSER ?? "chrome"}.png` });
  await page.addScriptTag({ content: axeSource });
  const viol = await page.evaluate(async () => (await window.axe.run("#panel-chat", { runOnly: ["color-contrast"] })).violations.flatMap((v) => v.nodes.map((n) => n.target.join(" "))));
  check("no colour-contrast failures in the chat panel", viol.length === 0, viol.join(" | "));
  for (const width of [320, 768]) {
    await page.setViewportSize({ width, height: 800 }); await wait(400);
    await openTab(page, "chat");
    const overflow = await page.evaluate(() => { const el = document.querySelector("#panel-chat"); return el ? el.scrollWidth - el.clientWidth : -1; });
    check(`no horizontal overflow in the chat panel at ${width}px`, overflow === 0, String(overflow));
  }
  // The browser logs every 429 response as a console error; this suite causes those on purpose (rate-limit check).
  const unexpected = errors.filter((e) => !/status of 429 \(Too Many Requests\)/.test(e));
  check("no page errors (other than the deliberate 429 responses)", unexpected.length === 0, unexpected.join(" | "));

  // Leave the shared server usable for the next suite.
  await waitForAi(page);
  await page.context().close();

  // ---------- AI off (status route reports unavailable) ----------
  const off = await seededPage(browser, { state });
  await off.page.route("**/api/ai/status", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ available: false, provider: null, model: null, maxInputTokens: 5000 }) }));
  await off.page.reload(); await off.page.waitForSelector('[aria-label="Document editor"]');
  await openTab(off.page, "chat"); await wait(500);
  const offPanel = off.page.locator("#panel-chat");
  await offPanel.getByLabel("Message").fill("anything");
  check("AI off: setup hint shown and Send disabled before typing a question",
    /AI is off\. Add GROQ_API_KEY/.test(await offPanel.textContent()) && (await offPanel.getByRole("button", { name: "Send" }).isDisabled()));
  check("AI off: no first-use notice (nothing can be sent)", (await offPanel.getByRole("region", { name: "About AI answers" }).count()) === 0);
  await off.context.close();
} finally {
  await browser.close();
}
process.exit(summary() ? 1 : 0);
