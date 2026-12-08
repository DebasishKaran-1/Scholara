import { launch, BROWSER, MOD } from "./launch.mjs";
import { attachDiagnostics } from "./diag.mjs";
import { fileURLToPath } from "node:url";
import { writeFileSync, rmSync } from "node:fs";
const APP = process.env.APP_URL ?? "http://localhost:3000";
const fx = (n) => fileURLToPath(new URL(`./fixtures/${n}`, import.meta.url));
let pass = 0, fail = 0; const errors = []; let diag = { checked() {}, step() {}, dump: async () => {} };
const check = (tc, name, ok, detail = "") => { diag.checked(`[${tc}] ${name} => ${ok ? "PASS" : "FAIL"}`); ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"} [${tc}] ${name}${!ok && detail ? " :: " + String(detail).slice(0, 700) : ""}`); };
const { browser, ctx, page } = await launch();
diag = attachDiagnostics(page, "e2e11-pdf", BROWSER);
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 240)); });
page.on("pageerror", (e) => errors.push("pageerror: " + e.message.slice(0, 240)));
// Playwright will not take an in-memory buffer over 50 MB, so the oversize file is a real file on disk (removed at the end).
const HUGE = fx("huge.pdf");
writeFileSync(HUGE, Buffer.alloc(50 * 1024 * 1024 + 1, 0x20));
const side = page.locator('aside[aria-label="Navigation and documents"]');
const rp = page.locator('aside[aria-label="Research assistant"]');
const ed = page.locator(".ProseMirror");
const wait = (ms) => page.waitForTimeout(ms);
const stored = async () => { await wait(950); return page.evaluate(() => JSON.parse(localStorage.getItem("scholara:v1") ?? "null")); };
const openDoc = async (t) => { await side.getByRole("button", { name: t, exact: true }).click(); await wait(350); };

/** Reads the IndexedDB store directly, so persistence is checked without going through the app's own code. */
const idb = () => page.evaluate(() => new Promise((resolve, reject) => {
  const open = indexedDB.open("scholara-files");
  open.onerror = () => reject(open.error);
  open.onsuccess = () => {
    const db = open.result;
    const tx = db.transaction(["files", "bytes", "text"]);
    const f = tx.objectStore("files").getAll(), bk = tx.objectStore("bytes").getAllKeys(), bv = tx.objectStore("bytes").getAll(), tk = tx.objectStore("text").getAllKeys(), tv = tx.objectStore("text").getAll();
    tx.oncomplete = () => { db.close(); resolve({ files: f.result, byteKeys: bk.result, byteLens: bv.result.map((b) => b.byteLength), textKeys: tk.result, texts: tv.result }); };
    tx.onerror = () => reject(tx.error);
  };
}));
/** Edits the store directly (to simulate damage). `fn` runs inside the page with the open db. */
const idbDo = (kind, id, value) => page.evaluate(([kind, id, value]) => new Promise((resolve, reject) => {
  const open = indexedDB.open("scholara-files");
  open.onsuccess = () => {
    const db = open.result;
    const tx = db.transaction(["files", "bytes", "text"], "readwrite");
    if (kind === "corrupt-bytes") tx.objectStore("bytes").put(new TextEncoder().encode("garbage that is not a pdf").buffer, id);
    if (kind === "delete-bytes") tx.objectStore("bytes").delete(id);
    if (kind === "put-file") tx.objectStore("files").put(value);
    if (kind === "put-bytes") tx.objectStore("bytes").put(new Uint8Array(value).buffer, id);
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => reject(tx.error);
  };
}), [kind, id, value]);
const getBytesArray = (id) => page.evaluate((id) => new Promise((resolve) => { const o = indexedDB.open("scholara-files"); o.onsuccess = () => { const r = o.result.transaction("bytes").objectStore("bytes").get(id); r.onsuccess = () => { o.result.close(); resolve([...new Uint8Array(r.result)]); }; }; }), id);
const waitStatus = async (status, { name, ms = 12000 } = {}) => {
  const end = Date.now() + ms; let last = null;
  while (Date.now() < end) { const d = await idb(); last = d.files.map((f) => `${f.filename}:${f.extraction.status}`); if (d.files.some((f) => (!name || f.filename === name) && f.extraction.status === status)) return true; await wait(150); }
  console.log("   waitStatus last:", last); return false;
};
const freshStart = async () => {
  await wait(1300);
  await page.evaluate(() => localStorage.clear());
  await page.evaluate(() => new Promise((r) => { const q = indexedDB.deleteDatabase("scholara-files"); q.onsuccess = q.onerror = q.onblocked = () => r(); }));
  await page.reload(); await page.waitForSelector(".ProseMirror"); await wait(900);
  // A fresh app has not saved anything yet. A keystroke and its undo make it write the seed data, so tests can read it back.
  await ed.click({ position: { x: 5, y: 5 } }); await page.keyboard.type("x"); await page.keyboard.press("Backspace");
};
const reload = async () => { await wait(300); await page.reload(); await page.waitForSelector(".ProseMirror"); await wait(900); };

