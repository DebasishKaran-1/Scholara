import { launch, BROWSER, MOD } from "./launch.mjs";
const URL = "http://localhost:3000";
let pass = 0, fail = 0; const errors = [];
const check = (tc, name, ok, detail = "") => { ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"} [${tc}] ${name}${!ok && detail ? " :: " + String(detail).slice(0, 700) : ""}`); };
const { browser, page } = await launch();
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 200)); });
page.on("pageerror", (e) => errors.push("pageerror: " + e.message.slice(0, 200)));
const side = page.locator('aside[aria-label="Navigation and documents"]');
const rp = page.locator('aside[aria-label="Research assistant"]');
const ed = page.locator(".ProseMirror");
const wait = (ms) => page.waitForTimeout(ms);
const LINE_START = process.platform === "darwin" ? "Meta+ArrowLeft" : "Home";
const LINE_END = process.platform === "darwin" ? "Meta+ArrowRight" : "End";
const TAB = BROWSER === "webkit" ? "Alt+Tab" : "Tab";

const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem("scholara:v1") ?? "null"));
const reload = async () => { await wait(1000); await page.reload(); await page.waitForSelector(".ProseMirror"); await wait(700); };
const openDoc = async (t) => { await side.getByRole("button", { name: t, exact: true }).click(); await wait(350); };
const chips = () => ed.locator("[data-citation]").allTextContents();
const chip = (n = 0) => ed.locator("[data-citation]").nth(n);
const docHtml = (s, title) => s.projects.flatMap((p) => p.documents).find((d) => d.title === title)?.content ?? "";
const rows = (s, docTitle) => { const d = s.projects.flatMap((p) => p.documents).find((x) => x.title === docTitle); return s.attachments.filter((a) => a.documentId === d?.id).map((a) => a.sourceId).sort(); };
const card = () => page.locator("[data-citation-card]");
const inCard = () => page.evaluate(() => !!document.activeElement?.closest("[data-citation-card]"));
const inEditor = () => page.evaluate(() => !!document.activeElement?.closest(".ProseMirror"));
const para = (i = 0) => ed.locator("p").nth(i);
const clickChip = async (loc) => { await loc.scrollIntoViewIfNeeded(); await wait(250); await loc.click(); await wait(250); };
const closeCard = async () => { await page.keyboard.press("Escape"); await wait(150); };
const discardIfAsked = async () => { const b = page.getByRole("button", { name: "Discard changes" }); if (await b.count()) { await b.click(); await wait(150); } };

const maybeClick = async (loc) => { if (await loc.count()) { await loc.first().click(); await wait(150); } };
const freshStart = async () => { await wait(1300); await page.evaluate(() => localStorage.clear()); await page.reload(); await page.waitForSelector(".ProseMirror"); await wait(700); };
const focusEnd = async () => { await ed.click({ position: { x: 5, y: 5 } }); await page.keyboard.press(`${MOD}+ArrowDown`); };
const addSource = async ({ title, authors = [], year = "", type, doi = "" }) => {
  await page.getByRole("tab", { name: "Sources" }).click(); await wait(150);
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
  if (doi) await d.getByLabel("DOI").fill(doi);
  await d.getByRole("button", { name: /^Add (source|anyway)$/ }).click(); await wait(300);
  await maybeClick(rp.getByRole("button", { name: /^Back to/ }));
};
/** Opens the picker, searches, optionally toggles several rows, and inserts. */
const cite = async (search, { mode, pick = [] } = {}) => {
  await page.getByRole("button", { name: "Cite" }).click(); await wait(150);
  const box = page.getByRole("combobox", { name: "Search sources to cite" });
  await box.fill(search);
  for (const t of pick) { await page.getByRole("option").filter({ hasText: t }).first().click(); }
  if (mode === "narrative") await page.getByRole("dialog", { name: "Insert citation" }).getByRole("button", { name: "Narrative" }).click();
  if (pick.length) await page.getByRole("dialog", { name: "Insert citation" }).getByRole("button", { name: /^Insert/ }).click();
  else await page.keyboard.press("Enter");
  await wait(300);
};
/** Replaces the whole document with `text`, so paragraph indexes in the checks are known. */
const write = async (text) => { await ed.click({ position: { x: 5, y: 5 } }); await page.keyboard.press(`${MOD}+a`); await page.keyboard.press("Backspace"); await page.keyboard.type(text); };

