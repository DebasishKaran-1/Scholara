// M3-I end-to-end: unified research search. Run: BROWSER=chrome|webkit node --experimental-strip-types e2e-m3i.mjs
import { baseState, ev, launch, openTab, recorder, seededPage, src, T0 } from "./m3i-lib.mjs";

const { check, summary } = recorder("M3-I");

const filler = (n, line) => Array.from({ length: n }, () => line);
const SOURCES = [
  src("S-sleep", { title: "Sleep and Memory", authors: [{ given: "Ada", family: "Smith" }], year: 2020, containerTitle: "Nature", doi: "10.1000/sleep" }),
  src("S-old", { title: "Deleted Dreams Study", authors: [{ given: "Bo", family: "Jones" }], year: 2011, deletedAt: T0 + 5 }),
  src("S-many", { title: "Many Matches Source", year: 2015 }),
  ...Array.from({ length: 25 }, (_, i) => src(`S-c${i}`, { title: `Cohort paper ${String(i).padStart(2, "0")}`, year: 2000 + i })),
];
const EVIDENCE = [
  ev("ev-1", { excerpt: "Results show sleep spindles matter.", notes: "Check against the spindle density data.", pdf: { fileId: "pdf-a", page: 2 }, origin: "pdf", updatedAt: T0 + 10 }),
  ev("ev-2", { excerpt: "Unrelated passage about methods.", notes: "Reminder: sleep spindles matter here.", updatedAt: T0 + 9 }),
  ev("ev-3", { sourceId: "S-old", excerpt: "Sleep spindles in the deleted study.", updatedAt: T0 + 8 }),
  ev("ev-4", { excerpt: "Sleep spindles from a removed PDF.", pdf: { fileId: "pdf-gone", page: 1 }, origin: "pdf", updatedAt: T0 + 7 }),
  ev("ev-m", { sourceId: "S-nowhere", excerpt: "An orphaned quotation whose source record is missing.", updatedAt: T0 + 6 }),
  ...Array.from({ length: 25 }, (_, i) => ev(`ev-c${i}`, { excerpt: `A cohort observation number ${i}.`, updatedAt: T0 + 1 })),
];
const PDFS = [
  { id: "pdf-a", sourceId: "S-sleep", filename: "sleep-memory.pdf", pages: [["Introduction to the study."], ["Results show sleep spindles matter.", "A captured consolidation phrase here."], ["Discussion."]] },
  { id: "pdf-many", sourceId: "S-many", filename: "many.pdf", pages: [filler(15, "marker text"), filler(15, "marker text"), filler(15, "marker text")] },
  { id: "pdf-d", sourceId: "S-old", filename: "dreams.pdf", pages: [["Sleep spindles in a deleted source PDF."]] },
  { id: "pdf-u", sourceId: "S-sleep", filename: "unreadable.pdf", noText: true, pages: [["Text that was never stored."]] },
  { id: "pdf-fail", sourceId: "S-sleep", filename: "retry-me.pdf", status: "failed", pages: Array.from({ length: 40 }, (_, i) => [`Page ${i + 1} mentions late extraction words.`]) },
  ...Array.from({ length: 12 }, (_, i) => ({ id: `pdf-c${i}`, sourceId: `S-c${i}`, filename: `cohort-${String(i).padStart(2, "0")}.pdf`, pages: [filler(20, "cohort")] })),
];

const browser = await launch();
const { page, errors, context } = await seededPage(browser, { state: baseState(SOURCES, EVIDENCE), pdfs: PDFS });
const search = page.locator("[data-research-search]");
const input = page.getByRole("searchbox", { name: "Search research" });
const status = page.locator("[data-research-search-status]");
const section = (k) => page.locator(`[data-research-section="${k}"]`);
const settle = async () => {
  await page.waitForFunction(() => { const t = document.querySelector("[data-research-search-status]")?.textContent ?? ""; return t !== "" && !t.includes("…"); }, null, { timeout: 15000 });
};
const query = async (q) => { await input.fill(q); await input.press("Enter"); await settle(); };

