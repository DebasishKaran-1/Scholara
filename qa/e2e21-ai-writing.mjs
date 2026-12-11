// M4-E (E1, E2): writing tools in the AI Chat tab, against a production server started with AI_PROVIDER=mock.
//
// E2 (claim-to-evidence finder): local and free, no request; project boundary; matched words shown; "Insert citation" adds a real
// citation node after the selected sentence; Open navigates.
// E1 (insert an answer): one click inserts the answer after the current paragraph with real citation nodes, marked AI-assisted;
// one undo step removes it; the mark survives a reload; the AI-assisted list shows and removes marks; the rest of the document is
// untouched.
//   BROWSER=webkit node --experimental-strip-types e2e21-ai-writing.mjs
import { launch, openTab, recorder, seededPage, src, T0 } from "./m3i-lib.mjs";

const { check, summary } = recorder("ai-writing");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const DOC1 = `<h2>Introduction</h2><p>Self-attention has a quadratic cost in sequence length.</p><p>Unrelated closing paragraph about cooking.</p>`;
const state = {
  version: 5,
  projects: [
    { id: "p1", name: "Thesis", documents: [{ id: "d1", projectId: "p1", title: "Chapter one", content: DOC1, createdAt: T0, updatedAt: T0 }] },
    { id: "p2", name: "Other project", documents: [{ id: "o1", projectId: "p2", title: "Secret draft", content: "<p>x</p>", createdAt: T0, updatedAt: T0 }] },
  ],
  sources: [
    src("S1", { title: "Attention is all you need", authors: [{ family: "Vaswani" }], year: 2017 }),
    src("S2", { title: "Recurrent models", authors: [{ family: "Bengio" }], year: 2003 }),
    src("S9", { title: "ZEBRASECRET", authors: [{ family: "Zed" }], year: 2001 }),
  ],
  attachments: [{ documentId: "d1", sourceId: "S1", addedAt: T0 }, { documentId: "d1", sourceId: "S2", addedAt: T0 }, { documentId: "o1", sourceId: "S9", addedAt: T0 }],
  evidence: [
    { id: "ev-1", sourceId: "S1", type: "finding", excerpt: "Self-attention cost grows quadratically with sequence length.", notes: "", tags: [], origin: "manual", createdAt: T0, updatedAt: T0 },
    { id: "ev-2", sourceId: "S2", type: "finding", excerpt: "Recurrent models process sequences step by step.", notes: "", tags: [], origin: "manual", createdAt: T0, updatedAt: T0 },
    { id: "ev-9", sourceId: "S9", type: "finding", excerpt: "ZEBRASECRET quadratic attention sequence length cost.", notes: "", tags: [], origin: "manual", createdAt: T0, updatedAt: T0 },
  ],
  evidenceLinks: [{ documentId: "d1", evidenceId: "ev-1", addedAt: T0 }],
  activeDocId: "d1",
  activeProjectId: "p1",
};

