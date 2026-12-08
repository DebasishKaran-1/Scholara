import { launch, BROWSER, MOD } from "./launch.mjs";
import { attachDiagnostics } from "./diag.mjs";
const URL = "http://localhost:3000";
let pass = 0, fail = 0; const errors = []; let diag = { checked() {}, step() {}, dump: async () => {} };
const check = (tc, name, ok, detail = "") => { diag.checked(`[${tc}] ${name} => ${ok ? "PASS" : "FAIL"}`); ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"} [${tc}] ${name}${!ok && detail ? " :: " + String(detail).slice(0, 600) : ""}`); };
const { browser, page } = await launch();
diag = attachDiagnostics(page, "e2e9-references", BROWSER);
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 200)); });
page.on("pageerror", (e) => errors.push("pageerror: " + e.message.slice(0, 200)));
const side = page.locator('aside[aria-label="Navigation and documents"]');
const rp = page.locator('aside[aria-label="Research assistant"]');
const ed = page.locator(".ProseMirror");
const wait = (ms) => page.waitForTimeout(ms);
const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem("scholara:v1") ?? "null"));
const openDoc = async (t) => { await side.getByRole("button", { name: t, exact: true }).click(); await wait(350); };
const refTab = async () => { await page.getByRole("tab", { name: "References" }).click(); await wait(200); };
const refIds = () => rp.locator("[data-reference]").evaluateAll((els) => els.map((e) => e.getAttribute("data-reference")));
const refTexts = () => rp.locator("[data-reference] p.font-serif").allTextContents();
const countText = async () => ((await rp.locator("[data-references-count]").textContent()) ?? "").trim();
const maybeClick = async (loc) => { if (await loc.count()) { await loc.first().click(); await wait(150); } };
const focusEnd = async () => { await ed.click({ position: { x: 5, y: 5 } }); await page.keyboard.press(`${MOD}+ArrowDown`); };
const card = () => page.locator("[data-citation-card]");
const chip = (n = 0) => ed.locator("[data-citation]").nth(n);
const freshStart = async () => { await wait(1300); await page.evaluate(() => localStorage.clear()); await page.reload(); await page.waitForSelector(".ProseMirror"); await wait(700); };
const reload = async () => { await wait(1100); await page.reload(); await page.waitForSelector(".ProseMirror"); await wait(700); };
const cite = async (search) => {
  await page.getByRole("button", { name: "Cite" }).click(); await wait(150);
  await page.getByRole("combobox", { name: "Search sources to cite" }).fill(search); await page.keyboard.press("Enter"); await wait(350);
};
const addSource = async ({ title, authors = [], year = "", type }) => {
  await page.getByRole("tab", { name: "Sources" }).click(); await wait(150);
  await maybeClick(rp.getByRole("button", { name: /^Back to/ }));
  await rp.getByRole("button", { name: "Add source" }).click(); await wait(200);
  const d = page.getByRole("dialog", { name: "Add source" });
  await d.getByLabel("Title").fill(title);
  if (type) await d.getByLabel("Type").selectOption(type);
  for (let i = 0; i < authors.length; i++) {
    if (i > 0) await d.getByRole("button", { name: "Add author" }).click();
    await d.getByLabel(`Author ${i + 1} given name`).fill(authors[i][0]);
    await d.getByLabel(`Author ${i + 1} family name`).fill(authors[i][1]);
  }
  await d.getByLabel("Year").fill(year);
  await d.getByRole("button", { name: /^Add (source|anyway)$/ }).click(); await wait(300);
  await maybeClick(rp.getByRole("button", { name: /^Back to/ }));
};
/** Records every clipboard write while still performing it. */
const spyClipboard = () => page.evaluate(() => {
  window.__clip = [];
  const c = navigator.clipboard;
  const w = c.write.bind(c), wt = c.writeText.bind(c);
  c.write = async (items) => { for (const it of items) for (const t of it.types) window.__clip.push({ type: t, text: await (await it.getType(t)).text() }); return w(items); };
  c.writeText = async (t) => { window.__clip.push({ type: "text/plain", text: t }); return wt(t); };
});
const clipPlain = () => page.evaluate(() => (window.__clip ?? []).filter((x) => x.type === "text/plain").map((x) => x.text).pop() ?? null);
const clipHtml = () => page.evaluate(() => (window.__clip ?? []).filter((x) => x.type === "text/html").map((x) => x.text).pop() ?? null);

