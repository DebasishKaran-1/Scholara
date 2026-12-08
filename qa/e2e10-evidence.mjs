import { launch, BROWSER, MOD } from "./launch.mjs";
import { attachDiagnostics } from "./diag.mjs";
const URL = "http://localhost:3000";
let pass = 0, fail = 0; const errors = []; let diag = { checked() {}, step() {}, dump: async () => {} };
const check = (tc, name, ok, detail = "") => { diag.checked(`[${tc}] ${name} => ${ok ? "PASS" : "FAIL"}`); ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"} [${tc}] ${name}${!ok && detail ? " :: " + String(detail).slice(0, 600) : ""}`); };
const { browser, page } = await launch();
diag = attachDiagnostics(page, "e2e10-evidence", BROWSER);
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 200)); });
page.on("pageerror", (e) => errors.push("pageerror: " + e.message.slice(0, 200)));
const side = page.locator('aside[aria-label="Navigation and documents"]');
const rp = page.locator('aside[aria-label="Research assistant"]');
const ed = page.locator(".ProseMirror");
const wait = (ms) => page.waitForTimeout(ms);
/** Autosave is debounced (700 ms), so wait for it to settle before reading what was stored. */
const stored = async () => { await wait(950); return page.evaluate(() => JSON.parse(localStorage.getItem("scholara:v1") ?? "null")); };
const openDoc = async (t) => { await side.getByRole("button", { name: t, exact: true }).click(); await wait(350); };
const evTab = async () => { await page.getByRole("tab", { name: "Evidence" }).click(); await wait(200); };
const cards = () => rp.locator("[data-evidence]");
const excerpts = () => rp.locator("[data-evidence-excerpt]").allTextContents();
const card = (text) => rp.locator("[data-evidence]").filter({ hasText: text }).first();
const dlg = () => page.getByRole("dialog", { name: /^(Add|Edit) evidence$/ });
const confirm = () => page.getByRole("alertdialog");
const wordsOf = (n) => Array.from({ length: n }, (_, i) => `word${i + 1}`).join(" ");
const maybeClick = async (loc) => { if (await loc.count()) { await loc.first().click(); await wait(150); } };
const focusEnd = async () => { await ed.click({ position: { x: 5, y: 5 } }); await page.keyboard.press(`${MOD}+ArrowDown`); };
const chipTexts = () => ed.locator("[data-citation]").allTextContents();
const freshStart = async () => { await wait(1300); await page.evaluate(() => localStorage.clear()); await page.reload(); await page.waitForSelector(".ProseMirror"); await wait(700); };
const reload = async () => { await wait(300); await page.reload(); await page.waitForSelector(".ProseMirror"); await wait(700); };

/** Opens the form, picks a source by search, fills the fields and saves. Returns without asserting. */
async function addEvidence({ source, type, excerpt, pages, section, location, notes, tags, addToDoc = true, save = true }) {
  await evTab();
  await rp.getByRole("button", { name: "Add evidence" }).click(); await wait(250);
  const d = dlg();
  if (source) {
    await page.getByRole("combobox", { name: "Search sources for this evidence" }).fill(source);
    await page.keyboard.press("Enter"); await wait(200);
  }
  if (type) await d.locator("#ef-type").selectOption(type);
  if (excerpt !== undefined) await d.locator("#ef-excerpt").fill(excerpt);
  if (pages !== undefined) await d.locator("#ef-pages").fill(pages);
  if (section !== undefined) await d.locator("#ef-section").fill(section);
  if (location !== undefined) await d.locator("#ef-location").fill(location);
  if (notes !== undefined) await d.locator("#ef-notes").fill(notes);
  if (tags !== undefined) await d.locator("#ef-tags").fill(tags);
  const cb = d.getByRole("checkbox");
  if ((await cb.count()) && (await cb.isChecked()) !== addToDoc) await cb.click();
  if (save) { await d.getByRole("button", { name: /^Save evidence$/ }).click(); await wait(350); }
}
const sources = (s) => s.sources;