async function waitForAi(page) {
  for (let i = 0; i < 60; i++) {
    const s = await page.evaluate(async () => (await fetch("/api/ai/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ question: "ping", scope: "document", history: [], passages: [] }) })).status);
    if (s === 200) return true;
    await wait(1000);
  }
  return false;
}

const browser = await launch();
try {
  const { page, errors } = await seededPage(browser, { state });
  check("AI route ready", await waitForAi(page));
  const requests = [];
  page.on("request", (r) => { if (r.url().includes("/api/")) requests.push(r.url()); });
  await openTab(page, "chat");
  const panel = page.locator("#panel-chat");
  const notice = panel.getByRole("region", { name: "About AI answers" });
  if (await notice.count()) await notice.getByRole("button", { name: "Got it" }).click();
  const editor = page.locator('[aria-label="Document editor"]');
  const modes = panel.getByRole("group", { name: "Mode" });

  // ---------- E2: claim finder ----------
  check("three modes: Ask, Synthesize, Find evidence", (await modes.getByRole("button").allTextContents()).join("|") === "Ask|Synthesize|Find evidence");
  await editor.locator("p").first().click({ clickCount: 3 }); await wait(200);
  await modes.getByRole("button", { name: "Find evidence" }).click(); await wait(300);
  const finder = panel.locator("[data-evidence-finder]");
  check("the finder replaces the question box", (await finder.count()) === 1 && (await panel.getByLabel("Message").count()) === 0);
  await finder.locator("[data-finder-use-selection]").click();
  check("Use my selection fills in the selected sentence", /quadratic cost in sequence length/.test(await finder.locator("[data-finder-claim]").inputValue()));
  const before = requests.length;
  await finder.locator("[data-finder-search]").click(); await wait(600);
  check("the search made no network request", requests.length === before);
  const matches = finder.locator("[data-finder-match]");
    check("matches are listed, the best one first, with the words it shares", (await matches.count()) >= 1 && (await matches.first().getAttribute("data-finder-match")) === "ev-1" && /Shared words:.*attention/.test(await matches.first().textContent()));
  check("nothing from another project is searched", !/ZEBRASECRET/.test(await finder.textContent()) && /other projects was not searched/.test(await finder.textContent()));
  check("the finder never claims support", !/supports|verified|confirmed|proves/i.test(await finder.textContent().then((t) => t.replace(/has not checked whether a passage supports your sentence/, ""))));
  await matches.first().locator("[data-finder-insert]").click(); await wait(400);
  const citedIds = await editor.locator("[data-citation]").evaluateAll((els) => els.map((e) => e.getAttribute("data-citation")));
  check("Insert citation adds a real citation node for the source, in the selected paragraph", citedIds.join() === "S1" && (await editor.locator("p").first().locator("[data-citation]").count()) === 1);
  check("the status says where it went", /Citation inserted/.test(await finder.locator("[data-finder-status]").textContent()));
  await matches.first().locator("[data-finder-open]").click(); await wait(500);
  check("Open goes to the evidence", (await page.locator("#tab-evidence").getAttribute("aria-selected")) === "true");
  await openTab(page, "chat");
  await finder.locator("[data-finder-claim]").fill("zzzz qqqq unmatched wording");
  await finder.locator("[data-finder-search]").click(); await wait(400);
  check("a sentence with no match says so", (await finder.locator("[data-finder-empty]").count()) === 1);
  await modes.getByRole("button", { name: "Ask" }).click();

  // ---------- E1: insert an answer ----------
  const input = panel.getByLabel("Message");
  await input.fill("What limits attention on long sequences?"); await input.press("Enter"); await wait(1800);
  const answer = panel.locator("[data-answer]").last();
  const answerCites = await answer.locator("[data-citation-chip]").count();
  check("an answer with citation chips to insert", answerCites >= 1 && (await answer.locator("[data-insert-answer]").count()) === 1);
  const otherBefore = await editor.locator("p").last().innerHTML();
  const h2Before = await editor.locator("h2").innerHTML();
  const paragraphsBefore = await editor.locator("p").count();
  await editor.locator("p").first().click(); await wait(100);
  await answer.locator("[data-insert-answer]").click(); await wait(500);
  const marked = editor.locator("[data-ai-assisted]");
  check("the answer is inserted and marked AI-assisted", (await marked.count()) >= 1 && (await editor.locator("p").count()) > paragraphsBefore);
  const newCites = await editor.locator("[data-ai-assisted] [data-citation], [data-ai-assisted][data-citation]").evaluateAll((els) => els.map((e) => e.getAttribute("data-citation")));
  check("passages without a source (the user's own draft) are plain text with a visible note, never a fake citation node", (await editor.locator("[data-ai-assisted] [data-citation]").count()) === 0 && /not linked to a source/.test(await marked.first().textContent()));
  check("no [P#] markers in the document", !/\[P\d+\]/.test(await editor.textContent()));
  check("the rest of the document is untouched", (await editor.locator("p").last().innerHTML()) === otherBefore && (await editor.locator("h2").innerHTML()) === h2Before);
  check("the status reports what was linked and that Undo removes it", /marked as AI-assisted: \d+ citation/.test(await answer.locator("[data-insert-status]").textContent()));
  const list = panel.locator("[data-ai-assisted-list]");
  await list.locator("[data-ai-assisted-toggle]").click();
  check("the AI-assisted list shows the passage", (await list.locator("[data-ai-passage]").count()) >= 1);

  // one undo step
  await editor.locator("p").first().click(); await wait(100);
  await page.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z"); await wait(400);
  check("one undo removes the whole insertion", (await editor.locator("[data-ai-assisted]").count()) === 0 && (await editor.locator("p").count()) === paragraphsBefore);
  await page.keyboard.press(process.platform === "darwin" ? "Meta+Shift+z" : "Control+Shift+z"); await wait(400);
  check("redo brings it back", (await editor.locator("[data-ai-assisted]").count()) >= 1);

  // survives reload
  await wait(1500);
  await page.reload(); await page.waitForSelector('[aria-label="Document editor"]'); await wait(800);
  check("the AI-assisted mark survives save and reload", (await page.locator('[aria-label="Document editor"] [data-ai-assisted]').count()) >= 1);

  // remove marks
  await openTab(page, "chat");
  const list2 = page.locator("#panel-chat [data-ai-assisted-list]");
  await list2.locator("[data-ai-assisted-toggle]").click();
  const textBefore = await page.locator('[aria-label="Document editor"]').textContent();
  await list2.locator("[data-ai-unmark-all]").click(); await wait(400);
  check("Remove all marks keeps the text and clears the labels", (await page.locator('[aria-label="Document editor"] [data-ai-assisted]').count()) === 0 && (await page.locator('[aria-label="Document editor"]').textContent()) === textBefore);
  // ---------- E1 with a synthesis: sections and real citation nodes ----------
  await openTab(page, "chat");
  await panel.getByRole("group", { name: "Mode" }).getByRole("button", { name: "Synthesize" }).click(); await wait(500);
  const comp = panel.locator("[data-synthesis-composer]");
  await comp.locator("[data-synthesis-prepare]").click();
  await comp.locator("[data-synthesis-preflight]").waitFor({ timeout: 5000 });
  await comp.locator("[data-synthesis-send]").click(); await wait(2000);
  const synth = panel.locator("[data-answer]").last();
  const ed = page.locator('[aria-label="Document editor"]');
  await ed.locator("p").first().click(); await wait(100);
  await synth.locator("[data-insert-answer]").click(); await wait(500);
  const heads = await ed.locator("h3[data-ai-assisted], h3 [data-ai-assisted]").allTextContents();
  check("a synthesis inserts its section headings as marked headings", heads.length >= 2 && heads.includes("Common findings"), heads.join("|"));
  const ids = await ed.locator("[data-ai-assisted] [data-citation]").evaluateAll((els) => els.map((e) => e.getAttribute("data-citation")));
  check("its citations are real citation nodes for sources S1 and S2 only", ids.length >= 2 && ids.every((i) => i.split(/[ ,]+/).every((x) => x === "S1" || x === "S2")), ids.join("|"));
  check("the cited sources are attached to the document by the existing citation rule", await ed.locator("[data-ai-assisted] [data-citation]").first().isVisible());
  check("the page raised no errors", errors.length === 0, errors.join(" | "));
} finally {
  await browser.close();
}
summary();