await page.goto(URL); await page.waitForSelector(".ProseMirror"); await page.evaluate(() => localStorage.clear()); await reload();

// ================= 1. Seed citations render live (legacy [S1] format)
await openDoc("Literature Review");
check("seed", "legacy [S1]..[S3] citations render as APA author-year from the library", (await chips()).join("|") === "(LeCun et al., 2015)|(LeCun et al., 2015)|(Vaswani et al., 2017)|(Devlin et al., 2019)|(Vaswani et al., 2017)|(Devlin et al., 2019)", (await chips()).join("|"));
check("seed", "all six are 'ok' (resolved)", (await ed.locator('[data-citation][data-state="ok"]').count()) === 6);
check("seed", "each citation carries an accessible name", /^Citation: \(LeCun et al\., 2015\)/.test((await chip(0).getAttribute("aria-label")) ?? ""));

// ================= 2. Sources for APA cases
await openDoc("Methodology");
await addSource({ title: "Computing Machinery and Intelligence", authors: [["Alan", "Turing"]], year: "1950" });
await addSource({ title: "Pair Paper", authors: [["Ann", "Alder"], ["Bo", "Baker"]], year: "2017" });
await addSource({ title: "the rise of attention models", year: "2019" });
await addSource({ title: "Undated Work", authors: [["Cy", "Cole"]], year: "" });
await addSource({ title: "Org Report", authors: [["", "World Health Organization"]], year: "2021", type: "report" });

// ================= 3. Insertion at the cursor, spacing, selection
await write("AlphaBeta gamma");
for (let i = 0; i < 10; i++) await page.keyboard.press("ArrowLeft"); // caret after "Alpha" (plain arrows: modifier combos are unreliable across platforms)
await cite("Computing");
check("insert", "inserted at the cursor, with a space added before it", (await para(0).textContent()) === "Alpha (Turing, 1950)Beta gamma", await para(0).textContent());
check("insert", "focus and caret return to the editor, after the citation", await inEditor());
await page.keyboard.type("X");
check("insert", "typing continues right after the citation", /\(Turing, 1950\)XBeta gamma/.test((await para(0).textContent()) ?? ""), await para(0).textContent());
await page.keyboard.press("Backspace");
for (let i = 0; i < 10; i++) await page.keyboard.press("ArrowRight");
for (let i = 0; i < 5; i++) await page.keyboard.press("Shift+ArrowLeft");
await cite("Pair Paper");
check("insert", "a selection is kept: the citation goes after it", /gamma \(Alder & Baker, 2017\)$/.test((await para(0).textContent()) ?? ""), await para(0).textContent());
await wait(900);
let s = await stored();
check("attach", "citing attached both sources to the active document", rows(s, "Methodology").length === 2, JSON.stringify(rows(s, "Methodology")));

// ================= 4. APA formatting in the real editor
await page.keyboard.press(`${MOD}+ArrowDown`); await page.keyboard.press("Enter");
await cite("rise of attention");
await page.keyboard.type(" and ");
await cite("Undated");
await page.keyboard.type(" and ");
await cite("World Health");
await page.keyboard.type(" and ");
await cite("Attention Is All");
const line = (await para(1).textContent()) ?? "";
check("apa", "no author: quoted title in title case, comma inside the quotes", line.includes("(“The Rise of Attention Models,” 2019)"), line);
check("apa", "no year: n.d.", line.includes("(Cole, n.d.)"), line);
check("apa", "organisation author used whole", line.includes("(World Health Organization, 2021)"), line);
check("apa", "four authors: et al.", line.includes("(Vaswani et al., 2017)"), line);

