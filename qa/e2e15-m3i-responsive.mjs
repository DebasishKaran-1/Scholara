// M3-I responsive: the research search at desktop, tablet and mobile widths.
import { baseState, ev, launch, openTab, recorder, seededPage, src } from "./m3i-lib.mjs";

const { check, summary } = recorder("responsive");
const SOURCES = [src("S1", { title: "A rather long source title about sleep spindles and memory consolidation in adolescents", authors: [{ given: "Ada", family: "Smith" }], year: 2020 })];
const EVIDENCE = [
  ev("ev-1", { sourceId: "S1", excerpt: "Sleep spindles are bursts of oscillatory activity, with a deliberately long excerpt so that wrapping is exercised: supercalifragilisticexpialidociouslylongwordwithoutbreaks.", notes: "Note on sleep spindles.", pdf: { fileId: "pdf-a", page: 1 }, origin: "pdf" }),
];
const PDFS = [{ id: "pdf-a", sourceId: "S1", filename: "a-very-long-file-name-for-a-pdf-about-sleep-spindles-and-memory.pdf", pages: [["Sleep spindles are bursts of oscillatory activity."]] }];
const WIDTHS = [
  { w: 1440, h: 900, name: "desktop 1440" },
  { w: 1280, h: 800, name: "desktop 1280" },
  { w: 1100, h: 800, name: "tablet landscape 1100" },
  { w: 768, h: 1024, name: "tablet portrait 768" },
  { w: 390, h: 844, name: "mobile 390" },
];

const browser = await launch();
for (const { w, h, name } of WIDTHS) {
  const { page, errors, context } = await seededPage(browser, { state: baseState(SOURCES, EVIDENCE), pdfs: PDFS, viewport: { width: w, height: h } });
  try {
    const panel = page.locator('aside[aria-label="Research assistant"]');
    const position = await panel.evaluate((el) => getComputedStyle(el).position);
    check(`${name}: right panel is ${w >= 1280 ? "in the layout" : "an overlay"} as before`, w >= 1280 ? position === "static" : position === "fixed", position);
    await openTab(page, "sources");
    await page.locator("[data-research-search-open]").click();
    const input = page.getByRole("searchbox", { name: "Search research" });
    await input.fill("sleep spindles");
    await input.press("Enter");
    await page.waitForFunction(() => { const t = document.querySelector("[data-research-search-status]")?.textContent ?? ""; return t !== "" && !t.includes("…"); }, null, { timeout: 15000 });
    check(`${name}: all four result types are shown`, JSON.stringify(await page.locator("[data-research-section]").evaluateAll((els) => els.map((e) => e.getAttribute("data-research-section")))) === JSON.stringify(["source", "excerpt", "note", "pdf"]) && (await page.locator("[data-pdf-search-file]").count()) === 1);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    check(`${name}: no horizontal page overflow`, overflow <= 0, String(overflow));
    const pb = await panel.boundingBox();
    const outside = await page.evaluate(({ left, right }) => [...document.querySelectorAll("[data-research-search] *")].filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.right > right + 1 || r.left < left - 1); }).map((el) => el.tagName + (el.className ? "." + String(el.className).split(" ")[0] : "")).slice(0, 5), { left: pb.x, right: pb.x + pb.width });
    check(`${name}: nothing in the search view spills outside the panel`, outside.length === 0, outside.join(","));
    check(`${name}: panel fits the viewport`, pb.x >= 0 && pb.x + pb.width <= w + 1, JSON.stringify(pb));
    const filters = await page.locator("[data-research-filter]").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height));
    check(`${name}: type filters wrap instead of overflowing`, filters.every((x) => x > 0 && x < 40));
    if (w < 1024) check(`${name}: backdrop is shown behind the overlay`, (await page.getByRole("button", { name: "Close panels" }).count()) === 1);

    await page.locator("[data-pdf-search-hit]").first().click();
    await page.waitForSelector("[data-pdf-hit-active]", { timeout: 15000 });
    const rb = await page.locator("[data-pdf-reader]").boundingBox();
    check(`${name}: PDF result opens the reader within the viewport`, rb && rb.x >= 0 && rb.x + rb.width <= w + 1);
    await page.keyboard.press("Escape");
    await page.waitForSelector("[data-pdf-reader]", { state: "detached" });
    check(`${name}: closing the reader returns to the search`, await page.locator("[data-research-search]").isVisible());

    await page.locator('[data-research-section="excerpt"]').getByRole("button", { name: "Go to evidence", exact: true }).click();
    await page.waitForSelector('[data-evidence="ev-1"][data-focused]', { timeout: 5000 });
    const eb = await page.locator('[data-evidence="ev-1"]').boundingBox();
    check(`${name}: evidence result shows the record in the panel, in view`, eb && eb.y >= 0 && eb.y < h && eb.x >= pb.x - 1);
    await page.locator("#tab-sources").click();
    check(`${name}: back on Sources, the search is still there`, (await page.getByRole("searchbox", { name: "Search research" }).inputValue()) === "sleep spindles");
    if (w < 1280) {
      await page.getByRole("button", { name: "Hide research panel" }).click();
      check(`${name}: overlay can still be closed from the header`, (await panel.getAttribute("aria-hidden")) === "true");
    }
    check(`${name}: no page or console errors`, errors.length === 0, errors.join(" | "));
  } catch (e) {
    check(`${name}: scenario ran to completion`, false, e.message.split("\n")[0]);
  }
  await context.close();
}
await browser.close();
process.exit(summary() ? 1 : 0);
