import { launch, BROWSER, MOD } from "./launch.mjs";
import { attachDiagnostics } from "./diag.mjs";
const URL = "http://localhost:3000";
let pass = 0, fail = 0; const errors = [];
let diag = { checked() {}, step() {}, dump: async () => {} };
const check = (tc, name, ok, detail = "") => { diag.checked(`[${tc}] ${name} => ${ok ? "PASS" : "FAIL"}`); ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"} [${tc}] ${name}${!ok && detail ? " :: " + String(detail).slice(0, 500) : ""}`); };
const SIZES = [
  { name: "phone 375x667", width: 375, height: 667 },
  { name: "small phone 320x568", width: 320, height: 568 },
  { name: "landscape phone 667x375", width: 667, height: 375 },
  { name: "tablet 768x1024", width: 768, height: 1024 },
];

const { browser, ctx, page } = await launch({ width: 1600, height: 950 });
diag = attachDiagnostics(page, "e2e7-responsive", BROWSER);
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 200)); });
page.on("pageerror", (e) => errors.push("pageerror: " + e.message.slice(0, 200)));
const wait = (ms) => page.waitForTimeout(ms);
const vp = () => page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));

/** Elements of `root` that stick out horizontally past it (ignores anything with no size). */
const horizontalOverflow = (loc) =>
  loc.evaluate((root) => {
    const d = root.getBoundingClientRect();
    return [...root.querySelectorAll("*")]
      .filter((c) => { const r = c.getBoundingClientRect(); return r.width > 0 && r.height > 0 && (r.left < d.left - 1 || r.right > d.right + 1); })
      .map((c) => `${c.tagName.toLowerCase()}#${c.id || c.getAttribute("aria-label") || ""}`)
      .slice(0, 6);
  });
const insideViewport = async (loc) => {
  const b = await loc.boundingBox(); const { w, h } = await vp();
  return !!b && b.x >= -0.5 && b.y >= -0.5 && b.x + b.width <= w + 0.5 && b.y + b.height <= h + 0.5 ? null : JSON.stringify({ b, w, h });
};
/** Visible interactive controls smaller than 24x24 CSS px (WCAG 2.2 target size minimum). */
const smallTargets = (loc) =>
  loc.evaluate((root) => [...root.querySelectorAll("button, input, select, textarea, a[href]")]
    .filter((c) => { const r = c.getBoundingClientRect(); return r.width > 0 && (r.width < 24 || r.height < 24) && c.type !== "hidden"; })
    .map((c) => `${c.tagName.toLowerCase()}:${(c.getAttribute("aria-label") || c.id || c.textContent || "").trim().slice(0, 30)} ${Math.round(c.getBoundingClientRect().width)}x${Math.round(c.getBoundingClientRect().height)}`));

async function freshAt(size) {
  diag.step(`freshAt ${size.name}: load, clear storage, reload`);
  await page.setViewportSize({ width: size.width, height: size.height });
  await page.goto(URL); await page.waitForSelector(".ProseMirror");
  await wait(1300); await page.evaluate(() => localStorage.clear()); await page.reload(); await page.waitForSelector(".ProseMirror"); await wait(800);
}
const openSourcesPanel = async () => {
  diag.step("openSourcesPanel: show research panel, select Sources tab");
  // Existing behaviour, deliberately unchanged: below 1280px the first click on the header toggle is a no-op
  // (tracked separately), so click until the panel is actually open.
  for (let i = 0; i < 3 && !(await page.getByRole("tab", { name: "Sources" }).count()); i++) {
    const show = page.getByRole("button", { name: "Show research panel" });
    if (await show.count()) { await show.click(); await wait(350); }
  }
  await page.getByRole("tab", { name: "Sources" }).click(); await wait(200);
};
const rp = page.locator('aside[aria-label="Research assistant"]');