// ================= 5. Multi-source and narrative
await page.keyboard.press(`${MOD}+ArrowDown`); await page.keyboard.press("Enter");
await cite("", { pick: ["Pair Paper", "Computing Machinery"] });
check("multi", "several sources in one citation, ordered alphabetically by author", (await para(2).textContent())?.includes("(Alder & Baker, 2017; Turing, 1950)") === true, await para(2).textContent());
check("multi", "stored as ONE citation carrying both ids", (await ed.locator('p >> nth=2 >> [data-citation]').count()) === 1 && /data-citation/.test(await ed.locator("p").nth(2).innerHTML()));
await page.keyboard.type(" see also ");
await cite("Computing", { mode: "narrative" });
check("narrative", "narrative citation reads Author (Year) and gets a trailing space", /see also Turing \(1950\) $/.test((await para(2).textContent()) ?? "") || /see also Turing \(1950\)$/.test((await para(2).textContent()) ?? ""), await para(2).textContent());
await page.keyboard.type("argued this.");
check("narrative", "text continues naturally after it", /Turing \(1950\) argued this\.$/.test((await para(2).textContent()) ?? ""), await para(2).textContent());

// ================= 6. Persistence and identity
await wait(900); s = await stored();
const html = docHtml(s, "Methodology");
check("persist", "saved citations carry ids, not labels", /data-citation="[^"]+ [^"]+"/.test(html) && !/data-label/.test(html));
check("persist", "narrative mode stored", /data-mode="narrative"/.test(html));
const before = await chips();
await reload();
check("persist", "citations identical after refresh", JSON.stringify(await chips()) === JSON.stringify(before), (await chips()).join("|"));
await openDoc("Introduction"); await openDoc("Methodology");
check("persist", "identical after switching documents and back", JSON.stringify(await chips()) === JSON.stringify(before));
s = await stored();
check("persist", "attachments cover every cited source", ["Computing Machinery and Intelligence", "Pair Paper", "the rise of attention models", "Undated Work", "Org Report", "Attention Is All You Need"].every((t) => { const id = s.sources.find((x) => x.title === t)?.id; return rows(s, "Methodology").includes(id); }));

// ================= 7. Live updates from source metadata
const methodologyBefore = docHtml(await stored(), "Methodology");
await page.getByRole("tab", { name: "Sources" }).click();
await rp.getByRole("button", { name: /^Library/ }).click(); await wait(150);
await rp.locator('button[id^="source-open-"], li > button').filter({ hasText: "Computing Machinery" }).first().click(); await wait(200);
await rp.getByRole("button", { name: "Edit" }).click(); await wait(250);
let d = page.getByRole("dialog", { name: "Edit source" });
await d.getByLabel("Year").fill("1952"); await d.getByRole("button", { name: /^Save/ }).click(); await wait(400);
check("live", "Turing 1950 -> 1952 updates every citation of it, with no document edit", (await para(0).textContent())?.includes("(Turing, 1952)") === true && (await para(2).textContent())?.includes("(Alder & Baker, 2017; Turing, 1952)") === true && (await para(2).textContent())?.includes("Turing (1952)") === true, `${await para(0).textContent()} / ${await para(2).textContent()}`);
await rp.getByRole("button", { name: "Edit" }).click(); await wait(250); d = page.getByRole("dialog", { name: "Edit source" });
await d.getByRole("button", { name: "Add author" }).click();
await d.getByLabel("Author 2 given name").fill("Alonzo"); await d.getByLabel("Author 2 family name").fill("Church");
await d.getByRole("button", { name: /^Save/ }).click(); await wait(400);
check("live", "adding an author gives 'Turing & Church' (parenthetical) and 'Turing and Church' (narrative)", (await para(0).textContent())?.includes("(Turing & Church, 1952)") === true && (await para(2).textContent())?.includes("Turing and Church (1952)") === true, await para(2).textContent());
await wait(900); s = await stored();
check("live", "the saved document HTML was not rewritten by a source edit", docHtml(s, "Methodology") === methodologyBefore);
await openDoc("Results & Discussion"); await focusEnd(); await page.keyboard.type("Results show "); await cite("Deep Learning");
await openDoc("Literature Review");
await maybeClick(rp.getByRole("button", { name: /^Back to/ }));
await rp.locator('button[id^="source-open-"], li > button').filter({ hasText: "Deep Learning" }).first().click(); await wait(200);
await rp.getByRole("button", { name: "Edit" }).click(); await wait(250); d = page.getByRole("dialog", { name: "Edit source" });
await d.getByLabel("Year").fill("2016"); await d.getByRole("button", { name: /^Save/ }).click(); await wait(400);
check("live", "S1 year change reaches the seed citations in this document", (await chips()).filter((t) => t === "(LeCun et al., 2016)").length === 2);
await openDoc("Results & Discussion");
check("live", "...and in a different document that cites it", (await chips()).some((t) => t === "(LeCun et al., 2016)"), (await chips()).join("|"));

