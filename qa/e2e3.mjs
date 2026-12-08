import { launch, BROWSER } from "./launch.mjs";
const URL = "http://localhost:3000";
let pass = 0, fail = 0; const errors = [];
const check = (tc, name, ok, detail = "") => { ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"} [${tc}] ${name}${!ok && detail ? " :: " + detail : ""}`); };
const { browser, ctx, page } = await launch();
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 200)); });
page.on("pageerror", (e) => errors.push("pageerror: " + e.message.slice(0, 200)));
const side = page.locator('aside[aria-label="Navigation and documents"]');
const rp = page.locator('aside[aria-label="Research assistant"]');
const ed = page.locator(".ProseMirror");
const wait = (ms) => page.waitForTimeout(ms);
const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem("scholara:v1") ?? "null"));
const reload = async () => { await wait(1000); await page.reload(); await page.waitForSelector("aside"); await wait(600); };
const openDoc = async (t) => { await side.getByRole("button", { name: t, exact: true }).click(); await wait(300); };
const rows = (s, docId) => s.attachments.filter((a) => a.documentId === docId).map((a) => a.sourceId).sort();
const cites = (html, id) => (html.match(new RegExp(`data-citation="${id}"`, "g")) ?? []).length;
const tab = async (n) => { await page.getByRole("tab", { name: n }).click(); await wait(150); if (n === "Sources") { const lib = rp.getByRole("button", { name: /^Library/ }); if (await lib.count()) await lib.click(); await wait(100); } };
const sourceRow = (title) => rp.locator("li").filter({ hasText: title });
const discardIfAsked = async () => { const b = page.getByRole("button", { name: "Discard changes" }); if (await b.count()) { await b.click(); await wait(150); } };
const clickCite = async (loc) => { await loc.scrollIntoViewIfNeeded(); await wait(250); await loc.click(); await wait(200); };
const insertCite = async (match) => { await page.getByRole("button", { name: "Cite" }).click(); await page.getByRole("combobox", { name: "Search sources to cite" }).fill(match); await page.keyboard.press("Enter"); await wait(300); };
const docId = (s, title) => s.projects.flatMap((p) => p.documents).find((d) => d.title === title)?.id;
const htmlOf = (s, title) => s.projects.flatMap((p) => p.documents).find((d) => d.title === title)?.content ?? "";

await page.goto(URL); await page.waitForSelector(".ProseMirror"); await page.evaluate(() => localStorage.clear()); await reload();

// ---------- Seed data, v3 shape
await openDoc("Literature Review"); await ed.click(); await page.keyboard.press("Meta+ArrowDown"); await page.keyboard.type(" "); await wait(1000);
let s = await stored();
check("seed", "saved as version 5", s.version === 5);
check("seed", "sources keep S1..S4 ids", JSON.stringify(s.sources.map((x) => x.id)) === '["S1","S2","S3","S4"]');
check("seed", "structured authors, ordered", JSON.stringify(s.sources[0].authors.map((a) => a.family)) === '["LeCun","Bengio","Hinton"]' && s.sources[0].authors[0].given === "Yann");
check("seed", "pageCount retained, containerTitle set", s.sources[0].pageCount === 9 && s.sources[0].containerTitle === "Nature");
check("seed", "literature review attached to the 3 sources it cites", JSON.stringify(rows(s, "literature-review")) === '["S1","S2","S3"]', JSON.stringify(rows(s, "literature-review")));
check("seed", "existing [S1].. citations now render live as APA author-year", (await ed.locator("[data-citation]").allTextContents()).join("|") === "(LeCun et al., 2015)|(LeCun et al., 2015)|(Vaswani et al., 2017)|(Devlin et al., 2019)|(Vaswani et al., 2017)|(Devlin et al., 2019)");
check("seed", "documents untouched (6 citations in HTML)", (htmlOf(s, "Literature Review").match(/data-citation/g) ?? []).length === 6);
await clickCite(ed.locator("[data-citation]").first());
const card = page.getByRole("dialog", { name: "Source details" });
const ct = await card.textContent();
check("seed", "citation card still shows title/authors/venue/year", /Deep Learning/.test(ct) && /LeCun/.test(ct) && /Nature/.test(ct) && /2015/.test(ct));
await page.keyboard.press("Escape");