try {
  await openTab(page, "sources");
  await page.locator("[data-research-search-open]").click();
  check("search view opens from the Sources panel", await search.isVisible());
  check("search input is focused on open", await input.evaluate((el) => el === document.activeElement));

  /* ---------- unified result types ---------- */
  await query("sleep spindles");
  const excerptIds = await section("excerpt").locator("[data-research-hit]").evaluateAll((els) => els.map((e) => e.getAttribute("data-evidence-id")));
  const noteIds = await section("note").locator("[data-research-hit]").evaluateAll((els) => els.map((e) => e.getAttribute("data-evidence-id")));
  check("excerpt matches are listed as excerpts (deleted source excluded)", JSON.stringify(excerptIds) === JSON.stringify(["ev-1", "ev-4"]), JSON.stringify(excerptIds));
  check("note matches are listed separately as notes", JSON.stringify(noteIds) === JSON.stringify(["ev-2"]), JSON.stringify(noteIds));
  const pdfFiles = await page.locator("[data-pdf-search-file]").evaluateAll((els) => els.map((e) => e.getAttribute("data-pdf-search-file")));
  check("PDF text matches are listed (deleted source's PDF excluded)", JSON.stringify(pdfFiles) === JSON.stringify(["pdf-a"]), JSON.stringify(pdfFiles));
  check("failed PDF is reported as not searchable", (await page.locator("[data-pdf-search-skipped]").textContent())?.includes("retry-me.pdf"));
  check("phrase match: 'Check against the spindle density' note is not matched", !noteIds.includes("ev-1"));
  check("snippet highlights the match in original case", (await page.locator('[data-evidence-id="ev-4"] mark').textContent()) === "Sleep spindles" && (await page.locator('[data-evidence-id="ev-1"] mark').textContent()) === "sleep spindles");
  check("each section is labelled", (await section("excerpt").getAttribute("aria-label")) === "Evidence excerpts" && (await section("note").getAttribute("aria-label")) === "Evidence notes" && (await section("pdf").getAttribute("aria-label")) === "PDF text");
  check("removed PDF is shown on its evidence result", (await page.locator('[data-evidence-id="ev-4"] [data-research-pdf-removed]').count()) === 1);
  check("PDF-backed evidence offers its PDF page", (await page.locator('[data-evidence-id="ev-1"] [data-research-open-pdf]').count()) === 1);

  check("unreadable PDF (text record missing) is reported with its reason", (await page.locator("[data-pdf-search-skipped]").textContent())?.includes("unreadable.pdf: stored text is missing or damaged"));
  await query("spindles sleep");
  check("unified search is exact-phrase: words out of order match no excerpt", (await section("excerpt").count()) === 0);
  await openTab(page, "evidence");
  await page.getByRole("button", { name: /All evidence/ }).click();
  await page.getByRole("searchbox", { name: "Search evidence" }).fill("spindles sleep");
  await page.waitForTimeout(250);
  const tabIds = await page.locator("[data-evidence]").evaluateAll((els) => els.map((e) => e.getAttribute("data-evidence")).sort());
  check("Evidence tab is all-words, any order: the same words find those records", JSON.stringify(tabIds) === JSON.stringify(["ev-1", "ev-2", "ev-3", "ev-4"]), JSON.stringify(tabIds));
  await page.getByRole("searchbox", { name: "Search evidence" }).fill("");
  await page.locator("#tab-sources").click();
  await query("sleep spindles");
  await page.locator('[data-research-filter="note"]').click();
  check("type filter shows only that type", (await section("note").count()) === 1 && (await section("excerpt").count()) === 0 && (await section("pdf").count()) === 0);
  await page.locator('[data-research-filter="all"]').click();

  await query("smith 2020");
  const srcHit = section("source").locator('[data-research-hit="source"]');
  check("source metadata: all words across fields", (await srcHit.count()) === 1 && (await srcHit.getAttribute("data-source-id")) === "S-sleep");
  check("source metadata: matched fields are named and highlighted", (await srcHit.locator('[data-research-field="authors"] mark').textContent()) === "Smith" && (await srcHit.locator('[data-research-field="year"] mark').textContent()) === "2020");

  /* ---------- deleted sources ---------- */
  await query("sleep spindles");
  await page.getByLabel(/Include deleted sources/).check();
  await settle();
  check("include deleted: deleted source's evidence appears, badged", (await page.locator('[data-evidence-id="ev-3"] [data-research-badge="deleted"]').count()) === 1);
  check("include deleted: deleted source's PDF appears, badged", (await page.locator('[data-pdf-search-file="pdf-d"] [data-research-badge="deleted"]').count()) === 1);
  await query("orphaned quotation");
  check("include deleted: evidence of a missing source appears, badged 'no source'", (await page.locator('[data-evidence-id="ev-m"] [data-research-badge="missing"]').count()) === 1);
  await query("dreams");
  check("include deleted: deleted source metadata appears, badged", (await section("source").locator('[data-research-badge="deleted"]').count()) === 1);
  await section("source").locator("[data-research-open]").click();
  await page.waitForSelector('[data-deleted-source="S-old"]', { timeout: 5000 });
  check("deleted source result goes to its Deleted sources entry", await page.locator('[data-deleted-source="S-old"]').isVisible());
  check("…marked, and never restored", (await page.locator('[data-deleted-source="S-old"]').getAttribute("class")).includes("border-accent") && (await page.getByRole("button", { name: "Restore Deleted Dreams Study" }).count()) === 1);
  const stillDeleted = await page.evaluate(() => JSON.parse(localStorage.getItem("scholara:v1")).sources.find((s) => s.id === "S-old").deletedAt !== undefined);
  check("…and storage still has it deleted", stillDeleted);
  await page.locator("[data-research-search-open]").click();
  check("reopening the search keeps the query and options", (await input.inputValue()) === "dreams" && (await page.getByLabel(/Include deleted sources/).isChecked()));
  await page.getByLabel(/Include deleted sources/).uncheck();

  await page.getByLabel(/Include deleted sources/).uncheck();
  await query("orphaned quotation");
  check("excluded by default: evidence of a missing source", (await section("excerpt").count()) === 0);

  /* ---------- PDF navigation ---------- */
  await query("sleep spindles");
  await page.locator('[data-pdf-search-file="pdf-a"] [data-pdf-search-hit]').first().click();
  await page.waitForSelector("[data-pdf-reader]");
  await page.waitForSelector("[data-pdf-hit-active]", { timeout: 15000 });
  check("PDF hit opens the reader on the right page with the match active", (await page.locator("[data-pdf-reader]").getAttribute("data-pdf-current-page")) === "2" && (await page.locator("[data-pdf-hit-active]").count()) >= 1);
  await page.keyboard.press("Escape");
  await page.waitForSelector("[data-pdf-reader]", { state: "detached" });

  /* ---------- live update while open: capture evidence from the reader ---------- */
  await query("consolidation phrase");
  check("before capture: no excerpt for the phrase", (await section("excerpt").count()) === 0 && (await page.locator("[data-pdf-search-hit]").count()) === 1);
  await page.locator("[data-pdf-search-hit]").first().click();
  await page.waitForSelector("[data-pdf-text-layer] span", { timeout: 15000 });
  await page.evaluate(() => {
    const layer = document.querySelector("[data-pdf-text-layer]");
    const span = [...layer.querySelectorAll("span")].find((s) => s.textContent.includes("consolidation"));
    const r = document.createRange();
    r.selectNodeContents(span);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  });
  await page.waitForFunction(() => document.querySelector("[data-pdf-capture]")?.getAttribute("aria-disabled") === "false");
  await page.locator("[data-pdf-capture]").click();
  await page.getByRole("button", { name: "Save evidence" }).click();
  await page.waitForTimeout(300);
  await page.keyboard.press("Escape");
  await page.waitForSelector("[data-pdf-reader]", { state: "detached" });
  await page.waitForSelector('[data-research-section="excerpt"] [data-research-hit]', { timeout: 5000 }).catch(() => {});
  check("live: evidence captured while the search is open appears without a refresh", (await section("excerpt").locator("[data-research-hit]").count()) === 1);
  check("…and the query was not retyped", (await input.inputValue()) === "consolidation phrase");

  /* ---------- evidence navigation and state survival ---------- */
  await query("sleep spindles");
  await page.locator('[data-evidence-id="ev-1"]').getByRole("button", { name: "Go to evidence", exact: true }).click();
  await page.waitForSelector('[data-evidence="ev-1"][data-focused]', { timeout: 5000 });
  const inView = await page.locator('[data-evidence="ev-1"]').evaluate((el) => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= window.innerHeight; });
  check("evidence result opens the Evidence tab on that record, in view and marked", (await page.locator("#tab-evidence").getAttribute("aria-selected")) === "true" && inView);
  check("…with filters cleared and the All scope", (await page.getByRole("button", { name: /All evidence/ }).getAttribute("aria-pressed")) === "true");
  await page.locator("#tab-outline").click();
  await page.locator("#tab-sources").click();
  check("search survives tab switches (query and results kept)", (await input.inputValue()) === "sleep spindles" && (await section("excerpt").locator("[data-research-hit]").count()) >= 2);
  await page.locator('[data-evidence-id="ev-1"] [data-research-open-pdf]').click();
  await page.waitForSelector("[data-pdf-reader]");
  await page.waitForSelector("[data-pdf-excerpt-hit]", { timeout: 15000 }).catch(() => {});
  check("evidence 'Open PDF page' opens its page with the excerpt highlighted", (await page.locator("[data-pdf-reader]").getAttribute("data-pdf-current-page")) === "2" && (await page.locator("[data-pdf-excerpt-hit]").count()) >= 1);
  await page.keyboard.press("Escape");
  await page.waitForSelector("[data-pdf-reader]", { state: "detached" });

  /* ---------- live: edited note, renamed source ---------- */
  await page.locator('[data-evidence-id="ev-2"]').getByRole("button", { name: "Go to evidence", exact: true }).click();
  await page.waitForSelector('[data-evidence="ev-2"][data-focused]');
  await page.locator('[data-evidence="ev-2"]').getByRole("button", { name: /^Edit evidence/ }).click();
  await page.locator("#ef-notes").fill("Reminder: nothing relevant now.");
  await page.getByRole("button", { name: "Save changes" }).click();
  await page.locator("#tab-sources").click();
  await settle();
  check("live: an edited note no longer matches", (await page.locator('[data-research-section="note"] [data-evidence-id="ev-2"]').count()) === 0);

  await query("smith 2020");
  await section("source").locator("[data-research-open]").click();
  check("live source result opens its detail, with a way back to the search", (await page.getByRole("button", { name: "Back to search" }).count()) === 1);
  await page.getByRole("button", { name: /^Edit/ }).first().click();
  await page.locator("#sf-title").fill("Sleep and Memory Revised");
  await page.getByRole("button", { name: /^Save/ }).click();
  await page.getByRole("button", { name: "Back to search" }).click();
  await settle();
  check("live: a renamed source shows its new title in metadata results", (await section("source").textContent()).includes("Revised"));
  await query("sleep spindles");
  check("live: and on its PDF results", (await page.locator('[data-pdf-search-file="pdf-a"]').textContent()).includes("Sleep and Memory Revised"));

  /* ---------- live: extraction finishing while the search is open ---------- */
  await query("late extraction");
  check("before: the failed PDF has no results", (await page.locator('[data-pdf-search-file="pdf-fail"]').count()) === 0);
  await query("smith 2020");
  await section("source").locator("[data-research-open]").click();
  await page.getByRole("button", { name: "Read the text of retry-me.pdf again" }).click();
  await page.getByRole("button", { name: "Back to search" }).click();
  await input.fill("late extraction");
  await input.press("Enter");
  await page.waitForSelector('[data-pdf-search-file="pdf-fail"]', { timeout: 20000 }).catch(() => {});
  check("live: a PDF whose text finishes extracting appears without a refresh", (await page.locator('[data-pdf-search-file="pdf-fail"]').count()) === 1);
  await settle();
  check("…with exact totals (40 matches)", (await page.locator('[data-pdf-search-file="pdf-fail"]').textContent()).includes("40 matches"));

  /* ---------- live: PDF removal ---------- */
  await query("smith 2020");
  await section("source").locator("[data-research-open]").click();
  await page.getByRole("button", { name: "Remove PDF sleep-memory.pdf" }).click();
  await page.getByRole("button", { name: "Remove PDF", exact: true }).click();
  await page.waitForTimeout(300);
  await page.getByRole("button", { name: "Back to search" }).click();
  await query("sleep spindles");
  check("live: a removed PDF leaves the results", (await page.locator('[data-pdf-search-file="pdf-a"]').count()) === 0);
  check("…and its evidence now says the PDF was removed", (await page.locator('[data-evidence-id="ev-1"] [data-research-pdf-removed]').count()) === 1);

  /* ---------- result limits and incremental loading ---------- */
  await query("marker");
  const many = page.locator('[data-pdf-search-file="pdf-many"]');
  check("per-file default cap of 20", (await many.locator("[data-pdf-search-hit]").count()) === 20 && (await many.textContent()).includes("45 matches"));
  await many.locator("[data-pdf-search-more]").click();
  await page.waitForFunction(() => document.querySelectorAll('[data-pdf-search-file="pdf-many"] [data-pdf-search-hit]').length === 40);
  check("'Show more in this PDF' adds the next 20", (await many.locator("[data-pdf-search-hit]").count()) === 40);
  await many.locator("[data-pdf-search-more]").click();
  await page.waitForFunction(() => document.querySelectorAll('[data-pdf-search-file="pdf-many"] [data-pdf-search-hit]').length === 45);
  check("…until all 45 are shown, then the button goes", (await many.locator("[data-pdf-search-more]").count()) === 0);
  await page.locator('[data-pdf-search-file="pdf-many"] [data-pdf-search-hit]').nth(44).click();
  await page.waitForSelector("[data-pdf-hit-active]", { timeout: 15000 });
  check("a hit loaded later opens on its own page", (await page.locator("[data-pdf-reader]").getAttribute("data-pdf-current-page")) === "3");
  await page.keyboard.press("Escape");
  await page.waitForSelector("[data-pdf-reader]", { state: "detached" });

  await query("cohort");
  check("source section shows 20, then 'Show more'", (await section("source").locator("[data-research-hit]").count()) === 20 && (await page.locator('[data-research-more="source"]').count()) === 1);
  await page.locator('[data-research-more="source"]').click();
  check("…which shows the remaining 5", (await section("source").locator("[data-research-hit]").count()) === 25 && (await page.locator('[data-research-more="source"]').count()) === 0);
  check("excerpt section shows 20 of 25", (await section("excerpt").locator("[data-research-hit]").count()) === 20);
  await page.locator('[data-research-more="excerpt"]').click();
  check("…then all 25", (await section("excerpt").locator("[data-research-hit]").count()) === 25);
  check("PDF overall cap: 200 matches, truncated with remaining PDFs named", (await page.locator("[data-pdf-search-file]").count()) === 10 && (await page.locator("[data-pdf-search-truncated]").textContent()).includes("5 PDFs not searched"));
  await page.locator("[data-pdf-search-continue]").click();
  await page.waitForFunction(() => document.querySelectorAll("[data-pdf-search-file]").length === 12, null, { timeout: 10000 });
  check("'Search remaining PDFs' continues the scan", (await page.locator("[data-pdf-search-file]").count()) === 12 && (await page.locator("[data-pdf-search-truncated]").count()) === 0);
  const domHits = await page.locator("[data-research-hit]").count();
  check("never more than the requested pages are in the DOM", domHits <= 25 + 25 + 240, String(domHits));

  /* ---------- live: deleting a source, deleting evidence ---------- */
  await query("marker");
  check("before deleting its source: the PDF's matches are shown", (await page.locator('[data-pdf-search-file="pdf-many"]').count()) === 1);
  await query("many matches");
  await section("source").locator("[data-research-open]").click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByRole("button", { name: "Delete source" }).click();
  await page.waitForSelector("[data-research-search]", { timeout: 5000 }).catch(() => {});
  check("deleting a source from its detail returns to the search", await search.isVisible());
  await settle();
  check("live: the deleted source leaves the metadata results", (await section("source").count()) === 0);
  await query("marker");
  check("live: and its PDF leaves the PDF results", (await page.locator('[data-pdf-search-file="pdf-many"]').count()) === 0);
  await page.getByLabel(/Include deleted sources/).check();
  await settle();
  check("…but is found, badged deleted, when deleted sources are included", (await page.locator('[data-pdf-search-file="pdf-many"] [data-research-badge="deleted"]').count()) === 1);
  await page.getByLabel(/Include deleted sources/).uncheck();

  await query("observation number 0");
  check("before deleting it: the evidence record is found", (await section("excerpt").locator('[data-evidence-id="ev-c0"]').count()) === 1);
  await page.locator('[data-evidence-id="ev-c0"]').getByRole("button", { name: "Go to evidence", exact: true }).click();
  await page.waitForSelector('[data-evidence="ev-c0"][data-focused]');
  await page.locator('[data-evidence="ev-c0"]').getByRole("button", { name: /^Delete evidence/ }).click();
  await page.getByRole("button", { name: "Delete evidence", exact: true }).click();
  await page.locator("#tab-sources").click();
  await settle();
  check("live: deleted evidence leaves the results", (await section("excerpt").count()) === 0);

  /* ---------- back ---------- */
  await page.getByRole("button", { name: "Back to library" }).click();
  await page.waitForFunction(() => document.activeElement?.hasAttribute("data-research-search-open"), null, { timeout: 2000 }).catch(() => {});
  check("Back returns to the library and focuses the search button", await page.locator("[data-research-search-open]").evaluate((el) => el === document.activeElement));

  check("no page or console errors", errors.length === 0, errors.join(" | "));
} catch (e) {
  check("scenario ran to completion", false, e.message.split("\n")[0]);
}
await context.close();

