// Regression across existing features (M1–M3-H flows), rebuilt for M3-I because the earlier harness was lost.
import { baseState, BASE, ev, launch, openTab, pdfBytes, recorder, seededPage, src } from "./m3i-lib.mjs";

const { check, summary } = recorder("regression");
const SOURCES = [
  src("S1", { title: "Sleep and Memory", authors: [{ given: "Ada", family: "Smith" }], year: 2020 }),
  src("S2", { title: "Attention Networks", authors: [{ given: "Alan", family: "Turing" }], year: 2018 }),
];
const state = baseState(SOURCES, [ev("ev-1", { sourceId: "S1", excerpt: "Spindles appear during deep sleep.", notes: "Key claim." })]);
state.projects[0].documents[0].content = '<p>Draft text <span data-citation="S1"></span>.</p>';
state.attachments = [{ documentId: "d1", sourceId: "S1", addedAt: 1 }];

const browser = await launch();
const { page, errors, context } = await seededPage(browser, { state });
const wait = (ms) => page.waitForTimeout(ms);
try {
  /* ---------- editor, citations, autosave ---------- */
  const editor = page.locator('[aria-label="Document editor"]');
  check("document loads with its text", (await editor.textContent()).includes("Draft text"));
  check("citation renders live in APA (Smith, 2020)", (await editor.locator("[data-citation]").textContent()).includes("Smith, 2020"));
  await editor.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Added sentence for regression.");
  await page.waitForFunction(() => JSON.parse(localStorage.getItem("scholara:v1") ?? "{}").projects?.[0]?.documents?.[0]?.content?.includes("Added sentence"), null, { timeout: 5000 }).catch(() => {});
  await page.reload();
  await page.waitForSelector('[aria-label="Document editor"]');
  await wait(300);
  check("typed text autosaves and survives a reload", (await page.locator('[aria-label="Document editor"]').textContent()).includes("Added sentence for regression."));

  /* ---------- references ---------- */
  await openTab(page, "references");
  await wait(200);
  check("References panel lists the cited source", (await page.locator("#panel-references").textContent()).includes("Sleep and Memory"));

  /* ---------- sources: library search, add, edit, delete, restore ---------- */
  await openTab(page, "sources");
  await page.getByRole("group", { name: "Which sources to show" }).getByRole("button", { name: /^Library/ }).click();
  await page.getByRole("searchbox", { name: "Search library" }).fill("turing 2018");
  await wait(200);
  check("library search: all words, any field", (await page.locator('[id^="source-open-"]').count()) === 1 && (await page.locator("#source-open-S2").count()) === 1);
  await page.getByRole("searchbox", { name: "Search library" }).fill("");
  await page.getByRole("button", { name: "Add source" }).click();
  await page.locator("#sf-title").fill("Regression Added Source");
  await page.getByLabel("Author 1 family name").fill("Hopper");
  await page.locator("#sf-year").fill("2021");
  await page.getByRole("button", { name: "Add source", exact: true }).last().click();
  await wait(300);
  check("a new source is added and its detail opens", (await page.locator("text=Regression Added Source").count()) >= 1 && (await page.getByRole("button", { name: "Back to library" }).count()) === 1);
  await page.getByRole("button", { name: "Back to library" }).click();
  await page.getByRole("button", { name: "Delete Regression Added Source" }).click({ force: true });
  await page.getByRole("button", { name: "Delete source" }).click();
  await wait(200);
  await page.getByRole("button", { name: /Deleted sources/ }).click();
  check("a deleted source moves to Deleted sources", (await page.getByRole("button", { name: "Restore Regression Added Source" }).count()) === 1);
  await page.getByRole("button", { name: "Restore Regression Added Source" }).click();
  await wait(200);
  check("restoring brings it back", (await page.locator('[id^="source-open-"]', { hasText: "Regression Added Source" }).count()) === 1);
  await page.locator("#source-open-S2").click();
  await page.getByRole("button", { name: /^Edit/ }).first().click();
  await page.locator("#sf-title").fill("Attention Networks Revisited");
  await page.getByRole("button", { name: /^Save/ }).click();
  await wait(200);
  check("editing a source updates its detail", (await page.locator("text=Attention Networks Revisited").count()) >= 1);
  await page.getByRole("button", { name: "Back to library" }).click();

  /* ---------- evidence: add, Evidence-tab search (all words, any order), delete ---------- */
  await openTab(page, "evidence");
  await page.getByRole("button", { name: "Add evidence" }).click();
  await page.getByRole("combobox", { name: "Search sources for this evidence" }).fill("sleep");
  await page.locator("li[role=option]", { hasText: "Sleep and Memory" }).click();
  await page.locator("#ef-excerpt").fill("Memory improves after a nap.");
  await page.locator("#ef-notes").fill("Regression note.");
  await page.getByRole("button", { name: "Save evidence" }).click();
  await wait(200);
  await page.getByRole("button", { name: /All evidence/ }).click();
  check("evidence is added", (await page.locator("[data-evidence]").count()) === 2);
  await page.getByRole("searchbox", { name: "Search evidence" }).fill("sleep spindles");
  await wait(200);
  check("Evidence tab search keeps all-words, any-order matching", (await page.locator('[data-evidence="ev-1"]').count()) === 1);
  await page.getByRole("searchbox", { name: "Search evidence" }).fill("");
  await page.getByRole("button", { name: /^Delete evidence: Memory improves/ }).click();
  await page.getByRole("button", { name: "Delete evidence", exact: true }).click();
  await wait(200);
  check("evidence can be deleted", (await page.locator("[data-evidence]").count()) === 1);

  /* ---------- PDF import, extraction, reader, reader search ---------- */
  await openTab(page, "sources");
  await page.getByRole("button", { name: "Import PDF" }).first().click();
  const bytes = Buffer.from(pdfBytes([["First page about cats."], ["Second page about sleep spindles."], ["Third page, sleep again."]]));
  await page.locator('input[type="file"]').setInputFiles({ name: "regression.pdf", mimeType: "application/pdf", buffer: bytes });
  await page.getByRole("combobox", { name: "Search sources for this PDF" }).fill("sleep");
  await page.locator("li[role=option]", { hasText: "Sleep and Memory" }).click();
  await page.getByRole("button", { name: "Import PDF", exact: true }).last().click();
  await wait(500);
  const dialogOpen = await page.locator('[role="dialog"]').count();
  if (dialogOpen) {
    const close = page.getByRole("button", { name: /Close|Done/ });
    if (await close.count()) await close.first().click(); else await page.keyboard.press("Escape");
  }
  await page.getByRole("group", { name: "Which sources to show" }).getByRole("button", { name: /^Library/ }).click();
  await page.locator("#source-open-S1").click();
  await page.waitForSelector('[data-pdf-status="done"]', { timeout: 20000 }).catch(() => {});
  check("imported PDF text is extracted", (await page.locator('[data-pdf-status="done"]').count()) === 1);
  await page.getByRole("button", { name: "Open PDF regression.pdf" }).click();
  await page.waitForSelector("[data-pdf-text-layer] span", { timeout: 15000 });
  check("reader opens on page 1", (await page.locator("[data-pdf-reader]").getAttribute("data-pdf-current-page")) === "1");
  await page.getByRole("searchbox", { name: "Search this PDF" }).fill("sleep");
  await page.getByRole("searchbox", { name: "Search this PDF" }).press("Enter");
  await page.waitForSelector("[data-pdf-hit-active]", { timeout: 10000 }).catch(() => {});
  check("reader search finds matches and jumps to the first", (await page.locator("[data-pdf-search-count]").textContent()).includes("2") && (await page.locator("[data-pdf-reader]").getAttribute("data-pdf-current-page")) === "2");
  await page.keyboard.press("Escape");
  await page.waitForSelector("[data-pdf-reader]", { state: "detached" });
  await page.getByRole("button", { name: "Back to library" }).click();

  /* ---------- library-wide search (M3-H behaviour kept) ---------- */
  await page.locator("[data-research-search-open]").click();
  await page.getByRole("searchbox", { name: "Search research" }).fill("sleep");
  await page.getByRole("searchbox", { name: "Search research" }).press("Enter");
  await page.waitForSelector("[data-pdf-search-file]", { timeout: 10000 }).catch(() => {});
  check("library-wide PDF search finds the imported PDF", (await page.locator("[data-pdf-search-hit]").count()) === 2);

  /* ---------- panels ---------- */
  await page.getByRole("button", { name: "Hide research panel" }).click();
  check("research panel hides", (await page.locator('aside[aria-label="Research assistant"]').getAttribute("aria-hidden")) === "true");
  await page.getByRole("button", { name: "Show research panel" }).click();
  await page.getByRole("button", { name: "Hide sidebar" }).click();
  check("sidebar hides", (await page.locator('aside[aria-label="Navigation and documents"]').getAttribute("aria-hidden")) === "true");
  await page.getByRole("button", { name: "Show sidebar" }).click();
  await page.locator("#tab-chat").click();
  check("AI chat tab renders", await page.locator("#panel-chat").isVisible());
  await page.reload();
  await page.waitForSelector('[aria-label="Document editor"]');
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("scholara:v1")));
  check("storage stays at version 5 with sources and evidence intact", saved.version === 5 && saved.sources.length === 3 && saved.evidence.length === 1);
  check("no page or console errors", errors.length === 0, errors.join(" | "));
} catch (e) {
  check("scenario ran to completion", false, e.message.split("\n").slice(0, 4).join(" "));
}
await context.close();
await browser.close();
void BASE;
process.exit(summary() ? 1 : 0);
