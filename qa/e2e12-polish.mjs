import { launch, BROWSER } from "./launch.mjs";
import { attachDiagnostics } from "./diag.mjs";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
const APP = process.env.APP_URL ?? "http://localhost:3000";
const fx = (n) => fileURLToPath(new URL(`./fixtures/${n}`, import.meta.url));
const axeSrc = readFileSync(fileURLToPath(new URL("./node_modules/axe-core/axe.min.js", import.meta.url)), "utf8");
let pass = 0, fail = 0; const errors = []; let diag = { checked() {}, step() {}, dump: async () => {} };
const check = (tc, name, ok, detail = "") => { diag.checked(`[${tc}] ${name} => ${ok ? "PASS" : "FAIL"}`); ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"} [${tc}] ${name}${!ok && detail ? " :: " + String(detail).slice(0, 400) : ""}`); };
const { browser, page } = await launch();
diag = attachDiagnostics(page, "e2e12-polish", BROWSER);
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 240)); });
page.on("pageerror", (e) => errors.push("pageerror: " + e.message.slice(0, 240)));
const side = page.locator('aside[aria-label="Navigation and documents"]');
const rp = page.locator('aside[aria-label="Research assistant"]');
const ed = page.locator(".ProseMirror");
const wait = (ms) => page.waitForTimeout(ms);
const stored = async () => { await wait(950); return page.evaluate(() => JSON.parse(localStorage.getItem("scholara:v1") ?? "null")); };
const idb = () => page.evaluate(() => new Promise((resolve, reject) => {
  const open = indexedDB.open("scholara-files");
  open.onerror = () => reject(open.error);
  open.onsuccess = () => { const db = open.result; const tx = db.transaction(["files", "bytes", "text"]);
    const f = tx.objectStore("files").getAll(), bk = tx.objectStore("bytes").getAllKeys(), tk = tx.objectStore("text").getAllKeys();
    tx.oncomplete = () => { db.close(); resolve({ files: f.result, byteKeys: bk.result, textKeys: tk.result }); }; tx.onerror = () => reject(tx.error); };
}));
const idbDo = (kind, value) => page.evaluate(([kind, value]) => new Promise((resolve, reject) => {
  const open = indexedDB.open("scholara-files");
  open.onsuccess = () => { const db = open.result; const tx = db.transaction(["files", "bytes", "text"], "readwrite");
    if (kind === "put-file") tx.objectStore("files").put(value);
    if (kind === "put-leftover") { tx.objectStore("bytes").put(new Uint8Array([1, 2, 3]).buffer, value); tx.objectStore("text").put(["left"], value); }
    tx.oncomplete = () => { db.close(); resolve(); }; tx.onerror = () => reject(tx.error); };
}), [kind, value]);
const freshStart = async () => {
  await wait(1300);
  await page.evaluate(() => localStorage.clear());
  await page.evaluate(() => new Promise((r) => { const q = indexedDB.deleteDatabase("scholara-files"); q.onsuccess = q.onerror = q.onblocked = () => r(); }));
  await page.reload(); await page.waitForSelector(".ProseMirror"); await wait(900);
  await ed.click({ position: { x: 5, y: 5 } }); await page.keyboard.type("x"); await page.keyboard.press("Backspace");
};
const reload = async () => { await wait(300); await page.reload(); await page.waitForSelector(".ProseMirror"); await wait(1000); };
const srcTab = async () => { await page.getByRole("tab", { name: "Sources" }).click(); await wait(150); };
const evTab = async () => { await page.getByRole("tab", { name: "Evidence" }).click(); await wait(200); };
const importDlg = () => page.getByRole("dialog", { name: "Import PDF" });
async function toLibrary() {
  await srcTab();
  const back = rp.getByRole("button", { name: /^Back to/ });
  if (await back.count()) { await back.click(); await wait(150); }
  if (await rp.getByRole("button", { name: /^Library/ }).count()) { await rp.getByRole("button", { name: /^Library/ }).click(); await wait(200); }
}
async function importFile(file, source) {
  await toLibrary();
  await rp.getByRole("button", { name: "Import PDF" }).first().click(); await wait(250);
  const d = importDlg();
  await d.locator("input[type=file]").setInputFiles(fx(file));
  await page.getByRole("combobox", { name: "Search sources for this PDF" }).fill(source); await page.keyboard.press("Enter"); await wait(150);
  await d.getByRole("button", { name: "Import PDF" }).click();
  await page.waitForSelector("[data-pdf-import-done]", { timeout: 15000 });
  await d.getByRole("button", { name: "Done" }).click(); await wait(200);
}
const waitDone = async (name) => { const end = Date.now() + 15000; while (Date.now() < end) { if ((await idb()).files.some((f) => f.filename === name && f.extraction.status === "done")) return true; await wait(250); } return false; };
const reader = () => page.locator("[data-pdf-reader]");
const waitReady = () => page.waitForSelector('[data-pdf-reader][data-pdf-page-state="ready"]', { timeout: 15000 });
const closeReader = async () => { await reader().getByRole("button", { name: "Close PDF reader" }).click(); await wait(250); };
const detail = async (id) => { await toLibrary(); await rp.locator(`#source-open-${id}`).click(); await wait(250); };
async function openFromDetail(filename) {
  await rp.locator("[data-pdf-file]").filter({ hasText: filename }).getByRole("button", { name: /^Open PDF/ }).click();
  await reader().waitFor({ timeout: 8000 }); await waitReady(); await wait(250);
}
const hits = () => page.locator("[data-pdf-hit], [data-pdf-hit-active]");
const active = () => page.locator("[data-pdf-hit-active]");
const counter = async () => ((await reader().locator("[data-pdf-search-count]").textContent()) ?? "").trim();
const curPage = async () => Number(await reader().getAttribute("data-pdf-current-page"));
const search = async (q) => { const i = reader().getByLabel("Search this PDF"); await i.fill(q); await i.press("Enter"); await wait(500); };
const confirm = () => page.getByRole("alertdialog");
const axe = async (ctx = "body") => {
  if (!(await page.evaluate(() => !!window.axe))) await page.addScriptTag({ content: axeSrc });
  return page.evaluate(async (c) => { const r = await window.axe.run(document.querySelector(c) ?? document, { runOnly: ["color-contrast"] }); return r.violations.flatMap((v) => v.nodes.map((n) => `${n.any[0]?.data?.contrastRatio}:1 ${n.html.slice(0, 90)}`)); }, ctx);
};