/* ---------- PDF storage unavailable: the other kinds still work ---------- */
{
  const u = await seededPage(browser, { state: baseState(SOURCES, EVIDENCE), noIndexedDb: true });
  try {
    await openTab(u.page, "sources");
    await u.page.locator("[data-research-search-open]").click();
    const box = u.page.getByRole("searchbox", { name: "Search research" });
    await box.fill("sleep spindles");
    await box.press("Enter");
    await u.page.waitForSelector("[data-pdf-search-unavailable]", { timeout: 10000 }).catch(() => {});
    check("storage unavailable: the PDF section says PDF text cannot be searched", (await u.page.locator("[data-pdf-search-unavailable]").count()) === 1);
    check("storage unavailable: evidence results are still shown", (await u.page.locator('[data-research-section="excerpt"] [data-research-hit]').count()) >= 1);
    check("storage unavailable: no PDF result and no endless 'searching'", (await u.page.locator("[data-pdf-search-file]").count()) === 0 && !((await u.page.locator("[data-research-search-status]").textContent()) ?? "").includes("searching PDFs"));
    const errs = u.errors.filter((e) => !/indexedDB|IndexedDB/.test(e));
    check("storage unavailable: no unexpected errors", errs.length === 0, errs.join(" | "));
  } catch (e) {
    check("storage-unavailable scenario ran to completion", false, e.message.split("\n")[0]);
  }
  await u.context.close();
}
await browser.close();
process.exit(summary() ? 1 : 0);
