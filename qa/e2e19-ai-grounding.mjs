// M4-C: evidence-grounded answers and citation integrity, against the same production server as e2e17/e2e18
// (AI_PROVIDER=mock, no Groq key, no network). Scenarios are selected with the x-scholara-mock-scenario header.
//
// Checks: statement classes (cited / grouped / AI interpretation / uncited), the fact flag, the neutral result chips
// (quotation and number not found), "not checked" for model-written references (the old word is gone), the passage card
// with class and snapshot, the counts line and permanent disclaimer, "Research used" with classes and "sent, not cited",
// the way back to AI Chat from Evidence, and that no claim-level wording appears anywhere in the chat panel.
//   BROWSER=webkit node --experimental-strip-types e2e19-ai-grounding.mjs
import { launch, openTab, recorder, seededPage, src, T0 } from "./m3i-lib.mjs";

const { check, summary } = recorder("ai-grounding");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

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

let scenario = "default";
const routeScenarios = (page) =>
  page.route("**/api/ai/chat", (route) => route.continue({ headers: { ...route.request().headers(), "x-scholara-mock-scenario": scenario } }));

const browser = await launch();
try {
  const { page, errors } = await seededPage(browser, { state, pdfs });
  await routeScenarios(page);
  check("AI route ready", await waitForAi(page));
  await openTab(page, "chat");
  const panel = page.locator("#panel-chat");
  const notice = panel.getByRole("region", { name: "About AI answers" });
  if ((await notice.count()) === 1) await notice.getByRole("button", { name: "Got it" }).click();
  const input = panel.getByLabel("Message");
  const answers = () => panel.locator("[data-answer]");
  const ask = async (sc, q = "What limits attention on long sequences?") => {
    scenario = sc;
    await input.fill(q);
    await input.press("Enter");
    await wait(1800);
    return answers().last();
  };

  // ---------- grounded answer ----------
  let a = await ask("grounded");
  check("grounded: cited statements are underlined (solid)", (await a.locator('[data-statement="cited"]').count()) >= 1);
  check("grounded: a found quotation shows no warning chip", (await a.locator("[data-check-chip]").count()) === 0);
  check("grounded: counts line names the classes", /\d+ cited · \d+ grouped · \d+ AI interpretation · \d+ uncited/.test(await a.locator("[data-grounding-counts]").textContent()));
  check("grounded: the permanent disclaimer is shown", /Matching text or numbers does not show that a statement is correct or that a passage supports it\./.test(await a.locator("[data-grounding-note]").textContent()));
  check("grounded: the fact flag is absent on cited statements", (await a.locator("[data-fact-flag]").count()) === 0);

  // ---------- the passage card ----------
  await a.locator("[data-passage-button]").first().click();
  const card = a.locator("[data-evidence-card]");
  check("card: opens with the class and the sent text", (await card.count()) === 1 && (await card.locator("[data-card-class]").textContent()).length > 3 && /as it was sent/.test(await card.textContent()));
  check("card: never says a passage supports a claim", !/supports|supported|verified/i.test(await card.textContent()));
  await card.getByRole("button", { name: "Close" }).click();
  check("card: closes", (await a.locator("[data-evidence-card]").count()) === 0);

  // ---------- group, interpretation, untagged ----------
  a = await ask("grouped");
  check("grouped: dashed statement with 'follows 3 sentences'", (await a.locator('[data-statement="cited_group"]').count()) === 1 && /follows 3 sentences/.test(await a.locator("[data-group-tag]").textContent()));
  a = await ask("interpretation");
  check("interpretation: tagged 'AI interpretation'; no [AI] text left", (await a.locator("[data-interpretation-tag]").count()) >= 2 && !/\[AI\]/.test(await a.textContent()));
  a = await ask("untagged");
  check("untagged: an uncited sentence is plain; a factual one is flagged", (await a.locator('[data-statement="uncited"]').count()) >= 1 && /No citation\. May state a fact\./.test(await a.locator("[data-fact-flag]").first().textContent()));
  a = await ask("missing_marker");
  check("missing marker: the uncited middle sentence is grouped, never cited on its own", (await a.locator('[data-statement="cited_group"]').count()) === 1 && (await a.locator('[data-statement="uncited"]').count()) === 0);

  // ---------- neutral result chips ----------
  a = await ask("bad_quote");
  check("altered quotation: 'Quotation not found in sent text.'", /Quotation not found in sent text\./.test(await a.locator('[data-check-chip="quote_not_found"]').first().textContent()));
  a = await ask("bad_figure");
  check("number not in the passage: 'Number not found in cited passage.'", /Number not found in cited passage\./.test(await a.locator('[data-check-chip="figure_not_found"]').first().textContent()));
  a = await ask("bad_markers");
  check("fabricated references: 'not checked', and the word 'unverified' appears nowhere", (await a.locator("[data-flag-chip]").count()) >= 1 && /not checked/.test(await a.locator("[data-flag-chip]").first().textContent()) && !/unverified/i.test(await panel.textContent()));

  // ---------- research used and the way back ----------
  a = await ask("grounded");
  await a.getByRole("button", { name: /^Research used/ }).click();
  const report = a.locator('[data-testid="context-report"]');
  check("research used: every passage shows its class and bucket", (await report.locator("[data-passage-class]").count()) >= 2 && /(Source text|Captured records|Your words)/.test(await report.textContent()));
  check("research used: unreferenced passages say 'sent, not cited'; prompt version shown", /sent, not cited/.test(await report.textContent()) && /prompt version 2/.test(await report.textContent()));
  await report.locator("button", { hasText: "Self-attention cost grows quadratically" }).first().click();
  await wait(600);
  check("evidence: opening a record from the chat offers a way back", (await page.locator("[data-back-to-chat]").count()) === 1);
  await page.locator("[data-back-to-chat]").click();
  await wait(400);
  check("back: returns to the chat with the answers still there", (await page.locator("#tab-chat").getAttribute("aria-selected")) === "true" && (await answers().count()) >= 8);

  // ---------- AC10: scroll position and the open card survive opening a PDF, an evidence record and a source ----------
  const scroller = page.locator("#panel-chat [aria-live='polite'].overflow-y-auto").first();
  const last = answers().last();
  await last.locator("[data-passage-button]").first().click();
  check("AC10: a card is open before navigating", (await last.locator("[data-evidence-card]").count()) === 1);
  const room = await scroller.evaluate((el) => el.scrollHeight - el.clientHeight);
  check("AC10: the chat is long enough to scroll", room > 150, String(room));
  const rep = last.locator('[data-testid="context-report"]');
  for (const [name, kind] of [["PDF pages", "pdf"], ["Evidence", "evidence"], ["Sources", "source"]]) {
    // As a user would: the item is in view and focused; then it is clicked (a DOM click, so Playwright does not scroll again).
    const item = rep.getByRole("region", { name }).getByRole("button").first();
    await item.evaluate((el) => { el.scrollIntoView({ block: "center" }); el.focus({ preventScroll: true }); });
    await wait(250);
    const s0 = await scroller.evaluate((el) => el.scrollTop);
    await item.evaluate((el) => el.click());
    await wait(700);
    if (kind === "pdf") {
      check("AC10: the PDF reader opened", (await page.getByRole("dialog").count()) === 1);
      await page.keyboard.press("Escape");
    } else {
      check(`AC10: ${kind}: the other tab opened with a way back`, (await page.locator("[data-back-to-chat]").count()) === 1);
      await page.locator("[data-back-to-chat]").click();
    }
    await wait(500);
    const s1 = await scroller.evaluate((el) => el.scrollTop);
    check(`AC10: ${kind}: scroll position restored (${s0} -> ${s1})`, Math.abs(s1 - s0) <= 3 && s0 > 100);
    check(`AC10: ${kind}: the open card is still open`, (await last.locator("[data-evidence-card]").count()) === 1);
  }

  // ---------- language guard over the whole panel ----------
  const text = await panel.textContent();
  check("no claim-level wording anywhere in the chat panel", !/\bverified\b|unverified|fact-checked|accurate|confirmed/i.test(text), text.match(/.{20}(verified|fact-checked|accurate|confirmed).{20}/i)?.[0] ?? "");
  const unexpected = errors.filter((e) => !/status of 429/.test(e));
  check("no page errors", unexpected.length === 0, unexpected.join(" | "));
  await waitForAi(page);
  await page.context().close();
} finally {
  await browser.close();
}
process.exit(summary() ? 1 : 0);