// ---------- Auto-attach on cite
await openDoc("Introduction"); await ed.click(); await page.keyboard.type("Intro text ");
await insertCite("Language Models");
await wait(900); s = await stored();
check("attach", "citing S4 attached it to the active document", rows(s, "introduction").join() === "S4", JSON.stringify(rows(s, "introduction")));
check("attach", "inserted citation renders live as (Brown et al., 2020)", (await ed.locator("[data-citation]").first().textContent()) === "(Brown et al., 2020)");
await insertCite("Language Models"); await insertCite("Language Models"); await wait(900); s = await stored();
check("attach", "repeated citation: still one relationship", rows(s, "introduction").filter((x) => x === "S4").length === 1);
check("attach", "three citations in HTML", cites(htmlOf(s, "Introduction"), "S4") === 3);
check("attach", "other documents unaffected", JSON.stringify(rows(s, "literature-review")) === '["S1","S2","S3"]' && rows(s, "methodology").length === 0);
await reload(); s = await stored();
check("attach", "survives refresh", rows(s, "introduction").join() === "S4");

// ---------- Pasting citations between documents
await openDoc("Literature Review"); await ed.click(); await page.keyboard.press("Meta+a"); await page.keyboard.press("Meta+c"); await wait(200);
await openDoc("Results & Discussion"); await ed.click(); await page.keyboard.press("Meta+a"); await page.keyboard.press("Meta+v"); await wait(1000);
s = await stored();
const resHtml = htmlOf(s, "Results & Discussion");
check("paste", "pasted document holds the same stable ids", ["S1", "S2", "S3"].every((id) => cites(resHtml, id) === 2), resHtml.slice(0, 120));
check("paste", "destination document auto-attached the pasted sources", JSON.stringify(rows(s, "results")) === '["S1","S2","S3"]', JSON.stringify(rows(s, "results")));
check("paste", "origin keeps its own relationships", JSON.stringify(rows(s, "literature-review")) === '["S1","S2","S3"]');
check("paste", "no duplicate rows anywhere", new Set(s.attachments.map((a) => a.documentId + a.sourceId)).size === s.attachments.length);
check("paste", "library unchanged (still 4 sources)", s.sources.length === 4);
await clickCite(ed.locator("[data-citation]").first());
check("paste", "pasted citation resolves to the original source", /Deep Learning/.test((await card.textContent()) ?? ""));
await page.keyboard.press("Escape");