try {
  await page.goto(URL); await page.waitForSelector(".ProseMirror"); await freshStart();

  // ============ 1. Tab and list for the seeded Literature Review
  diag.step("seed list");
  check("tab", "a References tab exists next to Outline, Sources, Evidence and AI Chat", (await page.getByRole("tab").allTextContents()).map((t) => t.trim()).join("|") === "Outline|Sources|Evidence|References|AI Chat", (await page.getByRole("tab").allTextContents()).join("|"));
  await refTab();
  check("tab", "References is selected and shows its panel", (await page.getByRole("tab", { name: "References" }).getAttribute("aria-selected")) === "true" && (await rp.locator("[data-references]").count()) === 1);
  check("list", "count: 3 cited sources (S4 is attached to the document but never cited, so it is excluded)", (await countText()) === "3 cited sources · APA 7", await countText());
  const ids = await refIds();
  check("list", "each cited source appears exactly once (S1 is cited twice in the text)", ids.length === 3 && new Set(ids).size === 3 && !ids.includes("S4"), ids.join(","));
  check("list", "APA order by first author's family name: Devlin, LeCun, Vaswani", ids.join(",") === "S3,S1,S2", ids.join(","));
  const texts = await refTexts();
  check("format", "journal article: authors, year, title, journal, volume(issue), pages, DOI link", /^LeCun, Y\., Bengio, Y\., & Hinton, G\. \(2015\)\. Deep Learning\./.test(texts[1]) && /https:\/\/doi\.org\/10\.1038\/nature14539$/.test(texts[1]), texts[1]);
  check("format", "conference paper: In <proceedings> with initials", /^Vaswani, A\./.test(texts[2]) && /\(2017\)\. Attention Is All You Need\./.test(texts[2]), texts[2]);
  check("format", "italic runs are real <i> elements", (await rp.locator("[data-reference] i").count()) >= 1);
  check("format", "hanging indent style on each entry", (await rp.locator("[data-reference] p.font-serif").first().evaluate((e) => getComputedStyle(e).textIndent)).startsWith("-"));
  for (const name of ["Outline", "Sources", "AI Chat"]) { await page.getByRole("tab", { name }).click(); await wait(150); }
  check("tab", "Outline, Sources and AI Chat still open", (await page.getByRole("tab", { name: "AI Chat" }).getAttribute("aria-selected")) === "true");
  await refTab();

  // ============ 2. Document switching, empty state, copy of nothing
  diag.step("switching and empty");
  await openDoc("Results & Discussion");
  check("switch", "a document with no citations shows the empty state", (await rp.locator("[data-references-empty]").count()) === 1 && (await countText()) === "No cited sources");
  await rp.getByRole("button", { name: "Copy references" }).click({ force: true }); await wait(200);
  check("copy", "copying an empty list says so and does not claim success", /Nothing to copy/.test((await rp.locator("[data-copy-feedback]").textContent()) ?? "") && (await rp.locator('[data-copy-feedback="ok"]').count()) === 0);
  await openDoc("Literature Review");
  check("switch", "switching back shows the 3 references again", (await refIds()).join(",") === "S3,S1,S2");

  // ============ 3. Copy
  diag.step("copy");
  await spyClipboard();
  await rp.getByRole("button", { name: "Copy references" }).click(); await wait(400);
  const plain = await clipPlain();
  check("copy", "success is announced", /Copied 3 references/.test((await rp.locator('[data-copy-feedback="ok"]').textContent().catch(() => "")) ?? ""));
  check("copy", "plain text has 3 paragraphs separated by blank lines, in APA order, no line breaks inside", plain !== null && plain.split("\n\n").length === 3 && plain.split("\n\n").every((p) => !p.includes("\n")) && plain.startsWith("Devlin, J.") && plain.split("\n\n")[1].startsWith("LeCun, Y."), plain);
  check("copy", "plain text matches what is on screen", plain === (await refTexts()).join("\n\n"));
  const html = await clipHtml();
  check("copy", "rich text keeps italics and a hanging indent", html !== null && /<i>/.test(html) && /text-indent:-0\.5in/.test(html), html);
  if (BROWSER === "chrome") check("copy", "the real system clipboard holds the plain text", (await page.evaluate(() => navigator.clipboard.readText())) === plain);
  await page.evaluate(() => { const c = navigator.clipboard; c.write = () => Promise.reject(new Error("blocked")); c.writeText = () => Promise.reject(new Error("blocked")); });
  await rp.getByRole("button", { name: "Copy references" }).click(); await wait(300);
  const fb = await rp.locator("[data-copy-feedback]").textContent();
  check("copy", "when the clipboard is blocked the failure is shown, not reported as success", /Could not copy/.test(fb ?? "") && (await rp.locator('[data-copy-feedback="ok"]').count()) === 0, fb);

  // ============ 4. Citation changes update the list
  diag.step("citation changes");
  await openDoc("Results & Discussion");
  await focusEnd(); await page.keyboard.type("Results show "); await cite("Deep Learning");
  check("live", "inserting a citation adds its reference", (await refIds()).join(",") === "S1" && (await countText()) === "1 cited source · APA 7", await countText());
  await page.keyboard.type(" and again "); await cite("Deep Learning");
  check("live", "citing the same source again does not duplicate it", (await refIds()).join(",") === "S1");
  await page.keyboard.type(" plus "); await cite("Attention");
  check("live", "a second source is added in APA order", (await refIds()).join(",") === "S1,S2");
  // multi-source citation
  await page.keyboard.type(" and "); await page.getByRole("button", { name: "Cite" }).click(); await wait(150);
  await page.getByRole("combobox", { name: "Search sources to cite" }).fill("Language Models");
  await page.getByRole("option").filter({ hasText: "Language Models" }).first().click();
  await page.getByRole("combobox", { name: "Search sources to cite" }).fill("BERT");
  await page.getByRole("option").filter({ hasText: "BERT" }).first().click();
  await page.getByRole("dialog", { name: "Insert citation" }).getByRole("button", { name: /^Insert/ }).click(); await wait(400);
  check("live", "a multi-source citation contributes each of its sources", (await refIds()).join(",") === "S4,S3,S1,S2", (await refIds()).join(","));
  let s = await stored();
  // remove every citation: attachments remain, the list empties
  const nChips = await ed.locator("[data-citation]").count();
  for (let k = 0; k < nChips; k++) {
    await ed.locator("[data-citation]").first().click(); await wait(200); await page.keyboard.press("Escape"); await wait(150); await page.keyboard.press("Backspace"); await wait(200);
  }
  check("live", "removing every citation empties the list", (await ed.locator("[data-citation]").count()) === 0 && (await refIds()).length === 0 && (await rp.locator("[data-references-empty]").count()) === 1, `${await ed.locator("[data-citation]").count()} chips, ${(await refIds()).join(",")}`);
  await wait(1000); s = await stored();
  const resDoc = s.projects.flatMap((p) => p.documents).find((d) => d.title === "Results & Discussion");
  const attachedToResults = s.attachments.filter((a) => a.documentId === resDoc.id).map((a) => a.sourceId).sort();
  check("uncited", "sources stay attached to the document after their citations are removed...", ["S1", "S2", "S3", "S4"].every((x) => attachedToResults.includes(x)), attachedToResults.join(","));
  check("uncited", "...but attached-and-uncited sources are not in the reference list", (await refIds()).length === 0);

  // ============ 5. Source metadata edits, incomplete-record warnings
  diag.step("metadata");
  await addSource({ title: "Plain study", authors: [["Ada", "Lovelace"]], year: "2001", type: "journal-article" });
  await focusEnd(); await page.keyboard.type("See "); await cite("Plain study");
  await refTab();
  check("meta", "the new source appears", (await refTexts())[0] === "Lovelace, A. (2001). Plain study.", (await refTexts()).join("|"));
  const warn = (await rp.locator('[data-reference-warning="missing"]').first().textContent()) ?? "";
  check("meta", "an incomplete record shows what is missing, and nothing is invented", /Missing: journal name, volume, pages, DOI or URL/.test(warn), warn);
  await rp.getByRole("button", { name: "Edit source" }).first().click(); await wait(250);
  let d = page.getByRole("dialog", { name: "Edit source" });
  await d.getByLabel("Year").fill("2003"); await d.getByLabel("DOI").fill("10.1000/Plain.1");
  await d.getByRole("button", { name: /^Save/ }).click(); await wait(400);
  const t0 = (await refTexts())[0];
  check("meta", "editing the source updates the reference (year and DOI link, lower-cased DOI)", t0 === "Lovelace, A. (2003). Plain study. https://doi.org/10.1000/plain.1", t0);
  check("meta", "the DOI warning went away", !/DOI or URL/.test((await rp.locator('[data-reference-warning="missing"]').first().textContent()) ?? ""));
  await page.getByRole("tab", { name: "Sources" }).click(); await wait(150);
  await maybeClick(rp.getByRole("button", { name: /^Library/ }));
  await rp.locator('button[id^="source-open-"], li > button').filter({ hasText: "Plain study" }).first().click(); await wait(200);
  await rp.getByRole("button", { name: "Edit" }).click(); await wait(250); d = page.getByRole("dialog", { name: "Edit source" });
  await d.getByRole("button", { name: "Add author" }).click();
  await d.getByLabel("Author 2 given name").fill("Charles"); await d.getByLabel("Author 2 family name").fill("Babbage");
  await d.getByRole("button", { name: /^Save/ }).click(); await wait(400);
  await refTab();
  check("meta", "adding an author is reflected with an ampersand", /^Lovelace, A\., & Babbage, C\. \(2003\)/.test((await refTexts())[0]), (await refTexts())[0]);

  // same author + year labelling
  await addSource({ title: "Another plain study", authors: [["Ada", "Lovelace"], ["Charles", "Babbage"]], year: "2003", type: "journal-article" });
  await focusEnd(); await page.keyboard.type(" and "); await cite("Another plain");
  await refTab();
  const lt = await refTexts();
  check("order", "two works by the same authors in the same year: title order, labelled 2003a and 2003b", lt.length === 2 && /\(2003a\)\. Another plain study/.test(lt[0]) && /\(2003b\)\. Plain study/.test(lt[1]), lt.join("|"));
  check("order", "the label is explained to the user", (await rp.locator('[data-reference-warning="note"]').count()) === 2);

  // ============ 6. Delete and restore
  diag.step("delete and restore");
  await openDoc("Literature Review");
  await page.getByRole("tab", { name: "Sources" }).click(); await wait(150);
  await maybeClick(rp.getByRole("button", { name: "Back to library" }));
  await maybeClick(rp.getByRole("button", { name: /^Library/ }));
  await rp.getByRole("button", { name: "Delete Attention Is All You Need" }).click({ force: true }); await wait(150);
  await page.getByRole("button", { name: "Delete source" }).click(); await wait(350);
  await refTab();
  check("deleted", "a deleted but still-cited source stays in the list, flagged", (await refIds()).join(",") === "S3,S1,S2" && (await rp.locator('[data-reference="S2"][data-deleted]').count()) === 1 && /Deleted source, still cited/.test((await rp.locator('[data-reference="S2"]').textContent()) ?? ""));
  await rp.locator('[data-reference="S2"]').getByRole("button", { name: "Restore" }).click(); await wait(400);
  check("deleted", "restoring clears the flag", (await rp.locator('[data-reference="S2"][data-deleted]').count()) === 0 && (await refIds()).length === 3);

  // ============ 7. Relink a missing source
  diag.step("relink");
  await wait(1000); s = await stored();
  const intro = s.projects.flatMap((p) => p.documents).find((x) => x.title === "Introduction");
  intro.content += '<p>Legacy claim <span data-citation="ghost" data-label="Turing 1950">(Turing 1950)</span>.</p>';
  await page.evaluate((v) => localStorage.setItem("scholara:v1", JSON.stringify(v)), s);
  await reload();
  await openDoc("Introduction"); await refTab();
  check("relink", "a citation whose source is gone is reported, with no invented reference", (await rp.locator("[data-references-unresolved]").count()) === 1 && !(await refIds()).includes("ghost"));
  await ed.locator('[data-citation="ghost"]').scrollIntoViewIfNeeded(); await wait(250);
  await ed.locator('[data-citation="ghost"]').click(); await wait(250);
  await card().getByRole("button", { name: "Relink to a source" }).click(); await wait(150);
  await page.getByRole("combobox", { name: "Search sources to relink to" }).fill("Deep Learning"); await wait(100);
  await page.getByRole("option").filter({ hasText: "Deep Learning" }).first().click();
  await card().getByRole("button", { name: "Relink", exact: true }).click(); await wait(400);
  check("relink", "relinking turns the unresolved warning into a real reference", (await rp.locator("[data-references-unresolved]").count()) === 0 && (await refIds()).includes("S1"), (await refIds()).join(","));

  // ============ 8. Persistence
  diag.step("persistence");
  const before = (await refTexts()).join("|"), beforeIds = (await refIds()).join(",");
  await reload();
  await openDoc("Introduction"); await refTab();
  check("persist", "after a refresh the list is identical (it is derived, not stored)", (await refTexts()).join("|") === before && (await refIds()).join(",") === beforeIds, (await refTexts()).join("|"));
  s = await stored();
  check("persist", "no bibliography copy is stored", !JSON.stringify(s).includes("referenceList") && !/"references"/.test(JSON.stringify(Object.keys(s))));
  await openDoc("Literature Review");
  check("persist", "Literature Review still lists its 3 references after refresh", (await refIds()).join(",") === "S3,S1,S2", (await refIds()).join(","));
} catch (err) {
  await diag.dump(err); fail++;
  console.log(`FAIL [harness] suite aborted: ${String(err?.message).split("\n")[0].slice(0, 200)}`);
  process.exitCode = 1;
}
console.log(errors.length ? "Console errors: " + errors.join(" | ") : "Console errors: none");
console.log(`\n[${BROWSER}] ${pass}/${pass + fail} checks passed`);
if (fail > 0) process.exitCode = 1;
await browser.close();