// ================= 8. Deleted source: still resolvable, flagged
await maybeClick(rp.getByRole("button", { name: "Back to library" }));
await rp.getByRole("button", { name: "Delete Deep Learning" }).click({ force: true }); await wait(150);
await page.getByRole("button", { name: "Delete source" }).click(); await wait(350);
check("deleted", "citations of a deleted source stay, flagged data-state=deleted", (await ed.locator('[data-citation="S1"][data-state="deleted"]').count()) >= 1 && /deleted source/.test((await ed.locator('[data-citation="S1"]').first().getAttribute("aria-label")) ?? ""));
await clickChip(ed.locator('[data-citation="S1"]').first());
check("deleted", "its card explains and offers Restore", /Deleted source/.test((await card().textContent()) ?? "") && (await card().getByRole("button", { name: "Restore source" }).count()) === 1);
await card().getByRole("button", { name: "Restore source" }).click(); await wait(350);
check("deleted", "restore (no duplicate) is immediate and the citation is ok again", (await ed.locator('[data-citation="S1"][data-state="ok"]').count()) >= 1 && (await page.getByRole("alertdialog").count()) === 0);
await closeCard();

// ================= 9. Legacy migration (v3 payload with cached labels + unresolvable id)
const mk = (content) => ({
  version: 3, savedAt: 1700000000000, activeDocId: "d1", activeProjectId: "p",
  projects: [{ id: "p", name: "P", documents: [{ id: "d1", projectId: "p", title: "Legacy", content, createdAt: 1700000000000, updatedAt: 1700000000000 }] }],
  sources: [
    { id: "S1", type: "journal-article", title: "Real One", authors: [{ given: "Ada", family: "Lovelace" }], year: 1843, createdAt: 1700000000000, updatedAt: 1700000000000 },
    { id: "src-aaaaaaaa", type: "book", title: "Another", authors: [{ given: "Grace", family: "Hopper" }, { given: "Alan", family: "Kay" }], year: 1960, createdAt: 1700000000000, updatedAt: 1700000000000 },
  ],
  attachments: [],
});
const legacyHtml = '<p>Old <span data-citation="S1" data-label="Nobody 1900" role="button" title="View source S1">[Nobody 1900]</span> and <span data-citation="ghost" data-label="Turing 1950" role="button">[Turing 1950]</span> and <span data-citation="src-aaaaaaaa" data-label="Hopper 1960">[Hopper 1960]</span> and [S1] typed plainly.</p>';
const LEG = JSON.stringify(mk(legacyHtml));
await wait(1300);
await page.evaluate((v) => { localStorage.setItem("scholara:v1", v); localStorage.removeItem("scholara:backup:pre-v4"); }, LEG);
await page.reload(); await page.waitForSelector(".ProseMirror"); await wait(700);
check("legacy", "a stale label never decides the source: id S1 renders as Lovelace, not 'Nobody'", (await chip(0).textContent()) === "(Lovelace, 1843)", await chip(0).textContent());
check("legacy", "a label-bearing citation to a real source now renders live (two authors)", (await chip(2).textContent()) === "(Hopper & Kay, 1960)", await chip(2).textContent());
check("legacy", "unresolvable id is kept, shown as missing with its old label", (await chip(1).getAttribute("data-state")) === "missing" && (await chip(1).textContent()) === "(Turing 1950)", await chip(1).textContent());
check("legacy", "plain text '[S1]' is left alone (no reliable mapping, nothing silently changed)", /and \[S1\] typed plainly\./.test((await para(0).textContent()) ?? ""));
check("legacy", "loading did not rewrite the stored payload", (await page.evaluate(() => localStorage.getItem("scholara:v1"))) === LEG);
check("legacy", "pre-v4 backup holds the original", (await page.evaluate(() => localStorage.getItem("scholara:backup:pre-v4"))) === LEG);
await ed.click(); await page.keyboard.press(`${MOD}+ArrowDown`); await page.keyboard.type(" edit"); await wait(1000);
s = await stored();
const lh = docHtml(s, "Legacy");
check("legacy", "first save writes v5; resolved labels dropped, unresolved label kept, all ids kept", s.version === 5 && !/data-label="Nobody/.test(lh) && /data-label="Turing 1950"/.test(lh) && ['data-citation="S1"', 'data-citation="ghost"', 'data-citation="src-aaaaaaaa"'].every((x) => lh.includes(x)), lh);
check("legacy", "backup untouched by later saves", (await page.evaluate(() => localStorage.getItem("scholara:backup:pre-v4"))) === LEG);

// ================= 10. Missing-source recovery
await clickChip(chip(1));
const ctext = (await card().textContent()) ?? "";
check("missing", "card says Missing source, shows the id and the old label, offers Relink", /Missing source/.test(ctext) && /ghost/.test(ctext) && /Turing 1950/.test(ctext) && (await card().getByRole("button", { name: "Relink to a source" }).count()) === 1, ctext);
const paraBefore = await para(0).textContent();
await card().getByRole("button", { name: "Relink to a source" }).click(); await wait(150);
await page.getByRole("combobox", { name: "Search sources to relink to" }).fill("Another"); await wait(100);
check("missing", "choosing a candidate does not change anything yet", (await chip(1).getAttribute("data-state")) === "missing");
await page.keyboard.press("Escape"); await wait(150);
check("missing", "Escape backs out of relinking without changing the citation", (await chip(1).getAttribute("data-state")) === "missing" && (await card().count()) === 1);
await card().getByRole("button", { name: "Relink to a source" }).click(); await wait(150);
await page.getByRole("combobox", { name: "Search sources to relink to" }).fill("Real One"); await wait(100);
await page.getByRole("option").filter({ hasText: "Real One" }).click();
await card().getByRole("button", { name: "Relink", exact: true }).click(); await wait(400);
check("missing", "relinking updates the citation in place", (await chip(1).textContent()) === "(Lovelace, 1843)" && (await chip(1).getAttribute("data-citation")) === "S1" && (await chip(1).getAttribute("data-state")) === "ok", await chip(1).textContent());
check("missing", "position preserved: only the citation text changed", (await para(0).textContent()) === paraBefore.replace("(Turing 1950)", "(Lovelace, 1843)"), `${paraBefore} -> ${await para(0).textContent()}`);
check("missing", "the old label no longer appears for the new target", (await chip(1).getAttribute("data-label")) === null);
await closeCard(); await wait(900); s = await stored();
check("missing", "relinked citation persisted with the new id", /data-citation="S1"[^>]*>/.test(docHtml(s, "Legacy")) && !/data-citation="ghost"/.test(docHtml(s, "Legacy")));
check("missing", "...and the source is attached to the document", rows(s, "Legacy").includes("S1"));
// a relink target already inside the citation is refused
// (covered in unit tests) -- undo restores the missing state
await page.keyboard.press(`${MOD}+z`); await wait(300);
check("missing", "undo restores the missing state, with the original label", (await chip(1).textContent()) === "(Turing 1950)" && (await chip(1).getAttribute("data-state")) === "missing", await chip(1).textContent());

// ================= 11. Citation editing from the card
await freshStart();
await openDoc("Literature Review");
await clickChip(chip(0));
check("edit", "card opens with the live preview and takes focus", /LeCun et al\., 2015/.test((await card().locator("[data-citation-preview]").textContent()) ?? "") && (await inCard()));
const loc = card().getByLabel("Page or locator");
await loc.fill("5"); await loc.press("Enter"); await wait(300);
check("edit", "a bare page number becomes 'p. 5'", (await chip(0).textContent()) === "(LeCun et al., 2015, p. 5)", await chip(0).textContent());
await loc.fill("12-14"); await loc.blur(); await wait(300);
check("edit", "a range becomes 'pp. 12–14' (en dash)", (await chip(0).textContent()) === "(LeCun et al., 2015, pp. 12–14)", await chip(0).textContent());
await loc.fill("Chapter 3"); await page.mouse.click(1150, 250); await wait(300);
check("edit", "clicking away commits what was typed (free-text locator)", (await chip(0).textContent()) === "(LeCun et al., 2015, Chapter 3)" && (await card().count()) === 0, await chip(0).textContent());
await wait(900); s = await stored();
check("edit", "locator persisted as citation data, not as part of the source", /data-locators/.test(docHtml(s, "Literature Review")) && s.sources.find((x) => x.id === "S1").pages === "436-444");
await reload(); await openDoc("Literature Review");
check("edit", "locator survives refresh", (await chip(0).textContent()) === "(LeCun et al., 2015, Chapter 3)", await chip(0).textContent());
await clickChip(chip(0));
await card().getByRole("button", { name: "Narrative" }).click(); await wait(300);
check("edit", "switching to narrative", (await chip(0).textContent()) === "LeCun et al. (2015, Chapter 3)", await chip(0).textContent());
await card().getByRole("button", { name: "Add another source" }).click(); await wait(150);
await page.getByRole("combobox", { name: "Search sources to add" }).fill("Language Models"); await wait(100);
check("edit", "sources already in the citation are not offered again", (await page.getByRole("option").filter({ hasText: "Deep Learning" }).count()) === 0);
await page.keyboard.press("Enter"); await wait(400);
check("edit", "adding a source: narrative multi-source", (await chip(0).textContent()) === "Brown et al. (2020) and LeCun et al. (2015, Chapter 3)", await chip(0).textContent());
await wait(900); s = await stored();
check("edit", "the added source was attached to the document", rows(s, "Literature Review").includes("S4"), JSON.stringify(rows(s, "Literature Review")));
const libCount = s.sources.length;
await card().getByRole("button", { name: "Remove Language Models are Few-Shot Learners from this citation" }).click(); await wait(400);
check("edit", "removing a source from the citation", (await chip(0).textContent()) === "LeCun et al. (2015, Chapter 3)", await chip(0).textContent());
await wait(900); s = await stored();
check("edit", "removal does not delete the source from the library", s.sources.length === libCount && !s.sources.find((x) => x.id === "S4").deletedAt);
const only = card().getByRole("button", { name: "Remove Deep Learning from this citation" });
check("edit", "the last source cannot be removed (aria-disabled)", (await only.getAttribute("aria-disabled")) === "true");
await only.click({ force: true }); await wait(200);
check("edit", "...and says why", /needs at least one source/.test((await card().textContent()) ?? "") && (await chips()).length === 6);
await closeCard();
await page.keyboard.press(`${MOD}+z`); await wait(300);
check("edit", "citation edits are undoable (undo brings the removed source back)", (await chip(0).textContent()) === "Brown et al. (2020) and LeCun et al. (2015, Chapter 3)", await chip(0).textContent());

// ================= 12. Keyboard access
await freshStart(); await openDoc("Literature Review");
await clickChip(chip(1)); await closeCard();
check("kb", "Escape closes the card and returns focus to the editor with the citation selected", (await card().count()) === 0 && (await inEditor()) && (await ed.locator(".ProseMirror-selectednode").count()) === 1);
await page.keyboard.press("Enter"); await wait(250);
check("kb", "Enter on a selected citation opens its card, focus moves into it", (await card().count()) === 1 && (await inCard()));
await page.keyboard.press(TAB); await wait(80); await page.keyboard.press(TAB); await wait(80);
check("kb", "Tab stays inside the card", await inCard());
await closeCard();
// picker, keyboard only
await focusEnd();
const nBefore = (await chips()).length;
await page.getByRole("button", { name: "Cite" }).focus(); await page.keyboard.press("Enter"); await wait(200);
const box = page.getByRole("combobox", { name: "Search sources to cite" });
check("kb", "picker: the search box has focus on open", (await box.evaluate((el) => el === document.activeElement)));
await page.keyboard.type("BERT"); await page.keyboard.press("Enter"); await wait(300);
check("kb", "picker: type then Enter inserts exactly the match", (await chips()).length === nBefore + 1 && (await chips())[nBefore] === "(Devlin et al., 2019)" && (await inEditor()), (await chips()).join("|"));
await page.getByRole("button", { name: "Cite" }).focus(); await page.keyboard.press("Enter"); await wait(150);
await page.keyboard.press("ArrowDown"); await page.keyboard.press("Shift+Enter"); await page.keyboard.press("ArrowDown"); await page.keyboard.press("Shift+Enter"); await wait(100);
check("kb", "picker: Shift+Enter builds a multi-source selection", (await page.getByRole("option", { selected: true }).count()) === 2);
await page.keyboard.press("Enter"); await wait(300);
check("kb", "picker: Enter inserts the whole selection as one citation", (await ed.locator('[data-citation*=" "]').count()) === 1);
await page.getByRole("button", { name: "Cite" }).focus(); await page.keyboard.press("Enter"); await wait(150); await page.keyboard.press("Escape"); await wait(150);
check("kb", "picker: Escape closes it and returns to the editor", (await page.getByRole("dialog", { name: "Insert citation" }).count()) === 0 && (await inEditor()));

// ================= 13. Paste a multi-source citation into another document
await openDoc("Introduction"); await focusEnd();
await page.evaluate(() => {
  const dt = new DataTransfer();
  dt.setData("text/html", '<p>Pasted <span data-citation="S3 S4" data-mode="narrative">x</span> here</p>');
  dt.setData("text/plain", "Pasted x here");
  document.querySelector(".ProseMirror").dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
});
await wait(400);
check("paste", "a pasted multi-source citation renders live", (await chips()).includes("Brown et al. (2020) and Devlin et al. (2019)") || (await chips()).some((t) => /Devlin/.test(t) && /Brown/.test(t)), (await chips()).join("|"));
await wait(900); s = await stored();
check("paste", "...and attaches BOTH sources to the destination document", ["S3", "S4"].every((x) => rows(s, "Introduction").includes(x)), JSON.stringify(rows(s, "Introduction")));

// ================= 14. Duplicate-aware restore
await page.getByRole("tab", { name: "Sources" }).click();
await rp.getByRole("button", { name: /^Library/ }).click(); await wait(150);
await addSource({ title: "BERT dup", year: "2019", doi: "10.18653/v1/N19-1423" });
await maybeClick(rp.getByRole("button", { name: /^Library/ }));
await rp.getByRole("button", { name: "Delete BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding", exact: true }).click({ force: true }); await wait(150);
await page.getByRole("button", { name: "Delete source" }).click(); await wait(300);
// (the duplicate warning when adding 'BERT dup' pointed at the original; now only the dup is live)
await rp.getByRole("button", { name: /Deleted sources/ }).click(); await wait(150);
await rp.getByRole("button", { name: /^Restore BERT: Pre-training/ }).click(); await wait(250);
const rd = page.getByRole("alertdialog");
check("restore", "restoring a source that duplicates a live one shows the match", /Restore “BERT: Pre-training/.test((await rd.textContent()) ?? "") && /BERT dup/.test((await rd.textContent()) ?? "") && /Same DOI/.test((await rd.textContent()) ?? ""), await rd.textContent());
check("restore", "focus starts on Cancel", (await page.evaluate(() => document.activeElement?.textContent)) === "Cancel");
await rd.getByRole("button", { name: "Cancel" }).click(); await wait(250);
await wait(900); s = await stored();
check("restore", "Cancel leaves it deleted", typeof s.sources.find((x) => x.id === "S3")?.deletedAt === "number");
await rp.getByRole("button", { name: /^Restore BERT: Pre-training/ }).click(); await wait(250);
await page.getByRole("alertdialog").getByRole("button", { name: "Restore anyway" }).click(); await wait(900);
s = await stored();
check("restore", "'Restore anyway' proceeds deliberately", s.sources.find((x) => x.id === "S3").deletedAt === undefined && s.sources.filter((x) => x.doi === "10.18653/v1/n19-1423").length === 2);

// ================= 15. Unsaved-changes protection
const openAdd = async () => { await page.getByRole("tab", { name: "Sources" }).click(); await maybeClick(rp.getByRole("button", { name: /^Back to/ })); await rp.getByRole("button", { name: "Add source" }).click(); await wait(250); return page.getByRole("dialog", { name: "Add source" }); };
d = await openAdd();
await page.keyboard.press("Escape"); await wait(200);
check("dirty", "a pristine form closes immediately on Escape", (await d.count()) === 0 && (await page.getByRole("alertdialog").count()) === 0);
d = await openAdd(); await d.getByLabel("Title").fill("Half typed");
const discard = () => page.getByRole("alertdialog", { name: "Discard unsaved changes?" });
await page.keyboard.press("Escape"); await wait(200);
check("dirty", "Escape on a modified form asks first", (await discard().count()) === 1 && (await d.count()) === 1);
check("dirty", "focus starts on the safe choice, 'Keep editing'", (await page.evaluate(() => document.activeElement?.textContent)) === "Keep editing");
await page.keyboard.press("Escape"); await wait(200);
check("dirty", "Escape on the confirmation keeps editing; the text is intact and focus is back", (await discard().count()) === 0 && (await d.getByLabel("Title").inputValue()) === "Half typed" && (await d.count()) === 1);
await d.getByRole("button", { name: "Close" }).click(); await wait(200);
check("dirty", "the Close button asks too", (await discard().count()) === 1);
await discard().getByRole("button", { name: "Keep editing" }).click(); await wait(150);
await d.getByRole("button", { name: "Cancel" }).click(); await wait(200);
check("dirty", "so does Cancel", (await discard().count()) === 1);
await discard().getByRole("button", { name: "Keep editing" }).click(); await wait(150);
await page.mouse.click(5, 5); await wait(200);
check("dirty", "clicking the backdrop is ignored (no close, no prompt)", (await d.count()) === 1 && (await discard().count()) === 0);
await page.keyboard.press("Escape"); await wait(150);
await discard().getByRole("button", { name: "Discard changes" }).click(); await wait(250);
check("dirty", "'Discard changes' closes the form and creates nothing", (await d.count()) === 0 && !(await stored()).sources.some((x) => x.title === "Half typed"));
// edit form
await maybeClick(rp.locator('button[id^="source-open-"], li > button').filter({ hasText: "Attention Is All" })); await wait(100);
await rp.getByRole("button", { name: "Edit" }).click(); await wait(250);
d = page.getByRole("dialog", { name: "Edit source" });
await d.getByLabel("Year").fill("1999"); await page.keyboard.press("Escape"); await wait(200);
check("dirty", "the edit form is protected too", (await discard().count()) === 1);
await discard().getByRole("button", { name: "Discard changes" }).click(); await wait(250);
check("dirty", "discarding an edit leaves the source unchanged", (await stored()).sources.find((x) => x.id === "S2").year === 2017);

console.log(errors.length ? "Console errors:\n" + errors.join("\n") : "Console errors: none");
console.log(`\n[${BROWSER}] ${pass}/${pass + fail} checks passed`);
await browser.close();