// ---------- Soft delete: warning, hidden, kept, missing state, restore
await openDoc("Literature Review");
await tab("Sources");
const before = (await rp.locator("li").count());
await rp.getByRole("button", { name: "Delete Deep Learning", exact: true }).click({ force: true });
const dlg = page.locator("[data-confirm-dialog]");
await dlg.waitFor();
const dtxt = await dlg.textContent();
s = await stored();
const total = ["literature-review", "results"].reduce((n, d) => n + cites(s.projects.flatMap((p) => p.documents).find((x) => x.id === d).content, "S1"), 0);
check("delete", "warning names the source and its real usage", /Deep Learning/.test(dtxt) && new RegExp(`cited ${total} times in 2 documents`).test(dtxt), dtxt);
check("delete", "warning says it can be restored", /restore/i.test(dtxt));
await page.keyboard.press("Escape"); await wait(200);
check("delete", "cancel keeps the source", (await sourceRow("Deep Learning").count()) === 1);
await rp.getByRole("button", { name: "Delete Deep Learning", exact: true }).click({ force: true });
await page.getByRole("button", { name: "Delete source" }).click(); await wait(300);
check("delete", "source leaves the normal list", (await sourceRow("Deep Learning").filter({ hasNot: page.locator("button[aria-label^='Restore']") }).count()) === 0 || (await rp.locator("ul.space-y-2\\.5 > li").filter({ hasText: "Deep Learning" }).count()) === 0);
check("delete", "list shrinks by one", (await rp.locator("ul.space-y-2\\.5 > li").count()) === before - 1);
await rp.getByRole("button", { name: /Deleted sources/ }).click();
check("delete", "appears under Deleted sources with Restore", await rp.getByRole("button", { name: "Restore Deep Learning" }).isVisible());
await wait(900); s = await stored();
const s1 = s.sources.find((x) => x.id === "S1");
check("delete", "record kept with metadata and deletedAt", !!s1 && typeof s1.deletedAt === "number" && s1.title === "Deep Learning" && s1.authors.length === 3 && s1.doi === "10.1038/nature14539");
check("delete", "attachments for it kept", ["literature-review", "results"].every((d) => rows(s, d).includes("S1")));
check("delete", "citations still in both documents", cites(htmlOf(s, "Literature Review"), "S1") === 2 && cites(htmlOf(s, "Results & Discussion"), "S1") === 2);
await page.getByRole("button", { name: "Cite" }).click();
const picker = page.getByRole("listbox", { name: "Sources" });
check("delete", "Cite picker no longer offers it", (await picker.getByRole("option").filter({ hasText: "Deep Learning" }).count()) === 0 && (await picker.getByRole("option").filter({ hasText: "Attention" }).count()) === 1);
await page.keyboard.press("Escape"); await ed.click({ position: { x: 5, y: 5 } });
await clickCite(ed.locator('[data-citation="S1"]').first());
const ct2 = (await card.textContent()) ?? "";
check("delete", "deleted citation shows a clear missing state", /Deleted source/i.test(ct2) && /restore/i.test(ct2), ct2);
check("delete", "it never shows a different source", !/Attention|BERT|Language Models/.test(ct2));
check("delete", "citation text unchanged in the editor", (await ed.locator('[data-citation="S1"]').first().textContent()) === "(LeCun et al., 2015)");
await page.keyboard.press("Escape");
await reload(); s = await stored();
check("delete", "deletion survives refresh", typeof s.sources.find((x) => x.id === "S1").deletedAt === "number");
await openDoc("Literature Review"); await clickCite(ed.locator('[data-citation="S1"]').first());
await card.getByRole("button", { name: "Restore source" }).click(); await wait(300);
await tab("Sources");
check("restore", "restoring from the citation card brings it back to the list", (await rp.locator("ul.space-y-2\\.5 > li").filter({ hasText: "Deep Learning" }).count()) === 1);
await wait(900); s = await stored();
check("restore", "deletedAt cleared, metadata identical", s.sources.find((x) => x.id === "S1").deletedAt === undefined && s.sources.find((x) => x.id === "S1").doi === "10.1038/nature14539");
check("restore", "existing citations and attachments intact", cites(htmlOf(s, "Literature Review"), "S1") === 2 && rows(s, "results").includes("S1"));
await clickCite(ed.locator('[data-citation="S1"]').first());
check("restore", "citation resolves normally again", /Deep Learning/.test((await card.textContent()) ?? "") && !/Deleted source/.test((await card.textContent()) ?? ""));
await page.keyboard.press("Escape");
// restore via the Deleted list too
await rp.getByRole("button", { name: "Delete Attention Is All You Need", exact: true }).click({ force: true });
await page.getByRole("button", { name: "Delete source" }).click(); await wait(300);
await rp.getByRole("button", { name: /Deleted sources/ }).click();
await rp.getByRole("button", { name: "Restore Attention Is All You Need" }).click(); await wait(300);
check("restore", "restoring from the Deleted list works", (await rp.locator("ul.space-y-2\\.5 > li").filter({ hasText: "Attention Is All You Need" }).count()) === 1);