const srcTab = async () => { await page.getByRole("tab", { name: "Sources" }).click(); await wait(150); };
const evTab = async () => { await page.getByRole("tab", { name: "Evidence" }).click(); await wait(200); };
const importDlg = () => page.getByRole("dialog", { name: "Import PDF" });
/** Opens the import dialog from the Sources tab (list view), optionally for the open source's page. */
async function openImport() {
  await srcTab();
  const back = rp.getByRole("button", { name: /^Back to/ });
  if (await back.count()) { await back.click(); await wait(150); }
  await rp.getByRole("button", { name: "Import PDF" }).first().click(); await wait(250);
}
async function chooseExisting(query) {
  const d = importDlg();
  await page.getByRole("combobox", { name: "Search sources for this PDF" }).fill(query);
  await page.keyboard.press("Enter"); await wait(150);
  return d;
}
/** Runs a whole import. Returns "ok", or the error text. The dialog is closed again on success. */
async function importFile(file, { source, fresh } = {}) {
  await openImport();
  const d = importDlg();
  await d.locator('input[type=file]').setInputFiles(typeof file === "string" ? (file.startsWith("/") ? file : fx(file)) : file);
  if (fresh) {
    await d.getByRole("button", { name: "New source" }).click();
    await d.getByLabel(/^Title/).fill(fresh.title);
    if (fresh.authors) await d.getByLabel(/^Authors/).fill(fresh.authors);
    if (fresh.year !== undefined) await d.getByLabel("Year").fill(String(fresh.year));
  } else if (source) await chooseExisting(source);
  await d.getByRole("button", { name: "Import PDF" }).click();
  const outcome = await Promise.race([
    page.waitForSelector("[data-pdf-import-done]", { timeout: 15000 }).then(() => "ok"),
    page.waitForSelector("[data-pdf-import-error]", { timeout: 15000 }).then(async () => "error"),
  ]).catch(() => "timeout");
  if (outcome === "ok") { await d.getByRole("button", { name: "Done" }).click(); await wait(200); return "ok"; }
  return outcome === "error" ? (await d.locator("[data-pdf-import-error]").innerText()).trim() : "timeout";
}
const closeImport = async () => { if (await importDlg().count()) { await importDlg().getByRole("button", { name: "Cancel" }).click(); await wait(150); } };
async function sourceDetail(id) {
  await srcTab();
  const back = rp.getByRole("button", { name: /^Back to/ });
  if (await back.count()) { await back.click(); await wait(150); }
  await rp.getByRole("button", { name: /^Library/ }).click(); await wait(200);
  await rp.locator(`#source-open-${id}`).click(); await wait(250);
}
const reader = () => page.locator("[data-pdf-reader]");
const waitReady = () => page.waitForSelector('[data-pdf-reader][data-pdf-page-state="ready"]', { timeout: 15000 });
const curPage = async () => Number(await reader().getAttribute("data-pdf-current-page"));
async function openFromDetail(filename) {
  await rp.locator("[data-pdf-file]").filter({ hasText: filename }).getByRole("button", { name: /^Open PDF/ }).click();
  await reader().waitFor({ timeout: 8000 }); await wait(200);
}
const closeReader = async () => { await reader().getByRole("button", { name: "Close PDF reader" }).click(); await wait(250); };
const layerText = async () => (await page.locator("[data-pdf-text-layer]").textContent()) ?? "";
/** Selects from the first to the last of the given text-layer spans (by index among spans that hold text). */
const selectSpans = (from, to) => page.evaluate(([from, to]) => {
  const layer = document.querySelector("[data-pdf-text-layer]");
  const spans = [...layer.querySelectorAll("span:not(.markedContent)")].filter((s) => s.textContent.trim());
  const a = spans[from], b = spans[to];
  const r = document.createRange(); r.setStart(a.firstChild, 0); r.setEnd(b.firstChild, b.textContent.length);
  const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
}, [from, to]);
const evDlg = () => page.getByRole("dialog", { name: /^(Add|Edit) evidence$/ });
const confirm = () => page.getByRole("alertdialog");
const cards = () => rp.locator("[data-evidence]");