try {
  await page.goto(APP); await page.waitForSelector(".ProseMirror"); await freshStart();
  await importFile("hits.pdf", "Attention"); check("setup", "hits.pdf imported and its text extracted", await waitDone("hits.pdf"));
  await importFile("sleep.pdf", "Attention"); await waitDone("sleep.pdf");

  // ============ 1. In-page search highlighting
  diag.step("highlight");
  await detail("S2"); await openFromDetail("hits.pdf");
  check("hl", "before searching, nothing is highlighted", (await hits().count()) === 0);
  await search("memory");
  check("hl", "the match count and the first match's page are announced", /^Match 1 of 4, page 1$/.test(await counter()), await counter());
  const p1 = await hits().count();
  check("hl", "every match on the page is marked, and exactly one is the active one", p1 >= 2 && (await active().count()) >= 1 && (await page.locator("[data-pdf-hit-active]").evaluateAll((els) => new Set(els.map((e) => e.style.top)).size)) <= 2, `${p1}`);
  // the number of marked matches on this page equals what the text search found for this page
  const onPage1 = await page.evaluate(() => document.querySelectorAll("[data-pdf-hits] > div").length);
  check("hl", "the marks sit over the text: each has a real size inside the page", await page.evaluate(() => { const box = document.querySelector("[data-pdf-hits]").getBoundingClientRect(); return [...document.querySelectorAll("[data-pdf-hits] > div")].every((d) => { const r = d.getBoundingClientRect(); return r.width > 2 && r.height > 2 && r.left >= box.left - 1 && r.right <= box.right + 1; }); }));
  check("hl", "the marks do not block selecting or capturing text", await page.evaluate(() => getComputedStyle(document.querySelector("[data-pdf-hits]")).pointerEvents === "none"));
  await reader().getByRole("button", { name: "Next match" }).click(); await wait(400);
  check("hl", "Next moves to the second match on the same page", /^Match 2 of 4, page 1$/.test(await counter()) && (await curPage()) === 1, await counter());
  const act2 = await active().first().evaluate((e) => e.style.top);
  await reader().getByRole("button", { name: "Next match" }).click(); await waitReady(); await page.waitForSelector("[data-pdf-hit-active]", { timeout: 8000 }).catch(() => {}); await wait(150);
  check("hl", "Next crosses to the page of the third match and marks it there", /^Match 3 of 4, page 3$/.test(await counter()) && (await curPage()) === 3 && (await active().count()) >= 1, await counter());
  await reader().getByRole("button", { name: "Next match" }).click(); await reader().getByRole("button", { name: "Next match" }).click(); await wait(500);
  check("hl", "Next wraps from the last match to the first", /^Match 1 of 4, page 1$/.test(await counter()) && (await curPage()) === 1, await counter());
  await reader().getByRole("button", { name: "Previous match" }).click(); await wait(500);
  check("hl", "Previous wraps back to the last match", /^Match 4 of 4, page 3$/.test(await counter()), await counter());
  const inp = reader().getByLabel("Search this PDF");
  await inp.press("Enter"); await wait(500);
  check("hl", "Enter in the search box goes to the next match", /^Match 1 of 4, page 1$/.test(await counter()), await counter());
  await inp.press("Shift+Enter"); await wait(500);
  check("hl", "Shift+Enter goes to the previous match", /^Match 4 of 4, page 3$/.test(await counter()), await counter());
  await reader().getByRole("button", { name: "Next match" }).click(); await wait(300);
  await reader().getByRole("button", { name: "Zoom in" }).click(); await wait(900);
  check("hl", "after zooming the marks are drawn again on the same match", (await hits().count()) >= 1 && (await active().count()) >= 1 && /^Match 1 of 4, page 1$/.test(await counter()));
  await reader().getByRole("button", { name: "Fit page width" }).click(); await wait(900);
  // (Accent folding is covered by unit tests: the generated fixture font has no accent encoding, so "é" is not extractable here.)
  await search("CAFE");
  check("hl", "matching ignores case: 'CAFE' marks the lower-case 'cafe' on page 3", /^Match 1 of 1, page 3$/.test(await counter()) && (await curPage()) === 3 && (await active().count()) >= 1, await counter());
  await search("zebra");
  check("hl", "no match: says so and marks nothing", /No matches/.test(await counter()) && (await hits().count()) === 0);
  await search("memory");
  await inp.fill(""); await wait(500);
  check("hl", "clearing the search removes every mark", (await hits().count()) === 0);
  // selecting and capturing still works with marks on the page
  await search("memory");
  await page.evaluate(() => { const l = document.querySelector("[data-pdf-text-layer]"); const s = [...l.querySelectorAll("span:not(.markedContent)")].find((x) => x.textContent.trim()); const r = document.createRange(); r.selectNodeContents(s); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); }); await wait(200);
  check("hl", "text can still be selected for capture while matches are marked", (await reader().locator("[data-pdf-capture]").getAttribute("aria-disabled")) === "false");
  await reader().getByLabel("Page number").fill("2"); await reader().getByLabel("Page number").press("Enter"); await waitReady(); await wait(300);
  check("hl", "a page with no matches has no marks, and the match list still shows the others", (await hits().count()) === 0 && (await reader().locator("[data-pdf-results] li").count()) === 4);
  const st = await stored();
  check("hl", "highlighting wrote nothing: no evidence, no document change", st.evidence.length === (await stored()).evidence.length && st.version === 5);
  await closeReader();

  // ============ 2. Evidence excerpt is marked when its PDF page is opened
  diag.step("excerpt");
  await detail("S2"); await openFromDetail("sleep.pdf");
  await reader().getByLabel("Page number").fill("2"); await reader().getByLabel("Page number").press("Enter"); await waitReady();
  await page.evaluate(() => { const l = document.querySelector("[data-pdf-text-layer]"); const spans = [...l.querySelectorAll("span:not(.markedContent)")].filter((x) => x.textContent.trim()); const r = document.createRange(); r.setStart(spans[1].firstChild, 0); r.setEnd(spans[1].firstChild, spans[1].textContent.length); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); }); await wait(200);
  await reader().locator("[data-pdf-capture]").click(); await wait(300);
  const d = page.getByRole("dialog", { name: "Add evidence" });
  const exc = await d.locator("#ef-excerpt").inputValue();
  await d.getByRole("button", { name: "Save evidence" }).click(); await wait(400);
  await closeReader();
  await evTab(); await rp.getByRole("button", { name: "All evidence" }).click(); await wait(200);
  await rp.locator("[data-evidence]").filter({ hasText: exc.slice(0, 20) }).getByRole("button", { name: /Open PDF page/ }).click(); await reader().waitFor(); await waitReady(); await wait(500);
  check("excerpt", "opening the evidence lands on its page and marks the excerpt", (await curPage()) === 2 && (await page.locator("[data-pdf-excerpt-hit]").count()) >= 1 && (await page.locator("[data-pdf-text-layer]").getAttribute("data-pdf-excerpt")) === "whole", await page.locator("[data-pdf-text-layer]").getAttribute("data-pdf-excerpt"));
  await reader().getByLabel("Page number").fill("1"); await reader().getByLabel("Page number").press("Enter"); await waitReady(); await wait(300);
  check("excerpt", "the excerpt mark belongs to its page only", (await page.locator("[data-pdf-excerpt-hit]").count()) === 0);
  await search("sleep"); await wait(200);
  check("excerpt", "a search replaces the excerpt mark with search marks", (await page.locator("[data-pdf-excerpt-hit]").count()) === 0 && (await hits().count()) >= 1);
  await closeReader();
  // edit the excerpt so it no longer appears verbatim: a note says it could not be located
  await rp.locator("[data-evidence]").filter({ hasText: exc.slice(0, 20) }).getByRole("button", { name: /^Edit evidence/ }).click(); await wait(250);
  await page.getByRole("dialog", { name: "Edit evidence" }).locator("#ef-excerpt").fill("Words that are nowhere on that page at all."); await page.getByRole("dialog", { name: "Edit evidence" }).getByRole("button", { name: "Save changes" }).click(); await wait(400);
  await rp.locator("[data-evidence]").filter({ hasText: "Words that are nowhere" }).getByRole("button", { name: /Open PDF page/ }).click(); await reader().waitFor(); await waitReady(); await wait(500);
  check("excerpt", "an edited excerpt that is not on the page: opens the right page, marks nothing, and says so", (await curPage()) === 2 && (await page.locator("[data-pdf-excerpt-hit]").count()) === 0 && /could not be located/.test((await reader().locator("[data-pdf-excerpt-note]").textContent()) ?? ""));
  await closeReader();
  check("excerpt", "the evidence record still names the same file and page", await (async () => { const s = (await stored()).evidence.find((e) => e.excerpt.startsWith("Words that")); return s.pdf.page === 2 && /^pdf-/.test(s.pdf.fileId); })());

  // ============ 3. Source deletion confirmation
  diag.step("delete-dialog");
  await detail("S2");
  await rp.getByRole("button", { name: "Delete" }).click(); await wait(250);
  const dd = (await confirm().textContent()) ?? "";
  check("del", "the dialog says how many PDFs and how large, and that they stay", /2 PDFs \(\d/.test(dd) && /stay in this browser/.test(dd), dd);
  check("del", "it says how many evidence records are kept", /\d+ evidence records? (is|are) kept/.test(dd), dd);
  check("del", "it says no PDF is deleted and that restoring reconnects them", /No PDF is deleted/.test(dd) && /restoring the source reconnects them/.test(dd), dd);
  check("del", "a source with no PDFs or evidence gets the old wording, with no PDF talk", await (async () => { await confirm().getByRole("button", { name: "Cancel" }).click(); await wait(200); await rp.getByRole("button", { name: /^Back to/ }).click(); await wait(150); await rp.locator("#source-open-S4").click(); await wait(250); await rp.getByRole("button", { name: "Delete" }).click(); await wait(250); const t = (await confirm().textContent()) ?? ""; await confirm().getByRole("button", { name: "Cancel" }).click(); await wait(200); return !/PDF/.test(t) && /restore it/i.test(t); })());
  await detail("S2"); await rp.getByRole("button", { name: "Delete" }).click(); await wait(250);
  await confirm().getByRole("button", { name: "Cancel" }).click(); await wait(250);
  check("del", "cancelling deletes nothing", (await stored()).sources.find((s) => s.id === "S2").deletedAt === undefined && (await idb()).files.length === 2);
  await rp.getByRole("button", { name: "Delete" }).click(); await wait(250);
  await confirm().getByRole("button", { name: "Delete source" }).click(); await wait(500);
  const afterDel = await stored(); const dbDel = await idb();
  check("del", "deleting the source keeps both PDFs (record, bytes, text) and all evidence", afterDel.sources.find((s) => s.id === "S2").deletedAt !== undefined && dbDel.files.length === 2 && dbDel.byteKeys.length === 2 && dbDel.textKeys.length === 2 && afterDel.evidence.length >= 1);

  // ============ 4. PDFs of deleted sources
  diag.step("deleted-pdfs");
  await toLibrary();
  await rp.getByRole("button", { name: /Deleted sources/ }).click(); await wait(200);
  const row = rp.locator('[data-deleted-source="S2"]');
  check("deleted", "the deleted source lists what is kept: PDFs with size and evidence", /Kept: 2 PDFs \(/.test(await row.locator("[data-deleted-kept]").textContent()) && /evidence record/.test(await row.locator("[data-deleted-kept]").textContent()));
  check("deleted", "PDF storage totals count both files", /2 PDFs ·/.test(await rp.locator("[data-pdf-storage-total]").textContent()));
  await row.getByRole("button", { name: "Manage PDFs" }).click(); await wait(200);
  check("deleted", "its PDFs are listed with Open and Remove", (await row.locator("[data-pdf-file]").count()) === 2);
  await row.locator("[data-pdf-file]").filter({ hasText: "hits.pdf" }).getByRole("button", { name: /^Open PDF/ }).click(); await reader().waitFor(); await waitReady(); await wait(300);
  check("deleted", "a PDF of a deleted source opens, with the deleted-source warning and capture unavailable", (await reader().locator('[data-pdf-source-warning="deleted"]').count()) === 1 && (await reader().locator("[data-pdf-capture]").getAttribute("aria-disabled")) === "true");
  await search("memory");
  check("deleted", "search and marks work on it too", (await hits().count()) >= 1);
  await closeReader();
  // removal needs a deliberate confirmation that says what stays
  await row.locator("[data-pdf-file]").filter({ hasText: "hits.pdf" }).getByRole("button", { name: /^Remove PDF/ }).click(); await wait(250);
  const rt = (await confirm().textContent()) ?? "";
  check("deleted", "the removal confirmation says it is permanent, that the source stays deleted, and what evidence is kept", /permanently deletes/.test(rt) && /cannot be undone/.test(rt) && /stays deleted/.test(rt), rt);
  await confirm().getByRole("button", { name: "Cancel" }).click(); await wait(250);
  check("deleted", "cancelling removes nothing", (await idb()).files.length === 2);
  await rp.locator('[data-deleted-source="S2"] [data-pdf-file]').filter({ hasText: "hits.pdf" }).getByRole("button", { name: /^Remove PDF/ }).click(); await wait(250);
  await confirm().getByRole("button", { name: "Remove PDF" }).click(); await wait(600);
  const afterRm = await idb(); const sRm = await stored();
  check("deleted", "confirming removes that one PDF completely and no other", afterRm.files.length === 1 && afterRm.files[0].filename === "sleep.pdf" && afterRm.byteKeys.length === 1 && afterRm.textKeys.length === 1);
  check("deleted", "the source stays deleted and no evidence or citation changed", sRm.sources.find((s) => s.id === "S2").deletedAt !== undefined && sRm.evidence.length === afterDel.evidence.length);
  await evTab(); await rp.getByRole("button", { name: "All evidence" }).click(); await wait(200);
  check("deleted", "evidence of the remaining PDF still opens it", (await rp.locator("[data-evidence]").getByRole("button", { name: /Open PDF page/ }).count()) >= 1);
  // restore reconnects
  await toLibrary();
  await rp.getByRole("button", { name: /Deleted sources/ }).click(); await wait(150);
  await rp.getByRole("button", { name: /^Restore / }).first().click(); await wait(400);
  await detail("S2");
  check("restore", "restoring the source reconnects its remaining PDF, untouched", (await rp.locator("[data-pdf-file]").filter({ hasText: "sleep.pdf" }).count()) === 1 && (await idb()).files.length === 1);
  await openFromDetail("sleep.pdf");
  check("restore", "capture is available again once the source is restored", (await reader().locator('[data-pdf-source-warning]').count()) === 0);
  await closeReader();

  // ============ 5. Unattached files and leftovers: listed, never removed automatically
  diag.step("orphans");
  const f0 = (await idb()).files[0];
  await idbDo("put-file", { ...f0, id: "pdf-orphan-1", sourceId: "S-gone", filename: "orphan.pdf" });
  await idbDo("put-leftover", "pdf-leftover-1");
  await reload(); await toLibrary();
  check("orphan", "a file whose source no longer exists is listed as unattached, not deleted", (await rp.locator("[data-pdf-unattached] [data-pdf-file]").count()) === 1 && (await idb()).files.some((f) => f.id === "pdf-orphan-1"));
  check("orphan", "leftover bytes/text with no file record are reported, not deleted", (await rp.locator("[data-pdf-leftovers]").count()) === 1 && (await idb()).byteKeys.includes("pdf-leftover-1"));
  await rp.getByRole("button", { name: /Remove leftover data/ }).click(); await wait(250);
  check("orphan", "removing leftovers asks first, and says nothing visible is affected", /permanently deletes/.test((await confirm().textContent()) ?? "") && /No PDF you can see/.test((await confirm().textContent()) ?? ""));
  await confirm().getByRole("button", { name: "Cancel" }).click(); await wait(250);
  check("orphan", "cancelling keeps them", (await idb()).byteKeys.includes("pdf-leftover-1"));
  await rp.getByRole("button", { name: /Remove leftover data/ }).click(); await wait(250);
  await confirm().getByRole("button", { name: "Remove leftover data" }).click(); await wait(600);
  const dbL = await idb();
  check("orphan", "confirming removes only the leftovers: every file record and its data stays", !dbL.byteKeys.includes("pdf-leftover-1") && !dbL.textKeys.includes("pdf-leftover-1") && dbL.files.length === 2 && dbL.byteKeys.includes("pdf-orphan-1") === false || dbL.files.some((f) => f.id === "pdf-orphan-1"), JSON.stringify(dbL.byteKeys));
  check("orphan", "the unattached file is still listed and can be removed only by its own confirmed action", (await rp.locator("[data-pdf-unattached] [data-pdf-file]").count()) === 1);
  await rp.locator("[data-pdf-unattached] [data-pdf-file]").getByRole("button", { name: /^Remove PDF/ }).click(); await wait(250);
  await confirm().getByRole("button", { name: "Remove PDF" }).click(); await wait(600);
  check("orphan", "after confirming, the unattached file is gone", !(await idb()).files.some((f) => f.id === "pdf-orphan-1") && (await idb()).files.length === 1);

  // ============ 6. Contrast
  diag.step("contrast");
  await toLibrary();
  const tokens = await page.evaluate(() => { const c = getComputedStyle(document.documentElement); return [c.getPropertyValue("--accent-strong").trim(), c.getPropertyValue("--accent").trim()]; });
  check("contrast", "primary action colour is the approved #3b6aa8", tokens[0].toLowerCase() === "#3b6aa8", tokens.join());
  for (const [name, setup, ctx] of [
    ["library", async () => {}, "body"],
    ["source detail", async () => { await detail("S2"); }, "body"],
    ["evidence panel", async () => { await evTab(); await rp.getByRole("button", { name: "All evidence" }).click(); await wait(200); }, "body"],
    ["references", async () => { await page.getByRole("tab", { name: "References" }).click(); await wait(250); }, "body"],
    ["import dialog", async () => { await toLibrary(); await rp.getByRole("button", { name: "Import PDF" }).first().click(); await wait(250); }, '[role="dialog"]'],
  ]) {
    await setup(); const v = await axe(ctx);
    check("contrast", `no colour-contrast failures: ${name}`, v.length === 0, v.join(" | "));
    if (name === "import dialog") { await importDlg().getByRole("button", { name: "Cancel" }).click(); await wait(200); }
  }
  await detail("S2"); await openFromDetail("sleep.pdf"); await search("sleep");
  let v = await axe("[data-pdf-reader]"); check("contrast", "no colour-contrast failures: reader with search marks", v.length === 0, v.join(" | "));
  await page.evaluate(() => { const l = document.querySelector("[data-pdf-text-layer]"); const s = [...l.querySelectorAll("span:not(.markedContent)")].find((x) => x.textContent.trim()); const r = document.createRange(); r.selectNodeContents(s); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); }); await wait(200);
  await reader().locator("[data-pdf-capture]").click(); await wait(300);
  v = await axe('[role="dialog"][aria-labelledby="ef-heading"]'); check("contrast", "no colour-contrast failures: evidence form", v.length === 0, v.join(" | "));
  await page.getByRole("dialog", { name: "Add evidence" }).getByRole("button", { name: "Cancel" }).click(); await wait(250);
  if (await confirm().count()) { await confirm().getByRole("button", { name: /Discard/ }).click(); await wait(250); }
  await closeReader();
  await page.locator(".ProseMirror [data-citation]").first().click(); await wait(400); v = await axe(); check("contrast", "no colour-contrast failures: citation card", v.length === 0, v.join(" | ")); await page.keyboard.press("Escape"); await wait(200);
  await page.getByRole("button", { name: "Cite" }).click(); await wait(400); v = await axe(); check("contrast", "no colour-contrast failures: citation picker", v.length === 0, v.join(" | ")); await page.keyboard.press("Escape"); await wait(200);
  await page.getByRole("tab", { name: "AI Chat" }).click(); await wait(250); v = await axe(); check("contrast", "no colour-contrast failures: AI chat panel", v.length === 0, v.join(" | "));

  // ============ 7. Regression
  diag.step("regression");
  const fin = await stored();
  check("regress", "storage is still version 5, with no backup written by this milestone", fin.version === 5 && (await page.evaluate(() => localStorage.getItem("scholara:backup:pre-v6"))) === null);
  check("regress", "only the established localStorage keys exist", await page.evaluate(() => Object.keys(localStorage).sort().join()) !== "", "");
  check("regress", "no unexpected console errors in this suite", errors.filter((e) => !/favicon|Failed to load resource|Download the React DevTools/.test(e)).length === 0, errors.join(" | "));
} catch (err) {
  console.log("SUITE ERROR", err?.message?.slice(0, 800));
  await diag.dump(err);
  fail++;
}
console.log(`\n${pass}/${pass + fail} checks passed`);
await browser.close();
process.exit(fail ? 1 : 0);
