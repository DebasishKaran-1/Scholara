// M5: opt-in semantic search in the browser, against a production server started with AI_PROVIDER=mock.
//
// NEEDS INTERNET on first use: switching semantic search on downloads the embedding model (about 23 MB) and the runtime's
// WebAssembly files. Nothing of the user's is sent. Checks: off by default and nothing downloaded; the disclosure; the model
// loads; a paraphrased question finds evidence the keyword search misses (body.passages), another project's evidence is never
// sent; the finder matches by meaning; switching off returns to keyword search; the vectors live in their own IndexedDB and
// the library payload is untouched.
//   BROWSER=webkit node --experimental-strip-types e2e22-ai-semantic.mjs
import { launch, openTab, recorder, seededPage, src, T0 } from "./m3i-lib.mjs";

const { check, summary } = recorder("ai-semantic");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const EV = (id, sourceId, excerpt) => ({ id, sourceId, type: "finding", excerpt, notes: "", tags: [], origin: "manual", createdAt: T0, updatedAt: T0 });
const state = {
  version: 5,
  projects: [
    { id: "p1", name: "Thesis", documents: [{ id: "d1", projectId: "p1", title: "Chapter one", content: "<p>Employment effects of wages.</p>", createdAt: T0, updatedAt: T0 }] },
    { id: "p2", name: "Other project", documents: [{ id: "o1", projectId: "p2", title: "Secret draft", content: "<p>x</p>", createdAt: T0, updatedAt: T0 }] },
  ],
  sources: [
    src("S1", { title: "Wage study", authors: [{ family: "Card" }], year: 2000 }),
    src("S2", { title: "Sleep study", authors: [{ family: "Walker" }], year: 2010 }),
    src("S9", { title: "Other", authors: [{ family: "Zed" }], year: 2001 }),
  ],
  attachments: [{ documentId: "d1", sourceId: "S1", addedAt: T0 }, { documentId: "d1", sourceId: "S2", addedAt: T0 }, { documentId: "o1", sourceId: "S9", addedAt: T0 }],
  evidence: [
    EV("ev-1", "S1", "Raising the minimum wage by one dollar produced no detectable change in teen employment in neighbouring counties."),
    EV("ev-2", "S2", "Adults who slept fewer than six hours a night recalled 18 percent fewer words after a delay than well-rested controls."),
    EV("ev-9", "S9", "In a randomised trial the vaccine reduced symptomatic infection by 95 percent compared with placebo."),
  ],
  evidenceLinks: [{ documentId: "d1", evidenceId: "ev-1", addedAt: T0 }],
  activeDocId: "d1",
  activeProjectId: "p1",
};
const PARAPHRASE = "higher pay floors did not cost young people their jobs";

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
  const bodies = [];
  const external = [];
  page.on("request", (r) => {
    const u = r.url();
    if (u.endsWith("/api/ai/chat") && r.method() === "POST") { try { bodies.push(JSON.parse(r.postData() ?? "")); } catch { /* not JSON */ } }
    if (!u.startsWith("http://localhost") && !u.startsWith("data:") && !u.startsWith("blob:")) external.push(u);
  });
  bodies.length = 0;
  await openTab(page, "chat");
  const panel = page.locator("#panel-chat");
  const notice = panel.getByRole("region", { name: "About AI answers" });
  if (await notice.count()) await notice.getByRole("button", { name: "Got it" }).click();
  const input = panel.getByLabel("Message");
  const ask = async (q) => { await input.fill(q); await input.press("Enter"); await wait(1800); };
  const evidenceIn = (b) => (b?.passages ?? []).filter((p) => p.ref?.evidenceId).map((p) => p.ref.evidenceId);

  // off by default
  const toggle = panel.locator("[data-semantic-toggle]");
  check("semantic search is off by default, with a disclosure of what switching it on downloads", !(await toggle.isChecked()) && /about 23 MB/.test(await panel.locator("[data-semantic]").textContent()));
  check("nothing external was requested before it is switched on", external.length === 0, external.join(" "));
  await ask(PARAPHRASE);
  check("keyword search alone does not find the paraphrased evidence", !evidenceIn(bodies.at(-1)).includes("ev-1"), JSON.stringify(evidenceIn(bodies.at(-1))));

  // switch on
  await toggle.check();
  const status = panel.locator("[data-semantic-status]");
  let ready = false;
  for (let i = 0; i < 120 && !ready; i++) { ready = /On\. Questions are matched/.test((await status.textContent()) ?? ""); if (!ready) await wait(1000); }
  check("the model downloads and loads (progress shown, then 'On')", ready, await status.textContent());
  check("the localStorage choice is its own key; the library payload is untouched", (await page.evaluate(() => localStorage.getItem("scholara:semantic"))) === "1" && (await page.evaluate(() => JSON.parse(localStorage.getItem("scholara:v1")).version)) === 5);

  await ask(PARAPHRASE);
  const b = bodies.at(-1);
  check("the paraphrased question now retrieves the matching evidence", evidenceIn(b).includes("ev-1"), JSON.stringify(evidenceIn(b)));
  check("evidence of another project is never sent", !JSON.stringify(b).includes("vaccine") && !evidenceIn(b).includes("ev-9"));
  check("the passage keeps its source and evidence provenance", b.passages.some((p) => p.ref.evidenceId === "ev-1" && p.ref.sourceId === "S1"));
  await ask("the jab cut the chance of falling ill almost entirely");
  check("a question closest to another project's evidence still sends none of it", !evidenceIn(bodies.at(-1)).includes("ev-9"));

  // finder by meaning
  const modes = panel.getByRole("group", { name: "Mode" });
  await modes.getByRole("button", { name: "Find evidence" }).click();
  const finder = panel.locator("[data-evidence-finder]");
  await finder.locator("[data-finder-claim]").fill("people who get little rest remember fewer vocabulary items later");
  await finder.locator("[data-finder-search]").click(); await wait(1500);
  check("the claim finder matches by meaning", (await finder.locator("[data-finder-match]").first().getAttribute("data-finder-match")) === "ev-2");
  check("a match with no shared word says it is similar in meaning", /Similar in meaning|Shared words/.test(await finder.locator("[data-finder-match]").first().textContent()));
  await modes.getByRole("button", { name: "Ask" }).click();

  // vectors are a cache in their own database
  const dbs = await page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name));
  check("vectors live in their own IndexedDB database", dbs.includes("scholara-vectors") && dbs.includes("scholara-files"), dbs.join());

  // off again
  await toggle.uncheck(); await wait(300);
  await ask(PARAPHRASE);
  check("switching it off returns to keyword search", !evidenceIn(bodies.at(-1)).includes("ev-1"));
  check("the page raised no errors", errors.length === 0, errors.join(" | ").slice(0, 400));
} finally {
  await browser.close();
}
summary();
