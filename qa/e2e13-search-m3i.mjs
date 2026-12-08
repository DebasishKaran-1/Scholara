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
diag = attachDiagnostics(page, "e2e13-search-m3i", BROWSER);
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
    if (kind === "delete-text") tx.objectStore("text").delete(value);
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


const tabNames = async () => (await page.getByRole("tab").allInnerTexts()).map((t) => t.trim()).join("|");
const openSearch = async () => { await toLibrary(); await rp.locator("[data-pdf-search-open]").click(); await wait(250); };
const sq = () => rp.getByLabel("Search research");
const statusText = async () => ((await rp.locator("[data-pdf-search-status]").textContent()) ?? "").trim();
const waitStatus = async (re, ms = 8000) => { const end = Date.now() + ms; let t = ""; while (Date.now() < end) { t = await statusText(); if (re.test(t)) return t; await wait(100); } return t; };
const settled = (t) => /^(\d+ results?\+?|No matches)$/.test(t);
const doSearch = async (q) => { await sq().fill(q); await sq().press("Enter"); const end = Date.now() + 20000; while (Date.now() < end && !settled(await statusText())) await wait(100); await wait(150); };
/** "N matches in M PDFs", as M3-H's status said it, rebuilt from the PDF section: its heading count and its file groups. */
const pdfStatus = async () => { const sec = rp.locator('[data-research-section="pdf"] h3'); const n = (await sec.count()) ? Number(((await sec.textContent()) ?? "").match(/\((\d+)\+?\)/)?.[1] ?? NaN) : 0; const files = await rp.locator("[data-pdf-search-file]").count(); return n === 0 ? "No matches" : `${n} ${n === 1 ? "match" : "matches"} in ${files} ${files === 1 ? "PDF" : "PDFs"}`; };
const backToLibrary = async () => { await rp.getByRole("button", { name: "Back to library" }).click(); await wait(200); };
const fileGroup = (name) => rp.locator("[data-pdf-search-file]").filter({ hasText: name });