// ---------- Add / ids never reused
await rp.getByRole("button", { name: "Delete Language Models are Few-Shot Learners", exact: true }).click({ force: true });
await page.getByRole("button", { name: "Delete source" }).click(); await wait(300);
const add = async (title, authors = [], year = "") => {
  await rp.getByRole("button", { name: "Add source" }).click();
  const dlg = page.getByRole("dialog", { name: "Add source" });
  await dlg.getByLabel("Title").fill(title);
  for (let i = 0; i < authors.length; i++) {
    if (i > 0) await dlg.getByRole("button", { name: "Add author" }).click();
    await dlg.getByLabel(`Author ${i + 1} given name`).fill(authors[i][0]);
    await dlg.getByLabel(`Author ${i + 1} family name`).fill(authors[i][1]);
  }
  await dlg.getByLabel("Year").fill(year);
  await dlg.getByRole("button", { name: /^Add (source|anyway)$/ }).click(); await wait(300);
  await rp.getByRole("button", { name: "Back to library" }).click(); await wait(200);
};
await add("A Title Only Paper");
await add("Computing Machinery", [["Alan", "Turing"], ["Grace", "Hopper"]], "1950");
await wait(900); s = await stored();
const a = s.sources.find((x) => x.title === "A Title Only Paper"), b = s.sources.find((x) => x.title === "Computing Machinery");
check("add", "title-only source accepted (form default type), no placeholder metadata", !!a && /^src-[0-9a-f]{8}$/.test(a.id) && a.authors.length === 0 && a.year === undefined && a.abstract === undefined && a.containerTitle === undefined && a.type === "journal-article");
check("add", "authors structured and in order", JSON.stringify(b.authors) === JSON.stringify([{ given: "Alan", family: "Turing" }, { given: "Grace", family: "Hopper" }]) && b.year === 1950);
check("add", "deleting the highest S-number then adding never reuses S4", !s.sources.some((x) => x.id === "S4" && x.title !== "Language Models are Few-Shot Learners") && new Set(s.sources.map((x) => x.id)).size === s.sources.length);
check("add", "timestamps set", a.createdAt > 0 && a.updatedAt === a.createdAt);
await rp.getByRole("button", { name: "Add source" }).click();
{
  const dlg = page.getByRole("dialog", { name: "Add source" });
  await dlg.getByLabel("Title").fill("Bad Year"); await dlg.getByLabel("Year").fill("2999");
  await dlg.getByRole("button", { name: "Add source" }).click(); await wait(200);
  check("add", "invalid year shows an error and adds nothing", (await dlg.getByRole("alert").count()) === 1 && (await dlg.isVisible()));
  await dlg.getByRole("button", { name: "Cancel" }).click(); await wait(200); await discardIfAsked();
  check("add", "nothing was added by the failed submit", (await rp.locator("ul.space-y-2\\.5 > li").filter({ hasText: "Bad Year" }).count()) === 0);
}
// cite a new source: label + auto-attach
await openDoc("Methodology"); await ed.click(); await page.keyboard.type("Method ");
await insertCite("Computing Machinery");
await wait(900); s = await stored();
check("add", "citing a new two-author source renders live APA text", (await ed.locator("[data-citation]").first().textContent()) === "(Turing & Hopper, 1950)");
check("add", "...and auto-attaches it", rows(s, "methodology").join() === b.id);
check("add", "citation html carries the id, not the label, as identity", cites(htmlOf(s, "Methodology"), b.id) === 1);
// ---------- Document deletion cascade
const methId = docId(s, "Methodology");
await side.getByRole("button", { name: "Methodology", exact: true }).click({ button: "right" });
await page.getByRole("menuitem", { name: "Delete" }).click();
await page.getByRole("button", { name: /Delete document/ }).click(); await wait(900);
s = await stored();
check("cascade", "deleting a document removes only its attachments", rows(s, methId).length === 0 && rows(s, "literature-review").length === 3 && rows(s, "introduction").includes("S4"));
check("cascade", "the source stays in the library", s.sources.some((x) => x.id === b.id && x.deletedAt === undefined));

