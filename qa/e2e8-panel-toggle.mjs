import { launch, BROWSER } from "./launch.mjs";
import { attachDiagnostics } from "./diag.mjs";
const URL = "http://localhost:3000";
let pass = 0, fail = 0; let diag = { checked() {}, step() {}, dump: async () => {} };
const check = (tc, name, ok, detail = "") => { diag.checked(`[${tc}] ${name} => ${ok ? "PASS" : "FAIL"}`); ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"} [${tc}] ${name}${!ok && detail ? " :: " + String(detail).slice(0, 400) : ""}`); };
const { browser, page } = await launch({ width: 1600, height: 950 });
diag = attachDiagnostics(page, "e2e8-panel-toggle", BROWSER);
const wait = (ms) => page.waitForTimeout(ms);
const panel = page.locator('aside[aria-label="Research assistant"]');
const hide = () => page.getByRole("button", { name: "Hide research panel" });
const show = () => page.getByRole("button", { name: "Show research panel" });
const isOpen = () => panel.evaluate((el) => !el.hasAttribute("inert") && el.getAttribute("aria-hidden") !== "true");
const waitState = (open) => page.waitForFunction(([sel, want]) => { const el = document.querySelector(sel); return !!el && (!el.hasAttribute("inert") && el.getAttribute("aria-hidden") !== "true") === want; }, ['aside[aria-label="Research assistant"]', open], { timeout: 5000 });
/** What element is actually on top at the centre of the header toggle. */
const topElementIsToggle = () => page.evaluate(() => {
  const b = [...document.querySelectorAll("button")].find((x) => /research panel/.test(x.getAttribute("aria-label") || ""));
  if (!b) return "no toggle";
  const r = b.getBoundingClientRect();
  const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
  return hit && (hit === b || b.contains(hit)) ? null : `covered by <${hit?.tagName.toLowerCase()} aria-label="${hit?.getAttribute("aria-label") ?? ""}">`;
});
async function fresh(width, height) {
  await page.setViewportSize({ width, height });
  await page.goto(URL); await page.waitForSelector(".ProseMirror");
  await wait(1300); await page.evaluate(() => localStorage.clear()); await page.reload(); await page.waitForSelector(".ProseMirror"); await wait(700);
}
/** Opens the panel with ONE click on the header toggle (the first-click bug is fixed, so no retries). */
async function openPanel() { await show().click(); await waitState(true); }

const sidebar = page.locator('aside[aria-label="Navigation and documents"]');
const sideOpen = () => sidebar.evaluate((el) => !el.hasAttribute("inert") && el.getAttribute("aria-hidden") !== "true");
const waitSide = (open) => page.waitForFunction(([sel, want]) => { const el = document.querySelector(sel); return !!el && (!el.hasAttribute("inert") && el.getAttribute("aria-hidden") !== "true") === want; }, ['aside[aria-label="Navigation and documents"]', open], { timeout: 5000 });
const hideSide = () => page.getByRole("button", { name: "Hide sidebar" });
const showSide = () => page.getByRole("button", { name: "Show sidebar" });
const sideToggleCovered = () => page.evaluate(() => {
  const b = [...document.querySelectorAll("button")].find((x) => /sidebar/.test(x.getAttribute("aria-label") || ""));
  if (!b) return "no toggle";
  const r = b.getBoundingClientRect(); const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
  return hit && (hit === b || b.contains(hit)) ? null : `covered by <${hit?.tagName.toLowerCase()} aria-label="${hit?.getAttribute("aria-label") ?? ""}">`;
});

try {
  // ---------- Narrow screens (the panel is an overlay)
  for (const [width, height, overlayWithBackdrop] of [[375, 667, true], [320, 568, true], [1100, 800, false]]) {
    const T = `${width}x${height}`;
    diag.step(`${T}: open panel`);
    await fresh(width, height);
    await openPanel();
    check(T, "the panel is open", await isOpen());
    check(T, "'Hide research panel' is in the header and visible", (await hide().count()) === 1 && (await hide().isVisible()));
    check(T, "it is NOT covered by the overlay (hit-test at its centre)", (await topElementIsToggle()) === null, await topElementIsToggle());
    const geo = await page.evaluate(() => {
      const a = document.querySelector('aside[aria-label="Research assistant"]').getBoundingClientRect();
      const h = document.querySelector("header").getBoundingClientRect();
      return { panelTop: Math.round(a.top), headerBottom: Math.round(h.bottom), panelRight: Math.round(a.right), vw: innerWidth, tabsVisible: [...document.querySelectorAll('[role="tab"]')].every((t) => { const r = t.getBoundingClientRect(); return r.width > 0 && r.top >= h.bottom - 1 && r.right <= innerWidth + 1; }) };
    });
    check(T, "the panel starts below the header (overlay keeps its width and side)", geo.panelTop >= geo.headerBottom - 1 && geo.panelRight <= geo.vw + 1, JSON.stringify(geo));
    check(T, "all three panel tabs are fully visible and not under the header", geo.tabsVisible, JSON.stringify(geo));

    const tabs = await page.evaluate(() => [...document.querySelectorAll('[role="tab"]')].map((t) => {
      const span = t.querySelector("span"), svg = t.querySelector("svg"), r = t.getBoundingClientRect();
      return { name: t.textContent?.trim(), iconShown: !!svg && svg.getBoundingClientRect().width > 0, labelClipped: !!span && span.scrollWidth > span.clientWidth + 1 && getComputedStyle(span).position !== "absolute", inside: r.left >= 0 && r.right <= innerWidth + 1, w: Math.round(r.width) };
    }));
    // Five tabs: labels below 420px would not fit, so narrow screens show icons (the name stays available); wider ones show readable labels.
    const narrowScreen = width < 420;
    check(T, narrowScreen ? "all five tabs show an icon and keep their accessible name (Outline, Sources, Evidence, References, AI Chat)" : "all five tab labels are fully readable, not truncated",
      tabs.length === 5 && tabs.map((t) => t.name).join("|") === "Outline|Sources|Evidence|References|AI Chat" && tabs.every((t) => t.inside && (narrowScreen ? t.iconShown : !t.labelClipped && !t.iconShown)), JSON.stringify(tabs));
    check(T, "each tab is wide enough to tap (at least 40px)", tabs.every((t) => t.w >= 40), JSON.stringify(tabs.map((t) => t.w)));
    diag.step(`${T}: close with a normal click`);
    await hide().click(); await waitState(false);
    check(T, "a plain click on the header control closes the panel", !(await isOpen()));
    check(T, "the control flips to 'Show research panel'", (await show().count()) === 1 && (await hide().count()) === 0);
    check(T, "closing it left the editor intact", (await page.locator(".ProseMirror").count()) === 1);

    diag.step(`${T}: close with the keyboard`);
    await openPanel();
    await hide().focus(); await page.keyboard.press("Enter"); await waitState(false);
    check(T, "keyboard: Enter on the focused control closes the panel", !(await isOpen()));
    check(T, "keyboard: focus stays on the header control", await page.evaluate(() => /research panel/.test(document.activeElement?.getAttribute("aria-label") ?? "")));

    diag.step(`${T}: open and close repeatedly`);
    for (let i = 0; i < 3; i++) { await show().click(); await waitState(true); await hide().click(); await waitState(false); }
    check(T, "after the first open, repeated open/close cycles are reliable", !(await isOpen()));

    if (overlayWithBackdrop) {
      diag.step(`${T}: backdrop`);
      await openPanel();
      const backdrop = page.getByRole("button", { name: "Close panels" });
      check(T, "the backdrop is still present while the panel is open", (await backdrop.count()) === 1);
      await backdrop.click({ position: { x: 3, y: 300 } }); await waitState(false);
      check(T, "tapping the backdrop strip still closes the panel (behaviour preserved)", !(await isOpen()));
    }

    diag.step(`${T}: header lifted only while open`);
    const z = () => page.evaluate(() => getComputedStyle(document.querySelector("header")).zIndex);
    check(T, "header is lifted above the backdrop only while the panel is open", (await z()) === "auto");
    await openPanel();
    check(T, "...and while open it sits above the backdrop", (await z()) === "35", await z());
    await hide().click(); await waitState(false);
  }

  // ---------- First click below 1280px opens the panel (no retries, no waits before the click)
  for (const [width, height] of [[320, 568], [375, 667], [768, 1024], [1000, 800], [1100, 800], [1279, 800]]) {
    const T = `first-click ${width}x${height}`;
    diag.step(T);
    await fresh(width, height);
    check(T, "starts with the research panel closed", !(await isOpen()));
    await show().click(); await waitState(true);
    check(T, "the FIRST click on 'Show research panel' opens it", await isOpen());
    await hide().click(); await waitState(false);
    check(T, "next click closes it", !(await isOpen()));
    await show().click(); await waitState(true);
    check(T, "and the next opens it again", await isOpen());
  }

  // ---------- Left sidebar overlay (below lg)
  for (const [width, height] of [[375, 667], [320, 568], [768, 1024], [1000, 800]]) {
    const T = `sidebar ${width}x${height}`;
    diag.step(T);
    await fresh(width, height);
    check(T, "sidebar starts closed", !(await sideOpen()));
    await showSide().click(); await waitSide(true);
    check(T, "the FIRST click on 'Show sidebar' opens it", await sideOpen());
    check(T, "'Hide sidebar' is visible and NOT covered", (await hideSide().isVisible()) && (await sideToggleCovered()) === null, await sideToggleCovered());
    const geo = await page.evaluate(() => { const a = document.querySelector('aside[aria-label="Navigation and documents"]').getBoundingClientRect(); const h = document.querySelector("header").getBoundingClientRect(); return { top: Math.round(a.top), headerBottom: Math.round(h.bottom), left: Math.round(a.left) }; });
    check(T, "sidebar starts below the header and stays on the left edge", geo.top >= geo.headerBottom - 1 && geo.left === 0, JSON.stringify(geo));
    check(T, "backdrop present while open", (await page.getByRole("button", { name: "Close panels" }).count()) === 1);
    await hideSide().click(); await waitSide(false);
    check(T, "plain click on 'Hide sidebar' closes it", !(await sideOpen()));
    await showSide().click(); await waitSide(true);
    await hideSide().focus(); await page.keyboard.press("Enter"); await waitSide(false);
    check(T, "keyboard: Enter on the focused control closes it", !(await sideOpen()));
    for (let i = 0; i < 3; i++) { await showSide().click(); await waitSide(true); await hideSide().click(); await waitSide(false); }
    check(T, "repeated open/close is reliable", !(await sideOpen()));
    await showSide().click(); await waitSide(true);
    await page.getByRole("button", { name: "Close panels" }).click({ position: { x: width - 3, y: 300 } }); await waitSide(false);
    check(T, "tapping the backdrop (right strip) still closes the sidebar", !(await sideOpen()));
    const z = () => page.evaluate(() => getComputedStyle(document.querySelector("header")).zIndex);
    check(T, "header has no stacking override while closed", (await z()) === "auto");
    await showSide().click(); await waitSide(true);
    check(T, "header sits above the backdrop while the sidebar is open", (await z()) === "35", await z());
    await hideSide().click(); await waitSide(false);
  }

  // ---------- Sidebar and research panel stay consistent
  for (const [width, height] of [[375, 667], [768, 1024]]) {
    const T = `both panels ${width}x${height}`;
    diag.step(T);
    await fresh(width, height);
    await showSide().click(); await waitSide(true);
    await hideSide().click(); await waitSide(false);
    await show().click(); await waitState(true);
    check(T, "opening the research panel after the sidebar works first time", await isOpen());
    await page.getByRole("button", { name: "Close panels" }).click({ position: { x: 3, y: 300 } }); await waitState(false);
    check(T, "backdrop closes it", !(await isOpen()) && !(await sideOpen()));
  }

  // ---------- Desktop (panel is part of the layout)
  for (const [width, height] of [[1600, 950], [1300, 900]]) {
    const T = `desktop ${width}x${height}`;
    diag.step(`${T}`);
    await fresh(width, height);
    const geo = await page.evaluate(() => {
      const a = document.querySelector('aside[aria-label="Research assistant"]').getBoundingClientRect();
      const h = document.querySelector("header");
      return { panelTop: Math.round(a.top), position: getComputedStyle(document.querySelector('aside[aria-label="Research assistant"]')).position, headerZ: getComputedStyle(h).zIndex, headerPos: getComputedStyle(h).position, backdropShown: (() => { const b = document.querySelector('[aria-label="Close panels"]'); return !!b && getComputedStyle(b).display !== "none"; })() };
    });
    check(T, "panel is in normal flow and starts at the very top, as before", geo.panelTop === 0 && geo.position === "static", JSON.stringify(geo));
    const sb = await page.evaluate(() => { const e = document.querySelector('aside[aria-label="Navigation and documents"]'); return { top: Math.round(e.getBoundingClientRect().top), pos: getComputedStyle(e).position }; });
    check(T, "sidebar is in normal flow and starts at the very top", sb.top === 0 && sb.pos === "static", JSON.stringify(sb));
    check(T, "header has no stacking override at desktop width", geo.headerZ === "auto" && geo.headerPos === "static", JSON.stringify(geo));
    check(T, "the backdrop is not displayed at desktop width (existing lg:hidden)", !geo.backdropShown, JSON.stringify(geo));
    const startOpen = await isOpen();
    check(T, "the header control is not covered", (await topElementIsToggle()) === null, await topElementIsToggle());
    const label = startOpen ? hide() : show();
    await label.click(); await waitState(!startOpen);
    check(T, "toggling the panel works at desktop width", (await isOpen()) === !startOpen);
    await (startOpen ? show() : hide()).click(); await waitState(startOpen);
    check(T, "...and toggles back", (await isOpen()) === startOpen);
  }
} catch (err) {
  await diag.dump(err);
  fail++;
  console.log(`FAIL [harness] suite aborted: ${String(err?.message).split("\n")[0].slice(0, 200)}`);
  process.exitCode = 1;
}
console.log(`\n[${BROWSER}] ${pass}/${pass + fail} checks passed`);
if (fail > 0) process.exitCode = 1;
await browser.close();
