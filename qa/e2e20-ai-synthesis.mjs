// M4-D: research synthesis in the AI Chat tab, against a production server started with AI_PROVIDER=mock (no Groq key, no
// network; same server environment as e2e17-e2e19). Scenarios are selected per request through Playwright request routing.
//
// Checks: the Ask | Synthesize mode control (Ask unchanged), the picker (project sources only, usable text, preselection,
// the 8-source cap), the preflight (nothing sent before Send, Cancel sends nothing, the exact passages listed), the request
// (task, 2-8 sources, no history, no client-only fields), the sectioned answer (headers, chips, a passage button per marker,
// structure notes, "other" sections kept visibly distinct), source coverage, plain-text Download, "Back to AI Chat", and that
// the existing Ask flow still works afterwards.
//   BROWSER=webkit node --experimental-strip-types e2e20-ai-synthesis.mjs
import { createRequire } from "node:module";
import { launch, openTab, recorder, seededPage, src, T0 } from "./m3i-lib.mjs";

const { check, summary } = recorder("ai-synthesis");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const require = createRequire(import.meta.url);
void require;

const DOC1 = `<h2>Introduction</h2><p>This chapter reviews attention mechanisms <span data-citation="S1" role="button">[S1]</span>.</p>`;
const state = {
  version: 5,
  projects: [
    { id: "p1", name: "Thesis", documents: [{ id: "d1", projectId: "p1", title: "Chapter one", content: DOC1, createdAt: T0, updatedAt: T0 }] },
    { id: "p2", name: "Other project", documents: [{ id: "o1", projectId: "p2", title: "Secret draft", content: "<p>ZEBRASECRET</p>", createdAt: T0, updatedAt: T0 }] },
  ],
  sources: [
    src("S1", { title: "Attention is all you need", authors: [{ family: "Vaswani" }], year: 2017, abstract: "Attention replaces recurrence." }),
    src("S2", { title: "Recurrent models", authors: [{ family: "Bengio" }], year: 2003 }),
    src("S3", { title: "Long short-term memory", authors: [{ family: "Hochreiter" }], year: 1997 }),
    src("S9", { title: "ZEBRASECRET other project source", authors: [{ family: "Zed" }], year: 2001 }),
  ],
  attachments: [
    { documentId: "d1", sourceId: "S1", addedAt: T0 },
    { documentId: "d1", sourceId: "S2", addedAt: T0 },
    { documentId: "d1", sourceId: "S3", addedAt: T0 },
    { documentId: "o1", sourceId: "S9", addedAt: T0 },
  ],
  evidence: [
    { id: "ev-1", sourceId: "S1", type: "finding", excerpt: "Self-attention cost grows quadratically with sequence length.", notes: "", tags: [], origin: "manual", createdAt: T0, updatedAt: T0 },
    { id: "ev-2", sourceId: "S2", type: "finding", excerpt: "Recurrent models remain competitive on small datasets.", notes: "", tags: [], origin: "manual", createdAt: T0, updatedAt: T0 },
    { id: "ev-3", sourceId: "S3", type: "finding", excerpt: "Gated memory cells reduce vanishing gradients.", notes: "", tags: [], origin: "manual", createdAt: T0, updatedAt: T0 },
    { id: "ev-9", sourceId: "S9", type: "finding", excerpt: "ZEBRASECRET finding.", notes: "", tags: [], origin: "manual", createdAt: T0, updatedAt: T0 },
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
const routeScenarios = (page) => page.route("**/api/ai/chat", (route) => route.continue({ headers: { ...route.request().headers(), "x-scholara-mock-scenario": scenario } }));

const browser = await launch();
try {
  const { page, errors } = await seededPage(browser, { state });
  const bodies = capture(page);
  await routeScenarios(page);
  check("AI route ready", await waitForAi(page));
  bodies.length = 0;
  await openTab(page, "chat");
  const panel = page.locator("#panel-chat");
  const notice = panel.getByRole("region", { name: "About AI answers" });
  if (await notice.count()) await notice.getByRole("button", { name: "Got it" }).click();

  // ---------- mode control ----------
  const mode = panel.getByRole("group", { name: "Mode" });
  check("Ask | Synthesize mode control, Ask selected", (await mode.getByRole("button").allTextContents()).join("|") === "Ask|Synthesize|Find evidence" && (await mode.getByRole("button", { name: "Ask" }).getAttribute("aria-pressed")) === "true");
  check("the three scopes are unchanged in Ask mode", (await panel.getByRole("radio").allTextContents()).join("|") === "This document|Selected text|This project");
  await mode.getByRole("button", { name: "Synthesize" }).click();
  await wait(600);
  const composer = panel.locator("[data-synthesis-composer]");
  check("Synthesize mode shows the composer and hides the Ask scope control", (await composer.count()) === 1 && (await panel.getByRole("radio").count()) === 0 && (await panel.getByLabel("Message").count()) === 0);

  // ---------- picker ----------
  const ids = await composer.locator("[data-synthesis-source]").evaluateAll((els) => els.map((e) => e.getAttribute("data-synthesis-source")).sort());
  check("lists this project's sources only (nothing from the other project)", ids.join() === "S1,S2,S3", ids.join());
  const preselected = await composer.locator("[data-synthesis-source]:checked").evaluateAll((els) => els.map((e) => e.getAttribute("data-synthesis-source")).sort());
  check("sources attached to the open document are preselected (usable ones)", preselected.join() === "S1,S2,S3", preselected.join());
  check("counter and the review button reflect the selection", /3 of 8 selected/.test(await composer.locator("[data-synthesis-count]").textContent()) && (await composer.locator("[data-synthesis-prepare]").isEnabled()));
  await composer.locator('[data-synthesis-source="S2"]').uncheck();
  await composer.locator('[data-synthesis-source="S3"]').uncheck();
  check("fewer than two sources: review is disabled", !(await composer.locator("[data-synthesis-prepare]").isEnabled()) && /choose at least 2/.test(await composer.locator("[data-synthesis-count]").textContent()));
  await composer.locator('[data-synthesis-source="S2"]').check();
  await composer.locator('[data-synthesis-source="S3"]').check();

  // ---------- preflight: free, local, nothing sent ----------
  const before = bodies.length;
  await composer.locator("[data-synthesis-prepare]").click();
  await composer.locator("[data-synthesis-preflight]").waitFor({ timeout: 5000 });
  check("preflight sends nothing", bodies.length === before);
  const pf = composer.locator("[data-synthesis-preflight]");
  const pfText = await pf.textContent();
  check("preflight states it is ready, what it costs and where it goes", /Preflight ready\. Nothing has been sent\./.test(pfText) && /1 of your free Groq requests and sends the passages listed below to Groq/.test(pfText));
  check("preflight lists each source with its passages and the token estimate", (await pf.locator("[data-preflight-source]").count()) === 3 && (await pf.locator("[data-preflight-tokens]").count()) === 1);
  check("preflight lists the passages and nothing from the other project", (await pf.locator("[data-preflight-passage]").count()) >= 3 && !/ZEBRASECRET/.test(pfText));
  check("focus moves into the preflight panel", await page.evaluate(() => document.activeElement?.hasAttribute("data-synthesis-preflight")));
  await pf.locator("[data-synthesis-cancel]").click(); await wait(200);
  check("Cancel closes the preflight, sends nothing and returns focus to the review button", bodies.length === before && (await composer.locator("[data-synthesis-preflight]").count()) === 0 && (await page.evaluate(() => document.activeElement?.hasAttribute("data-synthesis-prepare"))));

  // ---------- send ----------
  await composer.locator("[data-synthesis-focus]").fill("sequence length");
  await composer.locator("[data-synthesis-prepare]").click();
  await composer.locator("[data-synthesis-preflight]").waitFor({ timeout: 5000 });
  await composer.locator("[data-synthesis-send]").click();
  await page.locator("[data-synthesis-text]").waitFor({ timeout: 10000 });
  await wait(800);
  check("exactly one request was sent", bodies.length === before + 1);
  const b = bodies.at(-1);
  const sent = JSON.stringify(b);
  check("the request is a synthesis over the project with the fixed question and the focus", b?.task === "synthesis" && b.scope === "project" && b.question === "Synthesize the passages from 3 sources. Focus: sequence length", b?.question);
  check("no history, only the selected sources, nothing from the other project", b?.history.length === 0 && new Set(b.passages.map((p) => p.ref.sourceId)).size === 3 && !/ZEBRASECRET|S9/.test(sent));
  check("client-only fields never leave the browser", !/"(fp|fieldFp|sourceTitle|fileHash|quote|projectId)"/.test(sent));
  check("markers run source by source (passages of one source are contiguous)", (() => { const s = b.passages.map((p) => p.ref.sourceId); const seen = []; for (const x of s) if (seen.at(-1) !== x) seen.push(x); return new Set(seen).size === seen.length; })());

  const msg = page.locator("[data-answer]").last();
  check("the user turn reads 'Synthesis of 3 sources'", /Synthesis of 3 sources/.test(await panel.textContent()));
  const headers = await msg.locator("[data-section] h4").allTextContents();
  check("sections appear as headers, in the model's order", headers.map((h) => h.replace(/not a standard section/, "").trim()).join("|") === "Common findings|Reported by one source only|Not covered by the passages sent|Interpretation (AI)", headers.join("|"));
  check("no heading markup leaks into the text", !/##/.test(await msg.locator("[data-synthesis-text]").textContent()));
  check("citation chips and a passage button for each cited marker", (await msg.locator("[data-citation-chip]").count()) >= 3 && (await msg.locator("[data-passage-button]").count()) === (await msg.locator("[data-citation-chip]").count()));
  check("an AI-interpretation tag under Interpretation", (await msg.locator("[data-interpretation-tag]").count()) >= 1);
  const banner = await msg.locator("[data-synthesis-banner]").textContent();
  check("standing banner states what it is and is not", /^Synthesis by AI from \d+ passages? of 3 sources\. It reports what the passages sent say; it is not a review of your library\.$/.test(banner), banner);
  check("the M4-C disclaimer is still present", /does not show that a statement is correct/.test(await msg.textContent()));
  check("'Sources cited' and 'Research used' are still there", (await msg.getByText("Sources cited").count()) === 1 && (await msg.getByRole("button", { name: /^Research used/ }).count()) === 1);
  await msg.locator("[data-passage-button]").first().click(); await wait(300);
  check("a passage button opens the card with the passage as it was sent", (await msg.locator("[data-evidence-card]").count()) === 1 && (await msg.locator("[data-card-passage]").textContent()).trim().length > 0);

  // ---------- coverage ----------
  await msg.getByRole("button", { name: /^Source coverage/ }).click();
  const cov = msg.locator('[data-testid="source-coverage"]');
  check("coverage lists every selected source with its state", (await cov.locator("[data-coverage-source]").count()) === 3 && (await cov.locator('[data-coverage-state="cited"]').count()) >= 1);
  await cov.locator("[data-coverage-source]").first().click(); await wait(500);
  check("a coverage row opens the source with a way back to AI Chat", (await page.getByText("← Back to AI Chat").count()) === 1);
  await page.getByText("← Back to AI Chat").click(); await wait(500);

  // ---------- download ----------
  const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 5000 }), page.locator("[data-synthesis-download]").last().click()]);
  const path = await dl.path();
  const txt = path ? require("fs").readFileSync(path, "utf8") : "";
  check("Download saves a plain-text file: banner, sections, sources and the disclaimer; nothing written into the document", dl.suggestedFilename() === "scholara-synthesis.txt" && /^Synthesis by AI/.test(txt) && /Common findings/.test(txt) && /Sources cited/.test(txt) && /does not show that a statement is correct/.test(txt));

  // ---------- other scenarios ----------
  const runSynth = async () => {
    await mode.getByRole("button", { name: "Synthesize" }).click(); await wait(300);
    const c = panel.locator("[data-synthesis-composer]");
    await c.locator("[data-synthesis-prepare]").click();
    await c.locator("[data-synthesis-preflight]").waitFor({ timeout: 5000 });
    await c.locator("[data-synthesis-send]").click();
    await wait(1800);
    return page.locator("[data-answer]").last();
  };
  scenario = "synth_unknown_heading";
  let m2 = await runSynth();
  check("an unrecognised heading is kept, visibly distinct, with the structure note", (await m2.locator('[data-section="other"]').count()) === 1 && /not a standard section/.test(await m2.locator('[data-section="other"]').textContent()) && (await m2.locator('[data-structure-note="unknown_section"]').count()) === 1);
  scenario = "synth_common_one_source";
  m2 = await runSynth();
  check("'common' citing one source gets the neutral note", (await m2.locator('[data-structure-note="common_one_source"]').count()) === 1);
  scenario = "synth_conflict";
  m2 = await runSynth();
  check("Differences carries the standing note and never claims a detected conflict", (await m2.locator("[data-differences-note]").count()) === 1 && !/conflict detected|contradiction/i.test(await m2.textContent()));
  scenario = "synth_no_headings";
  m2 = await runSynth();
  check("an answer with no headings renders like a chat answer (no section chrome)", (await m2.locator("[data-section]").count()) === 0 && (await m2.locator("[data-citation-chip]").count()) >= 1);
  scenario = "default";

  // ---------- changed preview: nothing is sent, the preview is rebuilt ----------
  await mode.getByRole("button", { name: "Synthesize" }).click(); await wait(300);
  const cc = panel.locator("[data-synthesis-composer]");
  await cc.locator("[data-synthesis-prepare]").click();
  await cc.locator("[data-synthesis-preflight]").waitFor({ timeout: 5000 });
  const nBefore = bodies.length;
  await openTab(page, "sources");
  const rp = page.locator("aside").last();
  await rp.locator("#source-S3").hover();
  await rp.getByRole("button", { name: "Delete Long short-term memory" }).click({ force: true });
  await page.getByRole("button", { name: "Delete source" }).click(); await wait(400);
  await openTab(page, "chat");
  await cc.locator("[data-synthesis-send]").click(); await wait(800);
  check("a changed project: Send makes no request and says so", bodies.length === nBefore && /changed since this preview/.test(await cc.locator("[data-synthesis-note]").textContent()));
  check("the preview is rebuilt with the remaining sources", (await cc.locator("[data-preflight-source]").count()) === 2);
  await cc.locator("[data-synthesis-send]").click(); await wait(1800);
  check("sending the refreshed preview sends exactly one request over the two remaining sources", bodies.length === nBefore + 1 && new Set(bodies.at(-1).passages.map((p) => p.ref.sourceId)).size === 2);

  // ---------- Ask still works ----------
  await mode.getByRole("button", { name: "Ask" }).click(); await wait(300);
  const n = bodies.length;
  const input = panel.getByLabel("Message");
  await input.fill("What limits attention?"); await input.press("Enter"); await wait(1500);
  check("Ask mode still sends a chat request (task absent or chat)", bodies.length === n + 1 && bodies.at(-1).task !== "synthesis");
  const hist = bodies.at(-1).history;
  check("a follow-up after a synthesis carries it as history: labels, never [P#] markers", hist.length >= 2 && /^Synthesize the passages/.test(hist[0].text) && !/\[P\d+\]/.test(JSON.stringify(hist)) && /\(Vaswani|\(Bengio|\(Hochreiter/.test(JSON.stringify(hist)), JSON.stringify(hist).slice(0, 300));
  check("the page raised no errors", errors.length === 0, errors.join(" | "));
} finally {
  await browser.close();
}
summary();