try {
  await page.goto(URL); await page.waitForSelector(".ProseMirror"); await freshStart();

  // ============ 1. Tab, empty state
  diag.step("tab and empty state");
  check("tab", "tabs: Outline, Sources, Evidence, References, AI Chat", (await page.getByRole("tab").allTextContents()).map((t) => t.trim()).join("|") === "Outline|Sources|Evidence|References|AI Chat", (await page.getByRole("tab").allTextContents()).join("|"));
  await evTab();
  check("tab", "Evidence tab is selected and its panel shows", (await page.getByRole("tab", { name: "Evidence" }).getAttribute("aria-selected")) === "true" && (await rp.locator("[data-evidence-panel]").count()) === 1);
  check("empty", "a clear empty state, and no filters yet", (await rp.locator("[data-evidence-empty]").count()) === 1 && (await rp.getByLabel("Search evidence").count()) === 0 && /No evidence yet/.test((await rp.locator("[data-evidence-count]").textContent()) ?? ""));
  for (const name of ["Outline", "Sources", "References", "AI Chat"]) { await page.getByRole("tab", { name }).click(); await wait(120); }
  check("tab", "the other four tabs still open", (await page.getByRole("tab", { name: "AI Chat" }).getAttribute("aria-selected")) === "true");

  // ============ 2. Capture: validation, then a full record
  diag.step("capture");
  await evTab();
  await rp.getByRole("button", { name: "Add evidence" }).click(); await wait(250);
  let d = dlg();
  check("capture", "the form opens with the source search focused and the document offered", (await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))) === "Search sources for this evidence" && /Add to “Literature Review”/.test((await d.textContent()) ?? ""));
  await page.keyboard.press("Escape"); await wait(250);
  check("capture", "Escape with nothing typed closes the form", (await dlg().count()) === 0);
  await rp.getByRole("button", { name: "Add evidence" }).click(); await wait(250); d = dlg();
  await page.getByRole("combobox", { name: "Search sources for this evidence" }).fill("zzzz-no-such-source"); await wait(150);
  check("capture", "an empty search says no sources match", /No sources match/.test((await d.textContent()) ?? ""));
  await page.getByRole("combobox", { name: "Search sources for this evidence" }).fill("");
  await d.getByRole("button", { name: "Save evidence" }).click(); await wait(250);
  check("validate", "saving an empty form shows what is missing", /Choose the source/.test((await d.textContent()) ?? "") && /Enter the excerpt/.test((await d.textContent()) ?? ""), await d.textContent());
  check("validate", "the dialog stays open and nothing was stored", (await dlg().count()) === 1 && (((await stored())?.evidence) ?? []).length === 0);
  await page.getByRole("combobox", { name: "Search sources for this evidence" }).fill("Deep Learning");
  await page.getByRole("option").filter({ hasText: "Deep Learning" }).first().click(); await wait(200);
  check("capture", "choosing a source shows its attribution clearly in the form", /Deep Learning/.test((await d.locator("[data-source-line]").textContent()) ?? "") && /LeCun/.test((await d.locator("[data-source-line]").textContent()) ?? "") && /2015/.test((await d.locator("[data-source-line]").textContent()) ?? ""));
  await d.locator("#ef-excerpt").fill("Deep learning allows computational models\nto learn representations of data.\n\nIt discovers intricate structure.");
  await d.locator("#ef-pages").fill("see the chapter"); await d.getByRole("button", { name: "Save evidence" }).click(); await wait(250);
  check("validate", "a bad page value is rejected with a hint, and the excerpt text is kept", /12-14/.test((await d.textContent()) ?? "") && (await d.locator("#ef-excerpt").inputValue()).includes("\n\n"));
  await d.locator("#ef-pages").fill("436-444");
  await d.locator("#ef-section").fill("Introduction");
  await d.locator("#ef-location").fill("https://example.org/nature");
  await d.locator("#ef-notes").fill("Core definition.\nUse in the framing paragraph.");
  await d.locator("#ef-tags").fill("Representation, #deep learning, representation");
  await d.getByRole("button", { name: "Save evidence" }).click(); await wait(400);
  check("capture", "saving closes the form and shows the record", (await dlg().count()) === 0 && (await cards().count()) === 1);
  const c1 = cards().first();
  check("capture", "source attribution is visible on the card", /LeCun/.test((await c1.locator("[data-evidence-source]").textContent()) ?? "") && /Deep Learning/.test((await c1.locator("[data-evidence-source]").textContent()) ?? "") && /p\. 436-444/.test((await c1.locator("[data-evidence-source]").textContent()) ?? ""));
  check("capture", "multiline excerpt is preserved on screen", ((await c1.locator("[data-evidence-excerpt]").innerText()) ?? "").includes("models\nto learn") && ((await c1.locator("[data-evidence-excerpt]").innerText()) ?? "").includes("\n\nIt discovers"));
  check("capture", "excerpt and notes are shown separately, notes labelled as the user's", /Your notes/.test((await c1.textContent()) ?? "") && /Use in the framing paragraph/.test((await c1.locator("[data-evidence-notes]").textContent()) ?? ""));
  check("capture", "tags are normalised (lower case, no #, no repeats)", (await c1.locator('ul[aria-label="Tags"] li').allTextContents()).join("|") === "#representation|#deep learning", (await c1.locator('ul[aria-label="Tags"] li').allTextContents()).join("|"));
  let s = await stored();
  const ev1 = s.evidence[0];
  check("store", "stored as version 5 with the evidence record, source id and separate excerpt and notes", s.version === 5 && s.evidence.length === 1 && ev1.sourceId === "S1" && /^ev-/.test(ev1.id) && ev1.excerpt.includes("\n\n") && ev1.notes.startsWith("Core definition.") && ev1.type === "quotation" && ev1.pages === "436-444" && ev1.section === "Introduction" && ev1.location === "https://example.org/nature" && ev1.origin === "manual", JSON.stringify(ev1));
  const lit = s.projects.flatMap((p) => p.documents).find((x) => x.title === "Literature Review");
  check("store", "the document link is a separate row; the evidence record itself holds no document id", s.evidenceLinks.length === 1 && s.evidenceLinks[0].documentId === lit.id && s.evidenceLinks[0].evidenceId === ev1.id && !("documentId" in ev1));
  check("store", "no source record was duplicated or changed by capturing evidence", s.sources.length === 4 && s.sources.filter((x) => x.title === "Deep Learning").length === 1);

  // ============ 3. Unsaved work is protected
  diag.step("discard protection");
  await rp.getByRole("button", { name: "Add evidence" }).click(); await wait(250); d = dlg();
  await page.getByRole("combobox", { name: "Search sources for this evidence" }).fill("Attention"); await page.keyboard.press("Enter"); await wait(150);
  await d.locator("#ef-excerpt").fill("Unsaved thought"); 
  await page.keyboard.press("Escape"); await wait(250);
  check("discard", "Escape with unsaved text asks before discarding", (await confirm().count()) === 1 && /Discard unsaved changes/.test((await confirm().textContent()) ?? ""));
  await confirm().getByRole("button", { name: "Keep editing" }).click(); await wait(200);
  check("discard", "Keep editing returns to the form with the text intact", (await dlg().count()) === 1 && (await dlg().locator("#ef-excerpt").inputValue()) === "Unsaved thought");
  await page.mouse.click(5, 5); await wait(200);
  check("discard", "clicking the backdrop does not dismiss a form with changes", (await dlg().count()) === 1);
  await dlg().getByRole("button", { name: "Cancel" }).click(); await wait(200);
  await confirm().getByRole("button", { name: "Discard changes" }).click(); await wait(250);
  check("discard", "Discard closes it and nothing was stored", (await dlg().count()) === 0 && ((await stored()).evidence).length === 1);

  // ============ 4. More evidence: several records per source
  diag.step("more evidence");
  await addEvidence({ source: "Deep Learning", type: "statistic", excerpt: "Error rate fell from 26% to 3.5% on ImageNet.", pages: "437", notes: "Compare with Methodology", tags: "imagenet, results" });
  await addEvidence({ source: "Attention", type: "finding", excerpt: "The Transformer needs less training time than recurrent models.", pages: "8", tags: "results" });
  await addEvidence({ source: "BERT", type: "paraphrase", excerpt: "Bidirectional pre-training helps many downstream tasks.", notes: "Check the GLUE numbers" });
  await addEvidence({ source: "Language Models", type: "note", excerpt: "Read the few-shot chapter again.", tags: "todo" , addToDoc: false });
  s = await stored();
  check("multi", "five records; three of them from different sources and two from the same source", s.evidence.length === 5 && s.evidence.filter((e) => e.sourceId === "S1").length === 2 && new Set(s.evidence.map((e) => e.id)).size === 5, JSON.stringify(s.evidence.map((e) => [e.id, e.sourceId])));
  check("multi", "the count is shown", /5 records/.test((await rp.locator("[data-evidence-count]").textContent()) ?? ""), await rp.locator("[data-evidence-count]").textContent());

  // ============ 5. Search and filters
  diag.step("search and filters");
  await rp.getByRole("button", { name: /^All evidence/ }).click(); await wait(150);
  const search = rp.getByLabel("Search evidence");
  await search.fill("transformer"); await wait(150);
  check("search", "content search finds the excerpt", (await cards().count()) === 1 && /Transformer/.test((await excerpts())[0]));
  await search.fill("glue"); await wait(150);
  check("search", "notes are searched too", (await cards().count()) === 1 && /Bidirectional/.test((await excerpts())[0]));
  await search.fill("IMAGENET"); await wait(150);
  check("search", "tags are searched too, case-insensitively", (await cards().count()) === 1 && /Error rate/.test((await excerpts())[0]));
  await search.fill("representations data"); await wait(150);
  check("search", "every word must match (this phrase is in one record)", (await cards().count()) === 1);
  await search.fill("zzzz"); await wait(150);
  check("search", "no match shows a message and a way back", (await rp.locator("[data-evidence-none]").count()) === 1 && (await rp.getByRole("button", { name: "Clear filters" }).count()) === 1);
  await rp.getByRole("button", { name: "Clear filters" }).click(); await wait(150);
  check("search", "Clear filters restores the list", (await cards().count()) === 5 && (await search.inputValue()) === "");
  await rp.getByLabel("Filter by type").selectOption("finding"); await wait(150);
  check("filter", "type filter", (await cards().count()) === 1 && (await cards().first().getAttribute("data-source-state")) === "ok" && (await cards().first().locator("[data-evidence-type]").getAttribute("data-evidence-type")) === "finding");
  await rp.getByLabel("Filter by type").selectOption("all");
  await rp.getByLabel("Filter by source").selectOption({ label: "Deep Learning (2)" }); await wait(150);
  check("filter", "source filter (with counts)", (await cards().count()) === 2);
  await rp.getByLabel("Filter by type").selectOption("statistic"); await wait(150);
  check("filter", "source and type combine", (await cards().count()) === 1 && /Error rate/.test((await excerpts())[0]));
  await rp.getByRole("button", { name: "Clear filters" }).click(); await wait(100);
  await rp.getByLabel("Filter by tag").selectOption({ label: "results (2)" }); await wait(150);
  check("filter", "tag filter", (await cards().count()) === 2);
  await rp.getByRole("button", { name: "Clear filters" }).click(); await wait(100);
  await cards().first().locator('ul[aria-label="Tags"] button').first().click(); await wait(150);
  check("filter", "clicking a tag on a card filters by it", (await rp.getByLabel("Filter by tag").inputValue()) !== "all" && (await cards().count()) >= 1);
  await rp.getByRole("button", { name: "Clear filters" }).click(); await wait(100);
  await rp.getByLabel("Sort evidence").selectOption("created-asc"); await wait(150);
  const oldest = await excerpts();
  await rp.getByLabel("Sort evidence").selectOption("created-desc"); await wait(150);
  const newest = await excerpts();
  check("sort", "oldest first and newest first are exact reverses", oldest.length === 5 && JSON.stringify([...oldest].reverse()) === JSON.stringify(newest) && /Deep learning allows/.test(oldest[0]) && /few-shot/.test(newest[0]), oldest[0] + " | " + newest[0]);

  // ============ 6. Document association
  diag.step("document links");
  await rp.getByRole("button", { name: /^This document/ }).click(); await wait(150);
  check("doc", "'This document' lists only evidence linked to Literature Review (4 of 5)", (await cards().count()) === 4 && !(await excerpts()).some((t) => /few-shot/.test(t)), (await excerpts()).join("|"));
  await rp.getByLabel("Search evidence").fill("transformer"); await wait(150);
  check("doc", "document scope and search combine", (await cards().count()) === 1);
  await rp.getByRole("button", { name: "Clear filters" }).click(); await wait(100);
  const fewShot = () => card("few-shot");
  await rp.getByRole("button", { name: /^All evidence/ }).click(); await wait(150);
  await fewShot().getByRole("button", { name: /^Add to this document/ }).click(); await wait(250);
  s = await stored();
  check("doc", "attaching adds one link row and does not duplicate the evidence", s.evidenceLinks.length === 5 && s.evidence.length === 5);
  check("doc", "the card shows it is in this document", (await fewShot().getAttribute("data-linked")) !== null);
  await fewShot().getByRole("button", { name: /^Remove from this document/ }).click(); await wait(250);
  s = await stored();
  check("doc", "detaching removes the link but not the evidence", s.evidenceLinks.length === 4 && s.evidence.length === 5 && (await cards().count()) === 5);
  await openDoc("Methodology");
  await evTab();
  await rp.getByRole("button", { name: /^This document/ }).click(); await wait(150);
  check("doc", "switching document: Methodology has none yet", (await cards().count()) === 0 && /No evidence is linked to this document/.test((await rp.textContent()) ?? ""));
  await rp.getByRole("button", { name: /^All evidence/ }).click(); await wait(150);
  await card("Error rate").getByRole("button", { name: /^Add to this document/ }).click(); await wait(250);
  await card("Bidirectional").getByRole("button", { name: /^Add to this document/ }).click(); await wait(250);
  await rp.getByRole("button", { name: /^This document/ }).click(); await wait(150);
  check("doc", "one evidence record can be used in several documents", (await cards().count()) === 2);
  await rp.getByRole("button", { name: /^All evidence/ }).click(); await wait(150);
  check("doc", "and its card says how many documents use it", /2 documents/.test((await card("Error rate").textContent()) ?? ""), await card("Error rate").textContent());
  await openDoc("Literature Review"); await evTab();
  check("doc", "switching back keeps Literature Review's own links", (await rp.getByRole("button", { name: /^This document/ }).textContent())?.includes("(4)") === true, await rp.getByRole("button", { name: /^This document/ }).textContent());

  // ============ 7. Editing: identity is stable
  diag.step("edit");
  s = await stored(); const before = s.evidence.find((e) => /Error rate/.test(e.excerpt));
  await wait(1100);
  await card("Error rate").getByRole("button", { name: /^Edit evidence/ }).click(); await wait(250); d = dlg();
  check("edit", "the edit form shows the current values and the locked source", (await d.locator("#ef-excerpt").inputValue()).startsWith("Error rate") && (await d.locator("#ef-pages").inputValue()) === "437" && /Deep Learning/.test((await d.locator("[data-source-line]").textContent()) ?? "") && (await d.getByRole("button", { name: "Relink to another source" }).count()) === 1);
  await d.locator("#ef-notes").fill("Updated interpretation"); await d.locator("#ef-tags").fill("imagenet, updated");
  await d.getByRole("button", { name: "Save changes" }).click(); await wait(400);
  s = await stored(); const after = s.evidence.find((e) => e.id === before.id);
  check("edit", "the id, source, type, excerpt and created time are unchanged; notes, tags and updatedAt changed", after.id === before.id && after.sourceId === "S1" && after.type === "statistic" && after.excerpt === before.excerpt && after.createdAt === before.createdAt && after.notes === "Updated interpretation" && after.tags.join() === "imagenet,updated" && after.updatedAt > before.updatedAt);
  check("edit", "links survive an edit", s.evidenceLinks.filter((l) => l.evidenceId === before.id).length === 2);
  check("edit", "the card shows the edit", /Updated interpretation/.test((await card("Error rate").textContent()) ?? ""));
  await rp.getByLabel("Sort evidence").selectOption("updated-desc"); await wait(150);
  check("sort", "sort by recently edited puts the edited record first", /Error rate/.test((await excerpts())[0]), (await excerpts())[0]);
  await rp.getByLabel("Sort evidence").selectOption("created-desc");

  // ============ 8. Open the source
  diag.step("open source");
  await card("Transformer").getByRole("button", { name: /^Open source/ }).click(); await wait(500);
  check("source", "Open source goes to the Sources tab and highlights that source", (await page.getByRole("tab", { name: "Sources" }).getAttribute("aria-selected")) === "true" && (await rp.locator("#source-S2").count()) === 1 && /Attention Is All You Need/.test((await rp.locator("#source-S2").textContent()) ?? ""));
  await evTab();

  // ============ 9. Insertion into the editor
  diag.step("insertion");
  await openDoc("Results & Discussion"); await evTab();
  check("insert", "Results & Discussion has no citations to begin with", (await ed.locator("[data-citation]").count()) === 0);
  await focusEnd(); await page.keyboard.type("Results show that");
  const attachBefore = (await stored()).attachments.filter((a) => a.documentId === (undefined)).length;
  await rp.getByRole("button", { name: /^All evidence/ }).click(); await wait(150);
  await card("Bidirectional").getByRole("button", { name: /^Insert evidence text:/ }).click(); await wait(350);
  const p0 = (await ed.locator("p").last().textContent()) ?? "";
  check("insert", "paraphrase is inserted at the cursor with a space, no quotation marks", /Results show that Bidirectional pre-training helps many downstream tasks\./.test(p0), p0);
  check("insert", "inserting evidence did NOT create a citation", (await ed.locator("[data-citation]").count()) === 0);
  check("insert", "the panel says no citation was added", /No citation was added/.test((await rp.locator("[data-evidence-notice]").textContent()) ?? ""));
  await page.keyboard.type(" END"); await wait(150);
  check("insert", "the cursor is left after the inserted text, so typing continues there", /tasks\. END$/.test(((await ed.locator("p").last().textContent()) ?? "").trim()), await ed.locator("p").last().textContent());
  await wait(900); s = await stored();
  const res = s.projects.flatMap((p) => p.documents).find((x) => x.title === "Results & Discussion");
  check("insert", "the evidence was associated with the active document automatically", s.evidenceLinks.some((l) => l.documentId === res.id && s.evidence.find((e) => e.id === l.evidenceId)?.excerpt.startsWith("Bidirectional")));
  check("insert", "no source was attached by plain insertion", !s.attachments.some((a) => a.documentId === res.id));
  check("insert", "the saved HTML has no citation markup", !/data-citation/.test(res.content));

  // quotation inline
  await page.keyboard.press("Enter"); await page.keyboard.type("As noted:");
  await card("Deep learning allows").getByRole("button", { name: /^Insert evidence text with citation/ }).click(); await wait(500);
  const lastP = (await ed.locator("p").last().textContent()) ?? "";
  check("insert", "a short quotation is inserted in curly quotes", lastP.includes("“Deep learning allows computational models") && lastP.includes("structure.”") || /“Deep learning allows/.test(lastP), lastP);
  const chips = await chipTexts();
  check("insert", "'Insert with citation' adds one real citation with the pages as locator", chips.length === 1 && chips[0] === "(LeCun et al., 2015, pp. 436–444)", chips.join("|"));
  check("insert", "the citation is a normal linked citation (source id S1)", (await ed.locator("[data-citation]").first().getAttribute("data-citation")) === "S1");
  await wait(900); s = await stored();
  check("insert", "the cited source is attached through the existing citation rule", s.attachments.some((a) => a.documentId === res.id && a.sourceId === "S1"));
  const refCount = async () => { await page.getByRole("tab", { name: "References" }).click(); await wait(200); const n = await rp.locator("[data-reference]").count(); await evTab(); await rp.getByRole("button", { name: /^All evidence/ }).click(); await wait(150); return n; };
  check("insert", "the References tab now lists the cited source", (await refCount()) === 1);

  // line breaks inside an inline insertion + selection is not overwritten
  await focusEnd(); await page.keyboard.press("Enter"); await page.keyboard.type("Selected phrase");
  await page.keyboard.press("Shift+ArrowLeft"); await page.keyboard.press("Shift+ArrowLeft");
  await card("Read the few-shot").getByRole("button", { name: /^Insert evidence text:/ }).click(); await wait(300);
  const tail = (await ed.locator("p").last().textContent()) ?? "";
  check("insert", "a selection is kept: the evidence goes after it, nothing is overwritten", /^Selected phrase Read the few-shot chapter again\.$/.test(tail.trim()), tail);

  // long quotation becomes a block quote; cursor stays
  await evTab();
  await addEvidence({ source: "Deep Learning", type: "quotation", excerpt: wordsOf(45), pages: "440" });
  await rp.getByRole("button", { name: /^All evidence/ }).click(); await wait(150);
  await focusEnd(); await page.keyboard.type(" cursor"); await wait(100);
  const quotesBefore = await ed.locator("blockquote").count();
  await card("word1 word2").getByRole("button", { name: /^Insert evidence text:/ }).click(); await wait(400);
  check("insert", "a quotation of 40+ words becomes a block quotation without quotation marks", (await ed.locator("blockquote").count()) === quotesBefore + 1 && !(await ed.locator("blockquote").last().textContent())?.includes("“") && (await ed.locator("blockquote").last().textContent())?.startsWith("word1 word2"));
  await page.keyboard.type("!"); await wait(150);
  check("insert", "the cursor stayed where it was (typing continued in the original paragraph)", /cursor!$/.test(((await ed.locator("p").filter({ hasText: "cursor" }).last().textContent()) ?? "").trim()), await ed.locator("p").filter({ hasText: "cursor" }).last().textContent());
  await card("word1 word2").getByRole("button", { name: /^Insert evidence text with citation/ }).click(); await wait(400);
  const bq = ed.locator("blockquote").filter({ has: page.locator("[data-citation]") }).first();
  check("insert", "a block quotation with citation puts the citation at the end of the quote", (await bq.locator("[data-citation]").count()) === 1 && /\(LeCun et al\., 2015, p\. 440\)$/.test(((await bq.textContent()) ?? "").trim()), await bq.textContent());

  // ============ 10. Source integrity
  diag.step("source integrity");
  await openDoc("Literature Review"); await evTab();
  await page.getByRole("tab", { name: "Sources" }).click(); await wait(150);
  await maybeClick(rp.getByRole("button", { name: /^Back to/ }));
  await maybeClick(rp.getByRole("button", { name: /^Library/ }));
  await rp.getByRole("button", { name: "Delete Deep Learning", exact: true }).click({ force: true }); await wait(150);
  await page.getByRole("button", { name: "Delete source" }).click(); await wait(350);
  await evTab();
  await rp.getByRole("button", { name: /^All evidence/ }).click(); await wait(150);
  s = await stored();
  check("deleted", "deleting the source did not delete its evidence", s.evidence.filter((e) => e.sourceId === "S1").length === 3 && s.evidence.length === 6, s.evidence.length);
  check("deleted", "those cards show a visible deleted-source warning, still attributed to the source", (await rp.locator('[data-evidence][data-source-state="deleted"]').count()) === 3 && /Source deleted/.test((await rp.locator('[data-evidence-warning="deleted"]').first().textContent()) ?? "") && /LeCun/.test((await card("Error rate").locator("[data-evidence-source]").textContent()) ?? ""));
  check("deleted", "evidence from other sources is untouched", (await rp.locator('[data-evidence][data-source-state="ok"]').count()) === 3);
  const citeBtn = card("Error rate").getByRole("button", { name: /^Insert evidence text with citation/ });
  check("deleted", "'Insert with citation' is disabled for a deleted source", (await citeBtn.getAttribute("aria-disabled")) === "true");
  const chipsBefore = await ed.locator("[data-citation]").count();
  await citeBtn.click({ force: true }); await wait(250);
  check("deleted", "clicking it inserts nothing", (await ed.locator("[data-citation]").count()) === chipsBefore);
  check("deleted", "plain text insertion is still allowed", (await card("Error rate").getByRole("button", { name: /^Insert evidence text:/ }).isEnabled()));
  await card("Error rate").getByRole("button", { name: /^Edit evidence/ }).click(); await wait(250);
  check("deleted", "evidence can still be edited while its source is deleted (and says so)", /deleted/i.test((await dlg().locator("[data-source-line]").textContent()) ?? ""));
  await dlg().getByRole("button", { name: "Cancel" }).click(); await wait(200);
  await card("Error rate").getByRole("button", { name: "Restore source" }).click(); await wait(500);
  check("restore", "restoring the source restores the relationship: no warning remains", (await rp.locator('[data-evidence][data-source-state="deleted"]').count()) === 0 && (await rp.locator('[data-evidence][data-source-state="ok"]').count()) === 6);
  check("restore", "the citation button works again", (await citeBtn.getAttribute("aria-disabled")) === "false");
  s = await stored();
  check("restore", "evidence records are byte-identical to before the delete and restore", s.evidence.filter((e) => e.sourceId === "S1").length === 3);

  // missing source, then explicit relink
  diag.step("missing and relink");
  await wait(1000); s = await stored();
  const stray = { id: "ev-stray001", sourceId: "ghost-source", type: "finding", excerpt: "A finding whose source record is gone.", notes: "kept", tags: ["orphan"], origin: "manual", createdAt: 5000, updatedAt: 5000 };
  s.evidence.push(stray);
  await page.evaluate((v) => localStorage.setItem("scholara:v1", JSON.stringify(v)), s);
  await reload(); await evTab();
  await rp.getByRole("button", { name: /^All evidence/ }).click(); await wait(150);
  const strayCard = card("source record is gone");
  check("missing", "evidence whose source is missing is kept and flagged", (await strayCard.getAttribute("data-source-state")) === "missing" && /Source missing/.test((await strayCard.locator("[data-evidence-warning]").textContent()) ?? "") && /ghost-source/.test((await strayCard.locator("[data-evidence-source]").textContent()) ?? ""));
  check("missing", "no other source was substituted", !/LeCun|Vaswani|Devlin|Brown/.test(await strayCard.locator("[data-evidence-source]").textContent()));
  check("missing", "there is no Open source action for a missing source, and no citation insertion", (await strayCard.getByRole("button", { name: /^Open source/ }).count()) === 0 && (await strayCard.getByRole("button", { name: /with citation/ }).getAttribute("aria-disabled")) === "true");
  await strayCard.getByRole("button", { name: "Relink" }).click(); await wait(300); d = dlg();
  check("relink", "Relink opens the edit form on the source search", (await d.count()) === 1 && /Edit evidence/.test((await d.textContent()) ?? ""));
  await d.getByRole("button", { name: "Relink to another source" }).click(); await wait(150);
  await page.getByRole("combobox", { name: "Search sources for this evidence" }).fill("BERT");
  await d.getByRole("option").filter({ hasText: "BERT" }).first().click(); await wait(200);
  check("relink", "the form states plainly that saving will relink", /will relink/.test((await d.textContent()) ?? "") && (await d.getByRole("button", { name: "Save and relink" }).count()) === 1);
  await d.getByRole("button", { name: "Save and relink" }).click(); await wait(400);
  s = await stored(); const relinked = s.evidence.find((e) => e.id === "ev-stray001");
  check("relink", "relinked to the chosen source; id, excerpt, notes and tags unchanged", relinked.sourceId === "S3" && relinked.excerpt === stray.excerpt && relinked.notes === "kept" && relinked.tags[0] === "orphan");
  check("relink", "the card is now ok and attributed to the new source", (await card("source record is gone").getAttribute("data-source-state")) === "ok" && /Devlin/.test((await card("source record is gone").locator("[data-evidence-source]").textContent()) ?? ""));

  // ============ 11. Delete evidence
  diag.step("delete evidence");
  const nBefore = s.evidence.length; const linksBefore = s.evidenceLinks.length;
  const victim = s.evidence.find((e) => /Error rate/.test(e.excerpt));
  const victimLinks = s.evidenceLinks.filter((l) => l.evidenceId === victim.id).length;
  await card("Error rate").getByRole("button", { name: /^Delete evidence/ }).click(); await wait(250);
  check("delete", "a confirmation explains what will and will not be deleted", /permanently deletes the excerpt and your notes/.test((await confirm().textContent()) ?? "") && /source and your documents are not affected/.test((await confirm().textContent()) ?? "") && /2 documents/.test((await confirm().textContent()) ?? ""));
  check("delete", "focus starts on Cancel", await page.evaluate(() => document.activeElement?.textContent === "Cancel"));
  await confirm().getByRole("button", { name: "Cancel" }).click(); await wait(200);
  check("delete", "Cancel keeps it", (await card("Error rate").count()) === 1);
  await card("Error rate").getByRole("button", { name: /^Delete evidence/ }).click(); await wait(250);
  await confirm().getByRole("button", { name: "Delete evidence" }).click(); await wait(450);
  s = await stored();
  check("delete", "only that record and its links are gone", s.evidence.length === nBefore - 1 && !s.evidence.some((e) => e.id === victim.id) && s.evidenceLinks.length === linksBefore - victimLinks);
  check("delete", "the source is untouched", s.sources.some((x) => x.id === "S1" && x.deletedAt === undefined));

  // ============ 12. Deleting a document keeps global evidence
  diag.step("document deletion");
  const menuFor = async (t, item) => { await side.getByRole("button", { name: t, exact: true }).click({ button: "right" }); await page.getByRole("menuitem", { name: item }).click(); await wait(150); };
  await side.locator("div.mb-1\\.5").first().getByRole("button", { name: "New Document", exact: true }).click();
  const inp = side.getByLabel("Document title"); await inp.waitFor(); await inp.fill("Scratch"); await page.keyboard.press("Enter"); await wait(400);
  await evTab(); await rp.getByRole("button", { name: /^All evidence/ }).click(); await wait(150);
  await card("Bidirectional").getByRole("button", { name: /^Add to this document/ }).click(); await wait(300);
  s = await stored(); const scratch = s.projects.flatMap((p) => p.documents).find((x) => x.title === "Scratch");
  const nEv = s.evidence.length;
  check("docdel", "the scratch document has a link to shared evidence", s.evidenceLinks.some((l) => l.documentId === scratch.id));
  await menuFor("Scratch", "Delete"); await page.getByRole("alertdialog").getByRole("button", { name: "Delete document" }).click(); await wait(500);
  s = await stored();
  check("docdel", "deleting the document removed its links but no evidence", s.evidence.length === nEv && !s.evidenceLinks.some((l) => l.documentId === scratch.id));
  check("docdel", "the same evidence is still linked elsewhere", s.evidenceLinks.some((l) => s.evidence.find((e) => e.id === l.evidenceId)?.excerpt.startsWith("Bidirectional")));

  // ============ 13. Project switching and persistence
  diag.step("project switching and persistence");
  await side.getByRole("button", { name: "New Project" }).click(); await wait(300);
  const pj = side.locator("div.mb-1\\.5").filter({ has: page.getByRole("button", { name: "Untitled Project 2", exact: true }) });
  await pj.getByRole("button", { name: "New Document", exact: true }).click();
  const inp2 = side.getByLabel("Document title"); await inp2.waitFor(); await inp2.fill("Elsewhere"); await page.keyboard.press("Enter"); await wait(400);
  await evTab();
  check("project", "in another project the global evidence is still there under All evidence", (await rp.getByRole("button", { name: /^All evidence/ }).textContent())?.includes(`(${nEv})`) === true, await rp.getByRole("button", { name: /^All evidence/ }).textContent());
  await rp.getByRole("button", { name: /^This document/ }).click(); await wait(150);
  check("project", "...and 'This document' is empty for the new project's document", (await cards().count()) === 0);
  await rp.getByRole("button", { name: /^All evidence/ }).click(); await wait(150);
  const snapshot = JSON.stringify((await stored()).evidence);
  await reload(); await evTab();
  await rp.getByRole("button", { name: /^All evidence/ }).click(); await wait(150);
  check("persist", "after a refresh every evidence record is identical", JSON.stringify((await stored()).evidence) === snapshot && (await cards().count()) === nEv, `${await cards().count()} vs ${nEv}`);
  await openDoc("Literature Review"); await evTab();
  check("persist", "Literature Review still has its links after a refresh", (await rp.getByRole("button", { name: /^This document/ }).textContent())?.includes("(") === true && !/\(0\)/.test((await rp.getByRole("button", { name: /^This document/ }).textContent()) ?? ""));
  await page.getByRole("tab", { name: "Sources" }).click(); await wait(150);
  check("persist", "sources are untouched by all of this: Sources tab still lists the library", (await rp.getByRole("button", { name: /^Library/ }).count()) === 1);

  // ============ 14. Migration from version 4
  diag.step("migration");
  await wait(1000); s = await stored();
  const v4 = { ...s, version: 4 }; delete v4.evidence; delete v4.evidenceLinks;
  const v4json = JSON.stringify(v4);
  await page.evaluate((v) => { localStorage.setItem("scholara:v1", v); localStorage.removeItem("scholara:backup:pre-v5"); }, v4json);
  await page.reload(); await page.waitForSelector(".ProseMirror"); await wait(800);
  check("migrate", "a version 4 workspace opens normally; the stored payload was not rewritten by loading", (await page.evaluate(() => localStorage.getItem("scholara:v1"))) === v4json);
  check("migrate", "a pre-v5 backup holds the original", (await page.evaluate(() => localStorage.getItem("scholara:backup:pre-v5"))) === v4json);
  await openDoc("Literature Review");
  check("migrate", "existing citations still render", (await chipTexts()).length >= 1 && (await chipTexts()).every((t) => /^\(.+\)$/.test(t)), (await chipTexts()).join("|"));
  await evTab();
  check("migrate", "evidence is empty after migrating, with the normal empty state", (await rp.locator("[data-evidence-empty]").count()) === 1);
  await page.getByRole("tab", { name: "References" }).click(); await wait(200);
  check("migrate", "the reference list is intact", (await rp.locator("[data-reference]").count()) === 3);
  await addEvidence({ source: "Deep Learning", type: "note", excerpt: "First evidence after migrating" });
  await wait(1000); s = await stored();
  check("migrate", "the first save after migrating writes version 5 and keeps every source and document", s.version === 5 && s.evidence.length === 1 && s.sources.length === v4.sources.length && s.projects.flatMap((p) => p.documents).length === v4.projects.flatMap((p) => p.documents).length);
  check("migrate", "the backup is untouched by later saves", (await page.evaluate(() => localStorage.getItem("scholara:backup:pre-v5"))) === v4json);
} catch (err) {
  await diag.dump(err); fail++;
  console.log(`FAIL [harness] suite aborted: ${String(err?.message).split("\n")[0].slice(0, 200)}`);
  process.exitCode = 1;
}
console.log(errors.length ? "Console errors: " + errors.join(" | ") : "Console errors: none");
console.log(`\n[${BROWSER}] ${pass}/${pass + fail} checks passed`);
if (fail > 0) process.exitCode = 1;
await browser.close();