// ---------- Real-browser migration from a version 2 payload
const LEGACY = await page.evaluate(() => {
  const legacy = {
    version: 2, savedAt: 1700000000000, activeDocId: "a2", activeProjectId: "pa",
    projects: [{ id: "pa", name: "Old project", documents: [
      { id: "a1", title: "A one", content: "<p>Plain</p>", projectId: "pa", createdAt: 1700000000000, updatedAt: 1700000000000 },
      { id: "a2", title: "A two", content: '<p>See <span data-citation="S1" role="button" title="View source S1">[S1]</span> and <span data-citation="S7" role="button" title="View source S7">[S7]</span> and <span data-citation="S99" role="button">[S99]</span>.</p>', projectId: "pa", createdAt: 1700000000000, updatedAt: 1700000000000 },
    ] }],
    sources: [
      { id: "S1", title: "Old One", authors: ["Ada Lovelace"], year: 2001, venue: "Journal of Old", abstract: "Abstract one." },
      { id: "S7", title: "Hand Added", authors: ["Grace Hopper"], year: 2024, venue: "Manually added", abstract: "No abstract provided." },
    ],
  };
  localStorage.clear(); localStorage.setItem("scholara:v1", JSON.stringify(legacy)); return JSON.stringify(legacy);
});
await page.reload(); await page.waitForSelector(".ProseMirror"); await wait(600);
check("migrate", "v2 payload opens with its document active", /See/.test((await ed.textContent()) ?? "") && (await ed.locator("[data-citation]").count()) === 3);
await tab("Sources");
check("migrate", "legacy sources listed with converted metadata", (await sourceRow("Old One").count()) === 1 && /Ada Lovelace/.test((await sourceRow("Old One").textContent()) ?? "") && (await sourceRow("Old One").textContent()).includes("Journal of Old"));
await clickCite(ed.locator('[data-citation="S1"]'));
check("migrate", "existing citation still resolves to the same record", /Old One/.test((await card.textContent()) ?? ""));
await page.keyboard.press("Escape");
await clickCite(ed.locator('[data-citation="S99"]'));
const unk = (await card.textContent()) ?? "";
check("migrate", "citation with no record: kept, clearly unresolved, nothing substituted", /cannot be resolved/.test(unk) && !/Old One|Hand Added/.test(unk), unk);
await page.keyboard.press("Escape");
const raw = await page.evaluate(() => localStorage.getItem("scholara:v1"));
check("migrate", "loading alone did not rewrite the stored payload", raw === LEGACY);
check("migrate", "pre-migration backup written", (await page.evaluate(() => localStorage.getItem("scholara:backup:pre-v3"))) === raw);
await ed.click({ position: { x: 5, y: 5 } }); await page.keyboard.press("Meta+ArrowDown"); await page.keyboard.type(" edited"); await wait(1000);
s = await stored();
check("migrate", "first save writes v5", s.version === 5);
check("migrate", "every legacy citation id survives the first save (including the unresolved S99)", ['data-citation="S1"', 'data-citation="S7"', 'data-citation="S99"'].every((x) => htmlOf(s, "A two").includes(x)) && htmlOf(s, "A two").includes("See "));
check("migrate", "attachments rebuilt from citations, unknown id left unattached", JSON.stringify(rows(s, "a2")) === '["S1","S7"]', JSON.stringify(rows(s, "a2")));
check("migrate", "placeholder metadata not carried over", s.sources.find((x) => x.id === "S7").containerTitle === undefined && s.sources.find((x) => x.id === "S7").abstract === undefined);
check("migrate", "backup untouched by later saves", (await page.evaluate(() => localStorage.getItem("scholara:backup:pre-v3"))) === LEGACY);
await reload();
check("migrate", "reloads cleanly from v3", /edited/.test((await ed.textContent()) ?? "") && (await ed.locator("[data-citation]").count()) === 3);

console.log(errors.length ? "Console errors:\n" + errors.join("\n") : "Console errors: none");
console.log(`\n${pass}/${pass + fail} checks passed`);
await browser.close();