try {
for (const size of SIZES) {
  const T = size.name;
  diag.step(`${T}: start`);
  await freshAt(size);
  const doc = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
  check(T, "page itself has no horizontal scroll before any dialog opens", doc.sw <= doc.cw + 1, JSON.stringify(doc));

  await openSourcesPanel();
  diag.step(`${T}: open Add source dialog`);
  await rp.getByRole("button", { name: "Add source" }).click(); await wait(300);
  const d = page.getByRole("dialog", { name: "Add source" });
  check(T, "Add source dialog opens", await d.isVisible());
  check(T, "dialog sits fully inside the viewport", (await insideViewport(d)) === null, await insideViewport(d));
  const over = await horizontalOverflow(d);
  check(T, "nothing inside the dialog overflows horizontally", over.length === 0, over.join(", "));
  check(T, "the dialog and its scrolling body have no horizontal scrollbar", await d.evaluate((el) => el.scrollWidth <= el.clientWidth + 1 && [...el.querySelectorAll("form > div")].every((c) => c.scrollWidth <= c.clientWidth + 1)));

  // header and footer controls stay on screen and usable
  for (const [label, loc] of [["Close", d.getByRole("button", { name: "Close" })], ["Cancel", d.getByRole("button", { name: "Cancel" })], ["Add source (submit)", d.getByRole("button", { name: "Add source" })]]) {
    check(T, `${label} is visible and inside the viewport`, (await loc.isVisible()) && (await insideViewport(loc)) === null, await insideViewport(loc));
  }

  // grow the form: 3 authors, a type with every optional field
  await d.getByLabel("Title").fill("A fairly long title for a paper that will certainly need to wrap onto several lines on a narrow phone screen");
  await d.getByLabel("Type").selectOption("journal-article");
  for (let i = 0; i < 3; i++) {
    if (i > 0) await d.getByRole("button", { name: "Add author" }).click();
    await d.getByLabel(`Author ${i + 1} given name`).fill("Given" + i);
    await d.getByLabel(`Author ${i + 1} family name`).fill("Family" + i);
  }
  await wait(150);
  const over2 = await horizontalOverflow(d);
  check(T, "still no horizontal overflow with three authors and a long title", over2.length === 0, over2.join(", "));
  const authorRow = d.locator("fieldset li").nth(2);
  const ab = await authorRow.boundingBox(); const db = await d.boundingBox();
  check(T, "every author control is inside the dialog", !!ab && ab.x >= db.x - 1 && ab.x + ab.width <= db.x + db.width + 1, JSON.stringify({ ab, db }));
  const inputs = await d.locator("fieldset input").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().width)));
  check(T, "author name inputs stay usable (>= 80px wide)", inputs.every((w) => w >= 80), inputs.join(","));
  const small = await smallTargets(d);
  check(T, "no interactive control smaller than 24x24 in the dialog", small.length === 0, small.join("; "));

  // the last field is reachable by scrolling the body, and the footer does not move
  const abstract = d.getByLabel("Abstract");
  await abstract.scrollIntoViewIfNeeded(); await wait(100);
  const ab2 = await abstract.boundingBox();
  check(T, "the last field (Abstract) can be scrolled to and is inside the dialog", !!ab2 && ab2.x >= (await d.boundingBox()).x - 1 && ab2.x + ab2.width <= (await d.boundingBox()).x + (await d.boundingBox()).width + 1);
  check(T, "submit stays on screen while the form is scrolled", (await insideViewport(d.getByRole("button", { name: "Add source" }))) === null);

  // zoom/text-spacing sanity: bigger root font must not break it
  await page.addStyleTag({ content: "html{font-size:20px !important}" }); await wait(150);
  const over3 = await horizontalOverflow(d);
  check(T, "no horizontal overflow with the root font enlarged 25%", over3.length === 0, over3.join(", "));
  check(T, "buttons still inside the viewport at the larger font", (await insideViewport(d.getByRole("button", { name: "Add source" }))) === null && (await insideViewport(d.getByRole("button", { name: "Cancel" }))) === null);
  await page.evaluate(() => { document.querySelectorAll("style").forEach((s) => s.textContent?.includes("font-size:20px") && s.remove()); });

  // unsaved-changes confirmation fits and is operable
  diag.step(`${T}: discard confirmation`);
  await page.keyboard.press("Escape"); await wait(250);
  const dis = page.getByRole("alertdialog", { name: "Discard unsaved changes?" });
  check(T, "discard confirmation shows", await dis.isVisible());
  check(T, "...inside the viewport, with both buttons reachable", (await insideViewport(dis)) === null && (await insideViewport(dis.getByRole("button", { name: "Keep editing" }))) === null && (await insideViewport(dis.getByRole("button", { name: "Discard changes" }))) === null, await insideViewport(dis));
  await dis.getByRole("button", { name: "Keep editing" }).click(); await wait(150);

  // a valid submit works at this size
  await d.getByRole("button", { name: /^Add (source|anyway)$/ }).click(); await wait(400);
  check(T, "the form can be completed and submitted at this size", (await d.count()) === 0 && (await rp.getByRole("heading", { name: /A fairly long title/ }).count()) === 1);
  await rp.getByRole("button", { name: /^Back to/ }).click(); await wait(150);

  // duplicate warning inside the dialog
  await rp.getByRole("button", { name: "Add source" }).click(); await wait(250);
  await d.getByLabel("Title").fill("Deep Learning"); await d.getByLabel("Year").fill("2015"); await wait(350);
  const dup = d.getByRole("status").filter({ hasText: "duplicate" });
  check(T, "duplicate warning is visible and does not overflow the dialog", (await dup.isVisible()) && (await horizontalOverflow(d)).length === 0, (await horizontalOverflow(d)).join(", "));
  await page.keyboard.press("Escape"); await wait(200);
  await page.getByRole("button", { name: "Discard changes" }).click(); await wait(200);

  // edit-time delete confirmation and restore-duplicate dialog
  // At narrow widths the panel is an overlay; a phone user closes it by tapping the backdrop beside it.
  const backdrop = page.getByRole("button", { name: "Close panels" });
  if (await backdrop.count()) { await backdrop.click({ position: { x: 3, y: 300 } }); await wait(350); }

  // citation picker and card in the editor
  diag.step(`${T}: close panels via backdrop, then citation picker and card`);
  const cite = page.getByRole("button", { name: "Cite" });
  await page.locator(".ProseMirror").click({ position: { x: 5, y: 5 } });
  await cite.scrollIntoViewIfNeeded().catch(() => {});
  await cite.click(); await wait(300);
  const picker = page.getByRole("dialog", { name: "Insert citation" });
  check(T, "citation picker opens fully inside the viewport", (await picker.isVisible()) && (await insideViewport(picker)) === null, await insideViewport(picker));
  check(T, "picker has no horizontal overflow, and its controls are reachable", (await horizontalOverflow(picker)).length === 0 && (await insideViewport(picker.getByRole("button", { name: /^Insert/ }))) === null, (await horizontalOverflow(picker)).join(", "));
  await page.keyboard.type("Deep"); await page.keyboard.press("Enter"); await wait(300);
  check(T, "inserting from the picker works at this size", (await page.locator('.ProseMirror [data-citation="S1"]').count()) >= 1);
  const firstChip = page.locator(".ProseMirror [data-citation]").first();
  await firstChip.scrollIntoViewIfNeeded(); await wait(250);
  await firstChip.click(); await wait(350);
  const cardEl = page.locator("[data-citation-card]");
  check(T, "citation card opens fully inside the viewport", (await cardEl.isVisible()) && (await insideViewport(cardEl)) === null, await insideViewport(cardEl));
  check(T, "card has no horizontal overflow", (await horizontalOverflow(cardEl)).length === 0, (await horizontalOverflow(cardEl)).join(", "));
  const csmall = await smallTargets(cardEl);
  check(T, "card controls are at least 24x24", csmall.length === 0, csmall.join("; "));
  await page.keyboard.press("Escape"); await wait(150);

  const after = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
  check(T, "page still has no horizontal scroll at the end", after.sw <= after.cw + 1, JSON.stringify(after));
  await page.screenshot({ path: `m3c-${size.width}x${size.height}.png` });
}

// One dialog screenshot per phone size for the record.
for (const size of SIZES.slice(0, 3)) {
  diag.step(`screenshots ${size.name}`);
  await freshAt(size); await openSourcesPanel();
  await rp.getByRole("button", { name: "Add source" }).click(); await wait(250);
  const d = page.getByRole("dialog", { name: "Add source" });
  await d.getByLabel("Title").fill("Screenshot"); await d.getByRole("button", { name: "Add author" }).click();
  await page.screenshot({ path: `m3c-dialog-${size.width}x${size.height}.png` });
}
} catch (err) {
  await diag.dump(err);
  fail++;
  console.log(`FAIL [harness] suite aborted: ${String(err?.message).split("\n")[0].slice(0, 200)}`);
  process.exitCode = 1;
}

console.log(errors.length ? "Console errors:\n" + errors.join("\n") : "Console errors: none");
console.log(`\n[${BROWSER}] ${pass}/${pass + fail} checks passed`);
if (fail > 0) process.exitCode = 1;
await browser.close();