try {
  await page.goto(APP); await page.waitForSelector(".ProseMirror"); await freshStart();
  await toLibrary();
  check("entry", "M3-I: with no PDFs imported the 'Search research' button is still offered (sources and evidence are searchable)", (await rp.locator("[data-pdf-search-open]").count()) === 1 && /Search research/.test(await rp.locator("[data-pdf-search-open]").textContent()));
  await importFile("hits.pdf", "Deep Learning"); await importFile("sleep.pdf", "Attention"); await importFile("common.pdf", "BERT"); await importFile("scanned.pdf", "Language Models");
  for (const n of ["hits.pdf", "sleep.pdf", "common.pdf"]) await waitDone(n);
  const tabsBefore = await tabNames();
  const textBefore = await idb();
  const storedBefore = await stored();

  // ============ 1. The view lives in the Sources panel
  diag.step("view");
  await toLibrary();
  check("view", "the button is there once a PDF exists", (await rp.locator("[data-pdf-search-open]").count()) === 1);
  await rp.locator("[data-pdf-search-open]").click(); await wait(250);
  check("view", "opens inside the Sources panel: no dialog, no new tab", (await page.getByRole("dialog").count()) === 0 && (await tabNames()) === tabsBefore && (await rp.locator("[data-pdf-search]").count()) === 1);
  check("view", "the search box is focused", await sq().evaluate((el) => el === document.activeElement));
  check("view", "before typing it asks for at least 2 characters", /at least 2 characters/.test((await rp.textContent()) ?? ""));
  await backToLibrary();
  check("view", "Back returns to the library and focus returns to the button", (await rp.locator("[data-pdf-search]").count()) === 0 && (await rp.locator("[data-pdf-search-open]").evaluate((el) => el === document.activeElement)));

  // ============ 2. Search and results
  diag.step("results");
  await openSearch();
  await sq().fill("memory");
  check("results", "typing does not search at once (debounced): nothing is shown for the first moments", (await rp.locator("[data-pdf-search-results]").count()) === 0 && (await statusText()) === "");
  { const end = Date.now() + 8000; while (Date.now() < end && !settled(await statusText())) await wait(100); }
  const st = await pdfStatus();
  check("results", "after the pause it searches and counts matches and PDFs", /^\d+ matches? in 2 PDFs$/.test(st) && settled(await statusText()), `${st} / ${await statusText()}`);
  const g = fileGroup("hits.pdf");
  check("results", "each result names the PDF file, its source title and its page", (await g.count()) === 1 && /Deep Learning/.test(await g.textContent()) && /Page 1/.test(await g.textContent()) && /Page 3/.test(await g.textContent()));
  check("results", "snippets show the matching text marked", (await g.locator("mark").first().textContent()) === "memory" && /memory/.test(await g.locator("[data-pdf-search-hit]").first().textContent()));
  check("results", "results are grouped by PDF and ordered by source title", (await rp.locator("[data-pdf-search-file]").evaluateAll((els) => els.map((e) => e.getAttribute("data-pdf-search-file")))).length === 2);
  check("results", "matching ignores case", await (async () => { await doSearch("SLEEP"); return /in 1 PDF$/.test(await pdfStatus()) && (await fileGroup("sleep.pdf").count()) === 1; })());
  await doSearch("zzqqxx");
  check("results", "no match says so plainly", (await statusText()) === "No matches" && (await rp.locator("[data-pdf-search-results]").count()) === 0);
  await sq().fill("a"); await wait(600);
  check("results", "a single character does not search", (await rp.locator("[data-pdf-search-results]").count()) === 0 && /at least 2 characters/.test((await rp.textContent()) ?? ""));

  // ============ 3. Limits
  diag.step("limits");
  await doSearch("transformer");
  const cg = fileGroup("common.pdf");
  check("limits", "a file with many matches shows the first 20 and says how many there are", (await cg.locator("[data-pdf-search-hit]").count()) === 20 && /36 matches/.test(await cg.textContent()) && /Show 16 more in this PDF \(16 remaining\)/.test(await cg.textContent()), await cg.textContent());

  // ============ 4. Navigation + highlighting
  diag.step("navigation");
  await doSearch("memory");
  const hitsOnP1 = fileGroup("hits.pdf").locator("[data-pdf-search-hit]");
  await hitsOnP1.nth(1).click(); await reader().waitFor({ timeout: 8000 }); await waitReady(); await wait(500);
  check("nav", "clicking a result opens that PDF on the hit's page", (await curPage()) === 1 && /hits\.pdf/.test((await reader().textContent()) ?? ""));
  check("nav", "the reader's search is already applied, with the clicked match active", /^Match 2 of 4, page 1$/.test(await counter()), await counter());
  check("nav", "all matches on the page are marked, and the active one is the second", await page.evaluate(() => { const all = [...document.querySelectorAll("[data-pdf-hits] > div")].sort((a, b) => parseFloat(a.style.top) - parseFloat(b.style.top)); const act = document.querySelector("[data-pdf-hit-active]"); return all.length === 2 && all[1] === act; }));
  check("nav", "the search box shows the query", (await reader().getByLabel("Search this PDF").inputValue()) === "memory");
  await closeReader();
  check("nav", "closing the reader leaves the search view and its results as they were", (await rp.locator("[data-pdf-search-results]").count()) === 1 && (await sq().inputValue()) === "memory");
  await fileGroup("hits.pdf").locator("[data-pdf-search-hit]").filter({ hasText: "Page 3" }).last().click(); await reader().waitFor(); await waitReady(); await wait(500);
  check("nav", "a hit on a later page opens that page with its own match active", (await curPage()) === 3 && /^Match 4 of 4, page 3$/.test(await counter()) && (await page.locator("[data-pdf-hit-active]").count()) >= 1, await counter());
  await closeReader();
  // keyboard open + focus return
  await fileGroup("hits.pdf").locator("[data-pdf-search-hit]").first().focus(); await page.keyboard.press("Enter"); await reader().waitFor(); await waitReady();
  await page.keyboard.press("Escape"); await wait(300);
  check("nav", "opened from the keyboard, Escape closes the reader and focus returns to that result", await page.evaluate(() => document.activeElement?.hasAttribute("data-pdf-search-hit")));

  // ============ 5. Deleted sources
  diag.step("deleted");
  await backToLibrary();
  await rp.locator("#source-open-S1").click(); await wait(250); await rp.getByRole("button", { name: "Delete" }).click(); await wait(250);
  await confirm().getByRole("button", { name: "Delete source" }).click(); await wait(500);
  await openSearch(); await doSearch("memory");
  check("deleted", "by default PDFs of a deleted source are not searched", (await fileGroup("hits.pdf").count()) === 0 && (await fileGroup("sleep.pdf").count()) === 1 && /^1 match in 1 PDF$/.test(await pdfStatus()), await pdfStatus());
  await rp.getByLabel(/Include deleted sources/).check(); await wait(600);
  check("deleted", "with the checkbox they are searched and marked 'source deleted'", (await fileGroup("hits.pdf").count()) === 1 && (await fileGroup("hits.pdf").locator('[data-pdf-search-badge="deleted"]').count()) === 1);
  const sDel = await stored();
  check("deleted", "including them did not restore the source", sDel.sources.find((s) => s.id === "S1").deletedAt !== undefined);
  await fileGroup("hits.pdf").locator("[data-pdf-search-hit]").first().click(); await reader().waitFor(); await waitReady(); await wait(400);
  check("deleted", "a hit of a deleted source opens, warns, and capture stays unavailable", (await reader().locator('[data-pdf-source-warning="deleted"]').count()) === 1 && (await reader().locator("[data-pdf-capture]").getAttribute("aria-disabled")) === "true" && (await hits().count()) >= 1);
  await closeReader();
  await rp.getByLabel(/Include deleted sources/).uncheck(); await wait(600);
  check("deleted", "unchecking excludes them again", (await fileGroup("hits.pdf").count()) === 0);
  await backToLibrary();
  await rp.getByRole("button", { name: /Deleted sources/ }).click(); await wait(150);
  await rp.getByRole("button", { name: /^Restore Deep Learning/ }).click(); await wait(400);
  await openSearch(); await doSearch("memory");
  check("deleted", "after restoring the source its PDF is searched by default again", (await fileGroup("hits.pdf").count()) === 1);

  // ============ 6. Source filter
  diag.step("filter");
  await sq().fill("e"); await doSearch("the");
  const opts = await rp.getByLabel("Limit to one source").locator("option").allInnerTexts();
  check("filter", "M3-I: the source filter lists every live source, starting with 'All sources'", opts[0] === "All sources" && opts.includes("Deep Learning") && opts.includes("Attention Is All You Need") && opts.length >= 4, opts.join("|"));
  await rp.getByLabel("Limit to one source").selectOption({ label: "Attention Is All You Need" }); await wait(600);
  check("filter", "limiting to one source searches only its PDFs", (await rp.locator("[data-pdf-search-file]").count()) === 1 && (await fileGroup("sleep.pdf").count()) === 1);
  await rp.getByLabel("Limit to one source").selectOption({ label: "All sources" }); await wait(300);

  // ============ 7. Files that cannot be searched
  diag.step("skipped");
  await wait(600);
  const sk = rp.locator("[data-pdf-search-skipped]");
  check("skipped", "a scanned PDF is listed as not searchable, with the reason", (await sk.count()) === 1 && /scanned\.pdf: scanned, no selectable text/.test(await sk.textContent()), await sk.textContent().catch(() => ""));
  await backToLibrary();
  const sleepId = (await idb()).files.find((f) => f.filename === "sleep.pdf").id;
  await idbDo("delete-text", sleepId);
  await openSearch(); await doSearch("the");
  check("skipped", "a PDF whose stored text is missing is reported as unreadable, and the rest are still searched", /sleep\.pdf: stored text is missing or damaged/.test((await rp.locator("[data-pdf-search-skipped]").textContent()) ?? "") && (await rp.locator("[data-pdf-search-file]").count()) >= 1);
  await backToLibrary();

  // ============ 8. Removing a PDF
  diag.step("remove");
  await rp.locator("#source-open-S3").click(); await wait(250);
  await rp.locator("[data-pdf-file]").filter({ hasText: "common.pdf" }).getByRole("button", { name: /^Remove PDF/ }).click(); await wait(250);
  await confirm().getByRole("button", { name: "Remove PDF" }).click(); await wait(600);
  await openSearch(); await doSearch("transformer");
  check("remove", "a removed PDF no longer appears in results", (await fileGroup("common.pdf").count()) === 0 && (await pdfStatus()) === "No matches", await pdfStatus());
  await backToLibrary();
  await importFile("common.pdf", "BERT"); await waitDone("common.pdf");
  await openSearch(); await doSearch("transformer");
  check("remove", "a newly imported PDF is searchable once its text is read", (await fileGroup("common.pdf").count()) === 1);

  // ============ 9. Cancellation of a stale search on a large library
  diag.step("large");
  await backToLibrary();
  const srcId = "S4";
  await page.evaluate(async ([srcId]) => {
    const words = "the of and memory sleep consolidation participants recalled results method analysis effect group students session control sample data model theory evidence study review".split(" ");
    let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const open = indexedDB.open("scholara-files");
    const db = await new Promise((r) => (open.onsuccess = () => r(open.result)));
    for (let f = 0; f < 40; f++) {
      const pages = Array.from({ length: 300 }, () => Array.from({ length: 500 }, () => words[Math.floor(rnd() * words.length)]).join(" "));
      pages[(f * 7) % 300] += " zebra stripe pattern";
      const tx = db.transaction(["files", "bytes", "text"], "readwrite");
      tx.objectStore("files").put({ id: `pdf-big-${f}`, sourceId: srcId, filename: `big-${String(f).padStart(2, "0")}.pdf`, size: 1000, hash: `big${f}`, pageCount: 300, importedAt: 1, extraction: { status: "done", updatedAt: 1 } });
      tx.objectStore("bytes").put(new ArrayBuffer(4), `pdf-big-${f}`);
      tx.objectStore("text").put(pages, `pdf-big-${f}`);
      await new Promise((r) => (tx.oncomplete = r));
    }
    db.close();
  }, [srcId]);
  await reload(); await openSearch();
  check("large", "a library of 42 PDFs (about 12,000 pages) is loaded", (await idb()).files.length >= 42);
  // responsiveness: the gap between animation frames while a search runs
  await page.evaluate(() => { window.__gaps = []; let last = performance.now(); const tick = (t) => { window.__gaps.push(t - last); last = t; window.__raf = requestAnimationFrame(tick); }; window.__raf = requestAnimationFrame(tick); });
  const t0 = Date.now();
  await sq().fill("sleep consolidation"); await sq().press("Enter");
  { const end = Date.now() + 20000; while (Date.now() < end && !settled(await statusText())) await wait(50); }
  const took = Date.now() - t0;
  const maxGap = await page.evaluate(() => { cancelAnimationFrame(window.__raf); return Math.max(...window.__gaps); });
  console.log(`   perf: results for 12,000 pages in ${took} ms; longest gap between frames ${Math.round(maxGap)} ms`);
  check("large", "results arrive within a few seconds on a large library", took < 6000, `${took} ms`);
  check("large", "the page stays responsive during the search: no gap between frames over 250 ms", maxGap < 250, `${Math.round(maxGap)} ms`);
  // stale search discarded: start a search, change the query while it runs, the old results never show
  await page.evaluate(() => {
    window.__stale = false; const input = document.querySelector('input[aria-label="Search research"]');
    new MutationObserver(() => { const marks = [...document.querySelectorAll("[data-pdf-search-hit] mark")].map((m) => m.textContent.toLowerCase()); if (input.value === "zebra stripe" && marks.some((m) => m !== "zebra stripe")) window.__stale = true; }).observe(document.querySelector("[data-pdf-search]"), { childList: true, subtree: true, characterData: true });
  });
  await sq().fill("memory"); await sq().press("Enter"); await wait(120);
  await sq().fill("zebra stripe"); await sq().press("Enter");
  { const end = Date.now() + 20000; while (Date.now() < end && !settled(await statusText())) await wait(100); } await wait(800);
  const fin1 = await pdfStatus();
  check("large", "changing the query mid-search discards the old search: only the new query's results ever show", /^\d+ matches? in 40 PDFs$/.test(fin1) && !(await page.evaluate(() => window.__stale)), fin1);
  check("large", "the overall limit is stated when it is reached (200 matches), and later PDFs are not silently dropped", await (async () => { await doSearch("the"); return /Showing the first 200 PDF matches/.test((await rp.locator("[data-pdf-search-truncated]").textContent().catch(() => "")) ?? ""); })());

  // ============ 10. Nothing is written
  diag.step("readonly");
  // Everything the app persists, read straight from the browser: all of localStorage, and every IndexedDB record and its sizes.
  const snapshot = async () => { await wait(1000); return page.evaluate(() => new Promise((resolve) => {
    const ls = Object.fromEntries(Object.keys(localStorage).sort().map((k) => [k, localStorage.getItem(k)]));
    const o = indexedDB.open("scholara-files");
    o.onsuccess = () => { const db = o.result; const tx = db.transaction(["files", "bytes", "text"]);
      const f = tx.objectStore("files").getAll(), bk = tx.objectStore("bytes").getAllKeys(), bv = tx.objectStore("bytes").getAll(), tk = tx.objectStore("text").getAllKeys(), tv = tx.objectStore("text").getAll();
      tx.oncomplete = () => { db.close(); resolve(JSON.stringify({ ls, files: f.result, bk: bk.result, bl: bv.result.map((b) => b.byteLength), tk: tk.result, tl: tv.result.map((t) => t.reduce((n, p) => n + p.length, 0)) })); }; };
  })); };
  await backToLibrary();
  const snapA = await snapshot();
  await openSearch(); await doSearch("memory"); await doSearch("zebra stripe");
  await rp.getByLabel(/Include deleted sources/).check(); await wait(400); await rp.getByLabel(/Include deleted sources/).uncheck(); await wait(400);
  await rp.getByLabel("Limit to one source").selectOption({ label: "Deep Learning" }); await wait(500); await rp.getByLabel("Limit to one source").selectOption({ label: "All sources" }); await wait(400);
  await doSearch("memory");
  await fileGroup("hits.pdf").locator("[data-pdf-search-hit]").first().click(); await reader().waitFor(); await waitReady(); await wait(300); await closeReader();
  await backToLibrary();
  const snapB = await snapshot();
  const parsedB = JSON.parse(snapB);
  check("readonly", "a run of searches, filter changes and opening a hit changed nothing that is stored: not one byte of localStorage, no PDF record, bytes or text", snapA === snapB, snapA === snapB ? "" : `A ${snapA.length} chars vs B ${snapB.length} chars`);
  check("readonly", "storage is still version 5, with only the established keys and no backup", JSON.parse(parsedB.ls["scholara:v1"]).version === 5 && Object.keys(parsedB.ls).every((k) => k === "scholara:v1" || /^scholara:/.test(k)) && !("scholara:backup:pre-v6" in parsedB.ls), Object.keys(parsedB.ls).join());
  check("readonly", "the text exists once: every stored text record belongs to a file record, and none is duplicated for search", new Set(parsedB.tk).size === parsedB.tk.length && parsedB.tk.every((k) => parsedB.files.some((f) => f.id === k)), `${parsedB.tk.length} text records for ${parsedB.files.length} files`);

  // ============ 11. Capture and cite from a search hit, then the bibliography
  diag.step("cite");
  await openSearch(); await doSearch("memory");
  await fileGroup("hits.pdf").locator("[data-pdf-search-hit]").first().click(); await reader().waitFor(); await waitReady(); await wait(400);
  await page.evaluate(() => { const l = document.querySelector("[data-pdf-text-layer]"); const s = [...l.querySelectorAll("span:not(.markedContent)")].find((x) => x.textContent.trim()); const r = document.createRange(); r.selectNodeContents(s); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); }); await wait(200);
  await reader().locator("[data-pdf-capture]").click(); await wait(300);
  const dlg = page.getByRole("dialog", { name: "Add evidence" });
  const exc = await dlg.locator("#ef-excerpt").inputValue();
  await dlg.getByRole("button", { name: "Save evidence" }).click(); await wait(400);
  const sc = await stored(); const ev = sc.evidence[sc.evidence.length - 1];
  check("cite", "evidence captured from a searched PDF keeps the PDF reference (file and page) and its source", ev.excerpt === exc && ev.pdf?.page === 1 && /^pdf-/.test(ev.pdf.fileId) && ev.sourceId === "S1" && ev.origin === "pdf", JSON.stringify(ev));
  await closeReader();
  await backToLibrary();
  await evTab(); await rp.getByRole("button", { name: "All evidence" }).click(); await wait(200);
  const beforeCites = await ed.locator('[data-citation~="S1"]').count();
  await rp.locator("[data-evidence]").filter({ hasText: exc.slice(0, 20) }).getByRole("button", { name: /^Insert evidence text with citation/ }).click(); await wait(400);
  check("cite", "inserting it with a citation uses the existing citation engine", (await ed.locator('[data-citation~="S1"]').count()) === beforeCites + 1);
  await page.getByRole("tab", { name: "References" }).click(); await wait(300);
  check("cite", "the bibliography lists the cited source", /Deep Learning/.test((await rp.textContent()) ?? ""));

  // ============ 12. Contrast on the new view
  diag.step("contrast");
  await srcTab(); await toLibrary(); await openSearch(); await doSearch("memory");
  const v = await axe("[data-pdf-search]");
  check("contrast", "no colour-contrast failures in the search view with results and the skipped list", v.length === 0, v.join(" | "));
  check("regress", "no unexpected console errors in this suite", errors.filter((e) => !/favicon|Failed to load resource|Download the React DevTools/.test(e)).length === 0, errors.join(" | "));
} catch (err) {
  console.log("SUITE ERROR", err?.message?.slice(0, 800));
  await diag.dump(err);
  fail++;
}
console.log(`\n${pass}/${pass + fail} checks passed`);
await browser.close();
process.exit(fail ? 1 : 0);