try {
  await page.goto(APP); await page.waitForSelector(".ProseMirror"); await freshStart();

  // ============ 1. Validation: nothing invalid is ever stored
  diag.step("validation");
  await openImport();
  let d = importDlg();
  check("dialog", "Import PDF opens a modal with a file chooser, the size limit and 'stored in this browser only'", (await d.count()) === 1 && (await d.locator('input[type=file]').count()) === 1 && /50 MB/.test(await d.textContent()) && /browser only/.test(await d.textContent()));
  await d.getByRole("button", { name: "Import PDF" }).click(); await wait(150);
  check("dialog", "submitting without a file says so", /Choose a PDF file first/.test(await d.locator("[data-pdf-import-error]").textContent()));
  await page.keyboard.press("Escape"); await wait(200);
  check("kb", "Escape closes the import dialog", (await importDlg().count()) === 0);
  const before = await stored(); const nSources = before.sources.length;

  const bad = [
    ["unsupported type", { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("plain text") }, /not a PDF/i],
    ["a text file named .pdf", "fake.pdf", /contents are not a PDF/i],
    ["an empty file", "empty.pdf", /empty/i],
    ["a malformed PDF", "malformed.pdf", /damaged or not readable/i],
    ["a password-protected PDF", "encrypted.pdf", /password-protected/i],
    ["a file over the limit", HUGE, /larger than the 50 MB limit/i],
  ];
  for (const [label, file, re] of bad) {
    const out = await importFile(file, { source: "Attention" });
    check("validate", `${label}: refused with a clear message`, re.test(out), out);
    await closeImport();
  }
  const afterBad = await idb();
  check("validate", "after every refusal nothing was stored: no file, no bytes, no text", afterBad.files.length === 0 && afterBad.byteKeys.length === 0 && afterBad.textKeys.length === 0, JSON.stringify(afterBad.files));
  check("validate", "and the library is unchanged", (await stored()).sources.length === nSources);

  // ============ 2. A valid, text-based PDF
  diag.step("valid import");
  const t0 = Date.now();
  let out = await importFile("sleep.pdf", { source: "Attention" });
  check("import", "a valid text PDF imports, with a success state", out === "ok", out);
  let db = await idb();
  const f1 = db.files[0];
  check("import", "stored with filename, size, page count, hash, source and import time", db.files.length === 1 && f1.filename === "sleep.pdf" && f1.size === 1439 && f1.pageCount === 3 && /^[0-9a-f]{64}$/.test(f1.hash) && f1.sourceId === "S2" && f1.importedAt >= t0 && /^pdf-/.test(f1.id), JSON.stringify(f1));
  check("import", "the exact bytes are stored (size matches the file)", db.byteKeys[0] === f1.id && db.byteLens[0] === 1439);
  check("extract", "the text is extracted in the background and the file ends as 'done'", await waitStatus("done", { name: "sleep.pdf" }));
  db = await idb();
  check("extract", "text is kept per page, in order, with boundaries", db.texts[0].length === 3 && /Sleep consolidates memory/.test(db.texts[0][0]) && /120 undergraduate students/.test(db.texts[0][1]) && /p < \.05/.test(db.texts[0][2]) && !/students/.test(db.texts[0][0]), JSON.stringify(db.texts[0]));
  check("extract", "the page count with text is recorded", db.files[0].extraction.pagesWithText === 3);
  const s1 = await stored();
  check("storage", "the main payload is still version 5 and holds no PDF data", s1.version === 5 && !JSON.stringify(s1).includes("scholara-files") && !("pdfs" in s1) && !JSON.stringify(s1).includes(f1.hash));
  const keys = await page.evaluate(() => Object.keys(localStorage).sort());
  check("storage", "no new localStorage keys and no pre-v6 backup were created", keys.every((k) => ["scholara:v1"].includes(k)), keys.join(","));
  await sourceDetail("S2");
  check("detail", "the source's page lists the PDF with its pages, size and text status", (await rp.locator("[data-source-pdfs]").textContent()).includes("sleep.pdf") && /3 pages/.test(await rp.locator("[data-source-pdfs]").textContent()) && (await rp.locator('[data-pdf-status="done"]').count()) === 1);
  await rp.getByRole("button", { name: /^Back to/ }).click(); await wait(150);
  check("detail", "the library row shows a PDF marker for that source only", (await rp.locator("[data-source-has-pdf]").count()) === 1 && (await rp.locator("#source-S2 [data-source-has-pdf]").count()) === 1);
  const s1bSource = (await stored()).sources.find((s) => s.id === "S1");
  check("detail", "a source without a PDF is untouched and shows no PDF", !!s1bSource && (await rp.locator("#source-S1 [data-source-has-pdf]").count()) === 0);

  // ============ 3. Duplicates and second files
  diag.step("duplicates");
  out = await importFile("sleep.pdf", { source: "Deep Learning" });
  check("duplicate", "the same file for another source is refused as already imported", /already imported as .sleep\.pdf./i.test(out), out);
  check("duplicate", "the refusal names the owning source and offers to open the existing PDF", /Attention Is All You Need/.test(await importDlg().textContent()) && (await importDlg().getByRole("button", { name: "Open the existing PDF" }).count()) === 1);
  await importDlg().getByRole("button", { name: "Open the existing PDF" }).click();
  await reader().waitFor({ timeout: 8000 }); await waitReady();
  check("duplicate", "'Open the existing PDF' opens the existing file (page 1)", (await reader().getAttribute("data-pdf-file")) === f1.id && (await curPage()) === 1);
  await closeReader();
  // Same bytes under another name
  const sleepBytes = (await getBytesArray(f1.id));
  out = await importFile({ name: "renamed-copy.pdf", mimeType: "application/pdf", buffer: Buffer.from(sleepBytes) }, { source: "Attention" });
  check("duplicate", "identical content under another file name is still a duplicate", /already imported/i.test(out), out);
  await closeImport();
  db = await idb();
  check("duplicate", "the first PDF was not overwritten and nothing was added", db.files.length === 1 && db.files[0].filename === "sleep.pdf" && db.files[0].id === f1.id && db.byteLens[0] === 1439);
  out = await importFile("other.pdf", { source: "Attention" });
  check("multi", "a different PDF for the same source is added next to the first", out === "ok", out);
  db = await idb();
  check("multi", "the source now has two PDFs and the first is untouched", db.files.length === 2 && db.files.filter((f) => f.sourceId === "S2").length === 2 && db.files.find((f) => f.id === f1.id).filename === "sleep.pdf" && db.files.find((f) => f.id === f1.id).hash === f1.hash);
  await waitStatus("done", { name: "other.pdf" });

  // ============ 4. New source during import
  diag.step("new source");
  const before2 = (await stored()).sources.length;
  // Invalid new source: title empty, valid new PDF
  out = await importFile({ name: "third.pdf", mimeType: "application/pdf", buffer: Buffer.from(await getBytesArray(f1.id)) }, { fresh: { title: "" } });
  check("newsrc", "an empty title is refused, with the field flagged", /Check the new source/.test(out) && (await importDlg().locator("[role=alert]").filter({ hasText: /title/i }).count()) >= 1, out);
  await closeImport();
  check("newsrc", "a refused new source creates neither a source nor a PDF", (await stored()).sources.length === before2 && (await idb()).files.length === 2);
  out = await importFile("malformed.pdf", { fresh: { title: "Ghost Source" } });
  check("newsrc", "a PDF that fails to import does not leave its new source behind", /damaged/i.test(out) && !(await stored()).sources.some((s) => s.title === "Ghost Source"), out);
  await closeImport();
  out = await importFile("blank.pdf", { fresh: { title: "Sleep Study Notes", authors: "Ada Lovelace\nAlan Turing", year: 2021 } });
  check("newsrc", "a new source and its PDF are created together", out === "ok", out);
  const s2 = await stored();
  const made = s2.sources.find((s) => s.title === "Sleep Study Notes");
  db = await idb();
  const blankRec = db.files.find((f) => f.filename === "blank.pdf");
  check("newsrc", "the source has the typed authors and year, and the PDF points at it", !!made && made.year === 2021 && made.authors.length === 2 && made.authors[1].family === "Turing" && blankRec.sourceId === made.id, JSON.stringify(made));
  check("empty", "a blank PDF imports (it has pages) and ends as 'no-text' with no text invented", await waitStatus("no-text", { name: "blank.pdf" }));
  db = await idb();
  check("empty", "its stored text is empty for every page", db.texts[db.textKeys.indexOf(blankRec.id)].every((t) => t === "") && db.texts[db.textKeys.indexOf(blankRec.id)].length === 2);

  // ============ 5. Scanned PDF
  diag.step("scanned");
  out = await importFile("scanned.pdf", { source: "BERT" });
  check("scanned", "a scanned PDF imports", out === "ok", out);
  check("scanned", "it is recorded as 'no-text' (OCR needed), not 'done'", await waitStatus("no-text", { name: "scanned.pdf" }));
  await sourceDetail("S3");
  check("scanned", "the source page says honestly that OCR would be needed", /OCR needed/.test(await rp.locator('[data-pdf-status="no-text"]').textContent()));
  await openFromDetail("scanned.pdf"); await waitReady();
  check("scanned", "the reader shows the pages and an unsupported/OCR message", /OCR/.test(await reader().locator("[data-pdf-text-status]").textContent()) && /no selectable text/i.test(await reader().locator("[data-pdf-text-status]").textContent()));
  check("scanned", "search is disabled and capture is unavailable", (await reader().getByLabel("Search this PDF").isDisabled()) && (await reader().locator("[data-pdf-capture]").getAttribute("aria-disabled")) === "true");
  check("scanned", "the text layer holds no text", (await layerText()).trim() === "");
  await closeReader();

  // ============ 6. Reader
  diag.step("reader");
  await sourceDetail("S2");
  await openFromDetail("sleep.pdf"); await waitReady();
  check("reader", "opens a full-window dialog with the file name, source and page count", (await page.getByRole("dialog", { name: "sleep.pdf" }).count()) === 1 && /Attention Is All You Need/.test(await reader().locator("[data-pdf-source]").textContent()) && /3 pages/.test(await reader().locator("[data-pdf-source]").textContent()));
  check("reader", "shows page 1 of 3 with a rendered canvas and its text layer", (await curPage()) === 1 && /of 3/.test(await reader().locator("[data-pdf-page-count]").textContent()) && /Sleep consolidates memory/.test(await layerText()) && (await reader().locator("canvas").count()) === 1);
  // keyboard: Tab never leaves the reader
  let escaped = false;
  for (let i = 0; i < 40; i++) { await page.keyboard.press("Tab"); if (!(await page.evaluate(() => !!document.activeElement?.closest("[data-pdf-reader]")))) { escaped = true; break; } }
  check("kb", "Tab cycles inside the reader and never reaches the page behind it", !escaped);
  const canvasInk = await reader().locator("canvas").evaluate((c) => { const x = c.getContext("2d").getImageData(0, 0, c.width, c.height).data; let dark = 0; for (let i = 0; i < x.length; i += 4) if (x[i] < 100) dark++; return dark; });
  check("reader", "the canvas actually has the page's ink drawn on it", canvasInk > 200, canvasInk);
  check("reader", "Previous is disabled on page 1", await reader().getByRole("button", { name: "Previous page" }).isDisabled());
  await reader().getByRole("button", { name: "Next page" }).click(); await waitReady();
  check("reader", "Next goes to page 2, whose text is shown", (await curPage()) === 2 && /undergraduate students/.test(await layerText()) && !/Sleep consolidates/.test(await layerText()));
  await reader().getByRole("button", { name: "Previous page" }).click(); await waitReady();
  check("reader", "Previous returns to page 1", (await curPage()) === 1);
  const pg = reader().getByLabel("Page number");
  await pg.fill("3"); await pg.press("Enter"); await waitReady();
  check("reader", "typing a page number and pressing Enter goes there", (await curPage()) === 3 && /Discussion follows/.test(await layerText()));
  check("reader", "Next is disabled on the last page", await reader().getByRole("button", { name: "Next page" }).isDisabled());
  await pg.fill("99"); await pg.press("Enter"); await wait(200); await waitReady();
  check("reader", "an out-of-range page is clamped to the last page, with a notice", (await curPage()) === 3 && /pages 1 to 3/.test(await reader().locator("[data-pdf-notice]").textContent()));
  await pg.fill("1"); await pg.press("Enter"); await waitReady();
  const z0 = Number(await reader().getAttribute("data-pdf-scale"));
  await reader().getByRole("button", { name: "Zoom in" }).click(); await waitReady();
  const z1 = Number(await reader().getAttribute("data-pdf-scale"));
  await reader().getByRole("button", { name: "Zoom out" }).click(); await reader().getByRole("button", { name: "Zoom out" }).click(); await waitReady();
  const z2 = Number(await reader().getAttribute("data-pdf-scale"));
  check("reader", "zoom out/in change the scale in steps and the percentage shown", z1 > z0 - 0.001 && z2 < z0 && /%$/.test(await reader().locator("[data-pdf-zoom]").textContent()), `${z0} ${z1} ${z2}`);
  const wBefore = await reader().locator("canvas").evaluate((c) => c.getBoundingClientRect().width);
  await reader().getByRole("button", { name: "Fit page width" }).click(); await waitReady();
  const wFit = await reader().locator("canvas").evaluate((c) => c.getBoundingClientRect().width);
  const wBox = await reader().locator("canvas").evaluate((c) => c.closest(".overflow-auto").clientWidth);
  check("reader", "Fit page width sizes the page to the window, and the fit button shows it is on", wFit > wBefore && wFit <= wBox && (await reader().getByRole("button", { name: "Fit page width" }).getAttribute("aria-pressed")) === "true", `${wBefore} ${wFit} ${wBox}`);
  await pg.fill("1"); await pg.press("Enter");
  // search
  const q = reader().getByLabel("Search this PDF");
  await q.fill("students"); await q.press("Enter"); await waitReady();
  check("search", "searching finds the text and jumps to its page", (await curPage()) === 2 && /1 of 1/.test(await reader().locator("[data-pdf-search-count]").textContent()), await reader().locator("[data-pdf-search-count]").textContent());
  check("search", "results are listed with their page and a snippet", (await reader().locator("[data-pdf-results] li").count()) === 1 && /Page 2/.test(await reader().locator("[data-pdf-results]").textContent()));
  await q.fill("the"); await q.press("Enter"); await waitReady();
  const nMatches = await reader().locator("[data-pdf-results] li").count();
  check("search", "several matches across pages are all listed", nMatches >= 3, nMatches);
  const pagesOfMatches = await reader().locator("[data-pdf-results] li").allTextContents();
  await reader().getByRole("button", { name: "Next match" }).click(); await waitReady();
  const afterNext = await curPage();
  const expectNext = Number(pagesOfMatches[1].match(/Page (\d+)/)[1]);
  check("search", "Next match navigates to the next result's page", afterNext === expectNext, `${afterNext} vs ${expectNext}`);
  await reader().locator("[data-pdf-results] li").nth(nMatches - 1).getByRole("button").click(); await waitReady();
  check("search", "clicking a result opens its page", (await curPage()) === Number(pagesOfMatches[nMatches - 1].match(/Page (\d+)/)[1]));
  await q.fill("zebra stripes"); await q.press("Enter"); await wait(150);
  check("search", "no match is stated plainly", /No matches/.test(await reader().locator("[data-pdf-search-count]").textContent()) && (await reader().locator("[data-pdf-results]").count()) === 0);
  await q.fill("");
  await page.keyboard.press("Escape"); await wait(250);
  check("reader", "Escape closes the reader", (await reader().count()) === 0);
  // Opened with the keyboard (Safari does not focus a button on mouse click, so a mouse-opened reader has nothing to return to).
  const openBtn = rp.locator("[data-pdf-file]").filter({ hasText: "sleep.pdf" }).getByRole("button", { name: /^Open PDF/ });
  await openBtn.focus(); await page.keyboard.press("Enter"); await reader().waitFor({ timeout: 8000 }); await wait(300);
  await page.keyboard.press("Escape"); await wait(300);
  check("kb", "closing a reader that was opened from the keyboard returns focus to the button that opened it", /Open PDF sleep\.pdf/.test(await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? "")), await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 100)));

  // ============ 7. Capture
  diag.step("capture");
  const evBefore = (await stored()).evidence.length; const docBefore = await ed.innerHTML();
  await sourceDetail("S2"); await openFromDetail("sleep.pdf"); await waitReady();
  await reader().getByLabel("Page number").fill("2"); await reader().getByLabel("Page number").press("Enter"); await waitReady();
  check("capture", "capture is disabled until text is selected", (await reader().locator("[data-pdf-capture]").getAttribute("aria-disabled")) === "true");
  await selectSpans(0, 1); await wait(150);
  check("capture", "selecting text on the page enables capture", (await reader().locator("[data-pdf-capture]").getAttribute("aria-disabled")) === "false");
  await reader().locator("[data-pdf-capture]").click(); await wait(300);
  d = evDlg();
  const exc = await d.locator("#ef-excerpt").inputValue();
  check("capture", "the form opens with the selected text as the excerpt (wrapped lines joined)", exc === "Methods: the sample comprised 120 undergraduate students. Each completed two sessions one week apart.", JSON.stringify(exc));
  check("capture", "the page number is filled in with the PDF page and the PDF is named", (await d.locator("#ef-pages").inputValue()) === "2" && /sleep\.pdf/.test(await d.locator("[data-evidence-pdf-note]").textContent()) && /PDF page 2/.test(await d.locator("[data-evidence-pdf-note]").textContent()));
  check("capture", "the source is the PDF's source and cannot be swapped while capturing", /Attention Is All You Need/.test(await d.locator("[data-source-line]").textContent()) && (await d.getByRole("button", { name: /Change source/ }).count()) === 0);
  check("capture", "it is not added to a document unless the user chooses", (await d.getByRole("checkbox").isChecked()) === false);
  await d.locator("#ef-type").selectOption("finding");
  await d.locator("#ef-notes").fill("Supports the sleep hypothesis.");
  await d.locator("#ef-tags").fill("Sleep, Methods");
  await d.getByRole("button", { name: "Save evidence" }).click(); await wait(400);
  const s3 = await stored();
  const evNew = s3.evidence[s3.evidence.length - 1];
  check("capture", "evidence was saved with the right source, page, excerpt, type, notes and tags", s3.evidence.length === evBefore + 1 && evNew.sourceId === "S2" && evNew.pages === "2" && evNew.excerpt === exc && evNew.type === "finding" && evNew.notes === "Supports the sleep hypothesis." && evNew.tags.join() === "sleep,methods", JSON.stringify(evNew));
  check("capture", "it keeps a stable id, a PDF reference (file and page), origin 'pdf' and timestamps", /^ev-/.test(evNew.id) && evNew.pdf?.fileId === f1.id && evNew.pdf?.page === 2 && evNew.origin === "pdf" && evNew.createdAt > 0 && evNew.updatedAt === evNew.createdAt, JSON.stringify(evNew));
  check("capture", "nothing was inserted into the document and no citation was created", (await ed.innerHTML()) === docBefore && s3.evidenceLinks.length === 0);
  check("capture", "the reader stays open and says nothing was added to the text", (await reader().count()) === 1 && /nothing was added to your text/i.test(await reader().locator("[data-pdf-saved-notice]").textContent()));
  // a second selection on the same page, with a real mouse drag
  const box = await page.locator("[data-pdf-text-layer] span:not(.markedContent)").first().boundingBox();
  await page.mouse.move(box.x + 1, box.y + box.height / 2); await page.mouse.down(); await page.mouse.move(box.x + box.width - 2, box.y + box.height / 2, { steps: 8 }); await page.mouse.up(); await wait(200);
  check("capture", "a real mouse drag over the text also enables capture", (await reader().locator("[data-pdf-capture]").getAttribute("aria-disabled")) === "false");
  await reader().locator("[data-pdf-capture]").click(); await wait(300);
  const dragged = await evDlg().locator("#ef-excerpt").inputValue();
  check("capture", "the dragged text is the sentence on that line (whole words, no invented text)", /^Methods: the sample/.test(dragged) && dragged.length > 20 && !dragged.includes("\n"), JSON.stringify(dragged));
  await evDlg().getByRole("button", { name: "Cancel" }).click(); await wait(250);
  check("capture", "cancelling captured text asks before discarding it", (await confirm().count()) === 1 && /Discard unsaved changes/.test(await confirm().textContent()));
  await confirm().getByRole("button", { name: "Keep editing" }).click(); await wait(150);
  check("capture", "'Keep editing' keeps the captured text", (await evDlg().locator("#ef-excerpt").inputValue()) === dragged);
  await evDlg().getByRole("button", { name: "Close" }).click(); await wait(200); await confirm().getByRole("button", { name: "Discard changes" }).click(); await wait(250);
  check("capture", "discarding closes the form and saves nothing more", (await evDlg().count()) === 0 && (await stored()).evidence.length === evBefore + 1);
  await closeReader();

  // ============ 8. Evidence management and navigation
  diag.step("evidence");
  await evTab(); await rp.getByRole("button", { name: "All evidence" }).click(); await wait(150);
  const c1 = cards().filter({ hasText: "Each completed two sessions" });
  check("evidence", "the captured record shows in the Evidence tab with its PDF and page", (await c1.count()) === 1 && /sleep\.pdf, page 2/.test(await c1.locator("[data-evidence-pdf]").textContent()), await cards().allTextContents());
  await c1.getByRole("button", { name: /^Edit evidence/ }).click(); await wait(250);
  d = evDlg();
  check("evidence", "it opens in the existing edit form, with the PDF capture noted", (await d.getByRole("heading", { name: "Edit evidence" }).count()) === 1 && /Captured from .sleep\.pdf., PDF page 2/.test(await d.locator("[data-evidence-pdf-note]").textContent()));
  await d.locator("#ef-notes").fill("Edited notes after capture."); await d.locator("#ef-pages").fill("14");
  await d.getByRole("button", { name: "Save changes" }).click(); await wait(400);
  const s4 = await stored(); const evEdited = s4.evidence.find((e) => e.id === evNew.id);
  check("evidence", "editing keeps the id, source, PDF reference and origin and changes only what was edited", evEdited.id === evNew.id && evEdited.sourceId === "S2" && evEdited.pdf.fileId === f1.id && evEdited.pdf.page === 2 && evEdited.origin === "pdf" && evEdited.notes === "Edited notes after capture." && evEdited.pages === "14" && evEdited.createdAt === evNew.createdAt && evEdited.updatedAt > evNew.updatedAt, JSON.stringify(evEdited));
  await cards().filter({ hasText: "Each completed two sessions" }).getByRole("button", { name: /^Open PDF page/ }).click();
  await reader().waitFor({ timeout: 8000 }); await waitReady();
  check("nav", "'Open PDF page' opens the right file at the captured PDF page (not the printed page 14)", (await reader().getAttribute("data-pdf-file")) === f1.id && (await curPage()) === 2 && /undergraduate students/.test(await layerText()));
  await closeReader();
  // several documents
  const citesAtStart = (await stored()).projects.flatMap((p) => p.documents).map((x) => (x.content.match(/data-citation/g) ?? []).length).join();
  await openDoc("Literature Review"); await evTab();
  await rp.getByRole("button", { name: "All evidence" }).click(); await wait(150);
  const c2 = cards().filter({ hasText: "Each completed two sessions" });
  await c2.getByRole("button", { name: /^Add to this document/ }).click(); await wait(200);
  await openDoc("Methodology"); await evTab(); await rp.getByRole("button", { name: "All evidence" }).click(); await wait(150);
  await cards().filter({ hasText: "Each completed two sessions" }).getByRole("button", { name: /^Add to this document/ }).click(); await wait(200);
  const s5 = await stored();
  const links = s5.evidenceLinks.filter((l) => l.evidenceId === evNew.id);
  check("link", "the evidence can be attached to several documents, one link each, no duplicates", links.length === 2 && new Set(links.map((l) => l.documentId)).size === 2, JSON.stringify(links));
  check("link", "attaching changed no document text and created no citation", (await stored()).projects.flatMap((p) => p.documents).map((x) => (x.content.match(/data-citation/g) ?? []).length).join() === citesAtStart);
  await cards().filter({ hasText: "Each completed two sessions" }).getByRole("button", { name: /^Remove from this document/ }).click(); await wait(200);
  check("link", "detaching removes just that link", (await stored()).evidenceLinks.filter((l) => l.evidenceId === evNew.id).length === 1);

  // ============ 9. Source deleted and restored
  diag.step("source deleted");
  await sourceDetail("S2");
  await rp.getByRole("button", { name: "Delete" }).click(); await wait(200);
  await confirm().getByRole("button", { name: "Delete source" }).click(); await wait(300);
  await evTab(); await rp.getByRole("button", { name: "All evidence" }).click(); await wait(150);
  const cd = cards().filter({ hasText: "Each completed two sessions" });
  check("srcdel", "evidence from a deleted source is kept and flagged", (await cd.count()) === 1 && (await cd.getAttribute("data-source-state")) === "deleted");
  check("srcdel", "its PDF page is still reachable", (await cd.getByRole("button", { name: /^Open PDF page/ }).count()) === 1);
  await cd.getByRole("button", { name: /^Open PDF page/ }).click(); await reader().waitFor({ timeout: 8000 }); await waitReady();
  check("srcdel", "the reader opens, says the source is deleted, and capture is disabled", (await reader().locator('[data-pdf-source-warning="deleted"]').count()) === 1 && (await reader().locator("[data-pdf-capture]").getAttribute("aria-disabled")) === "true" && (await curPage()) === 2);
  await selectSpans(0, 0); await wait(150);
  check("srcdel", "even with a selection, capture stays disabled while the source is deleted", (await reader().locator("[data-pdf-capture]").getAttribute("aria-disabled")) === "true");
  await reader().getByRole("button", { name: "Restore source" }).click(); await wait(400);
  check("srcdel", "restoring the source from the reader re-enables capture and clears the warning", (await reader().locator("[data-pdf-source-warning]").count()) === 0 && (await reader().locator("[data-pdf-capture]").getAttribute("aria-disabled")) === "false");
  await closeReader();
  const s6 = await stored();
  check("srcdel", "after restore the source has no deletedAt and the evidence points at the same source and file", s6.sources.find((s) => s.id === "S2").deletedAt === undefined && s6.evidence.find((e) => e.id === evNew.id).sourceId === "S2" && s6.evidence.find((e) => e.id === evNew.id).pdf.fileId === f1.id);

  // ============ 10. Removing a PDF
  diag.step("remove pdf");
  const citesBefore = (await stored()).projects.flatMap((p) => p.documents).map((x) => (x.content.match(/data-citation/g) ?? []).length).join();
  await sourceDetail("S2");
  await rp.locator("[data-pdf-file]").filter({ hasText: "sleep.pdf" }).getByRole("button", { name: /^Remove PDF/ }).click(); await wait(200);
  check("remove", "removing asks for confirmation and says what is kept", /evidence record/.test(await confirm().textContent()) && /kept/.test(await confirm().textContent()) && /citations/.test(await confirm().textContent()), await confirm().textContent());
  await confirm().getByRole("button", { name: "Cancel" }).click(); await wait(150);
  check("remove", "Cancel keeps the PDF", (await idb()).files.some((f) => f.id === f1.id));
  await rp.locator("[data-pdf-file]").filter({ hasText: "sleep.pdf" }).getByRole("button", { name: /^Remove PDF/ }).click(); await wait(200);
  await confirm().getByRole("button", { name: "Remove PDF" }).click(); await wait(500);
  db = await idb();
  check("remove", "the file, its bytes and its text are all gone", !db.files.some((f) => f.id === f1.id) && !db.byteKeys.includes(f1.id) && !db.textKeys.includes(f1.id), JSON.stringify(db.files.map((f) => f.filename)));
  check("remove", "the source's other PDF is untouched", db.files.some((f) => f.filename === "other.pdf"));
  const s7 = await stored();
  check("remove", "the source, the evidence (excerpt, page, PDF reference) and every citation are unchanged", s7.sources.some((s) => s.id === "S2" && !s.deletedAt) && s7.evidence.find((e) => e.id === evNew.id)?.excerpt === exc && s7.evidence.find((e) => e.id === evNew.id).pdf.fileId === f1.id && s7.projects.flatMap((p) => p.documents).map((x) => (x.content.match(/data-citation/g) ?? []).length).join() === citesBefore);
  await evTab(); await rp.getByRole("button", { name: "All evidence" }).click(); await wait(150);
  const cr = cards().filter({ hasText: "Each completed two sessions" });
  check("remove", "the evidence now says 'PDF removed' with its page, and has no Open PDF page button", /PDF removed/.test(await cr.locator("[data-evidence-pdf]").textContent()) && (await cr.locator('[data-evidence-pdf="removed"]').count()) === 1 && (await cr.getByRole("button", { name: /^Open PDF page/ }).count()) === 0);
  check("remove", "it is not silently pointed at the source's other PDF", (await cr.locator("[data-evidence-pdf]").textContent()).indexOf("other.pdf") === -1);
  await cr.getByRole("button", { name: /^Edit evidence/ }).click(); await wait(250);
  check("remove", "it is still editable, and the form says the PDF was removed", /removed/.test(await evDlg().locator("[data-evidence-pdf-note]").textContent()));
  await evDlg().getByRole("button", { name: "Close" }).click(); await wait(200);

  // ============ 11. Persistence and re-import
  diag.step("persistence");
  await reload();
  db = await idb();
  check("persist", "files survive a refresh (the remaining PDFs, with bytes and text)", db.files.length === 3 && db.byteKeys.length === 3 && db.textKeys.length === 3, JSON.stringify(db.files.map((f) => f.filename)));
  await sourceDetail("S2");
  check("persist", "the source page lists the surviving PDF after refresh", (await rp.locator("[data-pdf-file]").filter({ hasText: "other.pdf" }).count()) === 1);
  await openFromDetail("other.pdf"); await waitReady();
  check("persist", "a stored PDF still opens and renders after refresh", /Attention is all you need/.test(await layerText()));
  await closeReader();
  out = await importFile("sleep.pdf", { source: "Attention" });
  check("persist", "the removed PDF can be imported again (it is no longer a duplicate)", out === "ok", out);
  await waitStatus("done", { name: "sleep.pdf" });
  const f1b = (await idb()).files.find((f) => f.filename === "sleep.pdf");
  check("persist", "the re-import is a new file id; the old evidence still names the old, removed one", f1b.id !== f1.id && (await stored()).evidence.find((e) => e.id === evNew.id).pdf.fileId === f1.id);
  await evTab(); await rp.getByRole("button", { name: "All evidence" }).click(); await wait(150);
  check("persist", "and it is NOT silently re-linked to the re-imported file", (await cards().filter({ hasText: "Each completed two sessions" }).locator('[data-evidence-pdf="removed"]').count()) === 1);

  // ============ 12. Damaged and missing stored data
  diag.step("damage");
  await idbDo("corrupt-bytes", f1b.id); await reload();
  await sourceDetail("S2"); await openFromDetail("sleep.pdf");
  await page.waitForSelector("[data-pdf-error]", { timeout: 10000 });
  check("damage", "a stored PDF that no longer parses shows a clear error, not a blank page or a crash", (await page.locator("[data-pdf-error]").getAttribute("data-pdf-error")) === "damaged" && /could not be opened/.test(await page.locator("[data-pdf-error]").textContent()));
  check("damage", "the error says evidence from it is kept", /Evidence captured from it is kept/.test(await page.locator("[data-pdf-error]").textContent()));
  await closeReader();
  await idbDo("delete-bytes", f1b.id); await reload();
  await sourceDetail("S2"); await openFromDetail("sleep.pdf");
  await page.waitForSelector("[data-pdf-error]", { timeout: 10000 });
  check("damage", "stored bytes that are missing are reported as such", (await page.locator("[data-pdf-error]").getAttribute("data-pdf-error")) === "missing");
  await closeReader();
  await idbDo("put-bytes", f1b.id, sleepBytes);
  // A file left 'extracting' by a closed tab
  await idbDo("put-file", null, { ...(await idb()).files.find((f) => f.id === f1b.id), extraction: { status: "extracting", updatedAt: 1 } });
  await reload();
  await sourceDetail("S2");
  check("damage", "a file left 'extracting' by a closed tab is shown as failed (interrupted) with a retry button", (await rp.locator('[data-pdf-file]').filter({ hasText: "sleep.pdf" }).locator('[data-pdf-status="failed"]').count()) === 1 && /interrupted/i.test(await rp.locator("[data-source-pdfs]").textContent()) && (await rp.getByRole("button", { name: /Read the text of sleep\.pdf again/ }).count()) === 1);
  await rp.getByRole("button", { name: /Read the text of sleep\.pdf again/ }).click();
  check("damage", "retrying reads the text and the file ends as 'done'", await waitStatus("done", { name: "sleep.pdf" }));
  await wait(300);
  check("damage", "the failure note is gone after a successful retry", !/interrupted/i.test(await rp.locator("[data-source-pdfs]").textContent()));

  // ============ 13. Storage unavailable
  diag.step("storage unavailable");
  // A separate browser context, so seeding this page cannot touch the main page's localStorage.
  const ctx2 = await browser.newContext({ viewport: { width: 1600, height: 950 } });
  const p2 = await ctx2.newPage();
  await p2.addInitScript(() => { Object.defineProperty(window, "indexedDB", { value: undefined, configurable: true }); });
  await p2.goto(APP); await p2.waitForSelector(".ProseMirror");
  await p2.locator(".ProseMirror").click({ position: { x: 5, y: 5 } }); await p2.keyboard.type("x"); await p2.keyboard.press("Backspace"); await p2.waitForTimeout(1000); // makes the fresh app write its state
  await p2.evaluate((ev) => {
    const s = JSON.parse(localStorage.getItem("scholara:v1"));
    s.evidence = [ev]; localStorage.setItem("scholara:v1", JSON.stringify(s));
  }, { id: "ev-aaaa1111", sourceId: "S1", type: "quotation", excerpt: "A passage captured from a PDF.", notes: "", tags: [], origin: "pdf", pdf: { fileId: "pdf-zzzz", page: 4 }, createdAt: 1, updatedAt: 1 });
  await p2.reload(); await p2.waitForSelector(".ProseMirror"); await p2.waitForTimeout(900);
  const rp2 = p2.locator('aside[aria-label="Research assistant"]');
  await p2.getByRole("tab", { name: "Evidence" }).click(); await p2.waitForTimeout(200);
  await rp2.getByRole("button", { name: "All evidence" }).click(); await p2.waitForTimeout(150);
  check("unavail", "the app still loads when IndexedDB is not available", (await p2.locator(".ProseMirror").count()) === 1);
  check("unavail", "evidence is not called 'PDF removed' when the library could not be read", (await rp2.locator('[data-evidence-pdf="removed"]').count()) === 0 && (await rp2.locator("[data-evidence-pdf]").count()) === 1);
  await p2.getByRole("tab", { name: "Sources" }).click(); await rp2.getByRole("button", { name: "Import PDF" }).first().click(); await p2.waitForTimeout(250);
  const d2 = p2.getByRole("dialog", { name: "Import PDF" });
  check("unavail", "the import dialog says PDF storage is unavailable and blocks importing", (await d2.locator("[data-pdf-unavailable]").count()) === 1 && (await d2.getByRole("button", { name: "Import PDF" }).isDisabled()));
  await ctx2.close();

  // ============ 14. Responsive reader
  diag.step("responsive");
  await page.reload(); await page.waitForSelector(".ProseMirror"); await wait(800);
  for (const [w, h] of [[375, 667], [768, 1024]]) {
    await page.setViewportSize({ width: w, height: h }); await wait(300);
    await page.getByRole("button", { name: /Show research panel|Hide research panel/ }).first().click().catch(() => {}); await wait(300);
    await sourceDetail("S2"); await openFromDetail("sleep.pdf"); await waitReady();
    const hdr = await reader().locator("header").boundingBox();
    const cap = await reader().locator("[data-pdf-capture]").boundingBox();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    check("responsive", `${w}px: the reader fits, with a tappable capture button and no horizontal overflow`, hdr.width <= w + 1 && cap.x >= 0 && cap.x + cap.width <= w + 1 && cap.height >= 32 && !overflow, JSON.stringify({ hdr, cap, overflow }));
    check("responsive", `${w}px: capture keeps an accessible name`, /Capture as evidence/.test((await reader().locator("[data-pdf-capture]").textContent()) ?? ""));
    await reader().getByRole("button", { name: "Next page" }).click(); await waitReady();
    check("responsive", `${w}px: page navigation works`, (await curPage()) === 2);
    await closeReader();
    await page.getByRole("button", { name: /Hide research panel|Show research panel/ }).first().click().catch(() => {});
  }
  await page.setViewportSize({ width: 1600, height: 950 }); await wait(300);
  if (await rp.evaluate((el) => el.inert)) { await page.getByRole("button", { name: "Show research panel" }).click(); await wait(300); }

  // ============ 15. Regression: manual evidence, citations, storage
  diag.step("regression");
  await openDoc("Literature Review"); await evTab();
  await rp.getByRole("button", { name: "Add evidence" }).click(); await wait(250);
  d = evDlg();
  await page.getByRole("combobox", { name: "Search sources for this evidence" }).fill("Deep"); await page.keyboard.press("Enter"); await wait(150);
  await d.locator("#ef-excerpt").fill("A manual passage with no PDF."); await d.locator("#ef-pages").fill("12");
  check("regress", "manual evidence still offers a source change and defaults to 'add to document'", (await d.getByRole("button", { name: /Change source/ }).count()) === 1 && (await d.getByRole("checkbox").isChecked()) === true && (await d.locator("[data-evidence-pdf-note]").count()) === 0);
  await d.getByRole("button", { name: "Save evidence" }).click(); await wait(400);
  const s8 = await stored(); const man = s8.evidence.find((e) => e.excerpt === "A manual passage with no PDF.");
  check("regress", "manual evidence is saved as before: origin 'manual', no PDF reference", man.origin === "manual" && !("pdf" in man) && man.sourceId === "S1");
  await ed.click({ position: { x: 5, y: 5 } });
  await rp.locator("[data-evidence]").filter({ hasText: "A manual passage with no PDF." }).getByRole("button", { name: /^Insert evidence text with citation/ }).click(); await wait(300);
  check("regress", "inserting evidence with a citation still uses the citation engine", (await ed.locator('[data-citation="S1"]').count()) >= 1 && /A manual passage with no PDF/.test(await ed.textContent()));
  await rp.getByRole("button", { name: "All evidence" }).click(); await wait(150);
  const s2Before = await ed.locator('[data-citation~="S2"]').count();
  await rp.locator("[data-evidence]").filter({ hasText: "Each completed two sessions" }).getByRole("button", { name: /^Insert evidence text with citation/ }).click(); await wait(300);
  const docHtml = (await stored()).projects.flatMap((p) => p.documents).find((x) => x.title === "Literature Review").content;
  check("regress", "citing PDF-captured evidence uses the existing citation engine: one more normal citation of the same source, with the typed page as its locator", /Each completed two sessions one week apart/.test(await ed.textContent()) && (await ed.locator('[data-citation~="S2"]').count()) === s2Before + 1 && /S2(&quot;|")\s*:\s*(&quot;|")14/.test(docHtml), docHtml.slice(-500));
  await rp.locator("[data-evidence]").filter({ hasText: "Each completed two sessions" }).getByRole("button", { name: /^Insert evidence text:/ }).click(); await wait(300);
  check("regress", "plain Insert of PDF evidence adds text without another citation", (await ed.locator('[data-citation~="S2"]').count()) === s2Before + 1 && (await ed.textContent()).split("Each completed two sessions one week apart").length === 3);
  const fin = await stored();
  check("regress", "storage is still version 5, and the older backups were not created by this milestone", fin.version === 5 && (await page.evaluate(() => localStorage.getItem("scholara:backup:pre-v6"))) === null);
  check("regress", "no unexpected console errors in this suite", errors.filter((e) => !/favicon|Failed to load resource|Download the React DevTools/.test(e)).length === 0, errors.join(" | "));
} catch (err) {
  console.log("SUITE ERROR", err?.message?.slice(0, 800));
  await diag.dump(err);
  fail++;
}
rmSync(HUGE, { force: true });
console.log(`\n${pass}/${pass + fail} checks passed`);
await browser.close();
process.exit(fail ? 1 : 0);
