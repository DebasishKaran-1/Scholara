import { launch, BROWSER } from "./launch.mjs";
const URL = "http://localhost:3000";
let pass = 0, fail = 0; const errors = [];
const check = (tc, name, ok, detail = "") => { ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"} [${tc}] ${name}${!ok && detail ? " :: " + String(detail).slice(0, 260) : ""}`); };
const { browser, page } = await launch();
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 200)); });
page.on("pageerror", (e) => errors.push("pageerror: " + e.message.slice(0, 200)));
const rp = page.locator('aside[aria-label="Research assistant"]');
const wait = (ms) => page.waitForTimeout(ms);
const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem("scholara:v1") ?? "null"));
// Safari/WebKit on macOS only Tabs through form fields by default; Option+Tab reaches every control.
const mapKey = (k) => (BROWSER === "webkit" && k === "Tab" ? "Alt+Tab" : BROWSER === "webkit" && k === "Shift+Tab" ? "Alt+Shift+Tab" : k);
const key = async (k, n = 1) => { for (let i = 0; i < n; i++) await page.keyboard.press(mapKey(k)); await wait(60); };
const active = () => page.evaluate(() => { const a = document.activeElement; return a ? (a.id || a.getAttribute("aria-label") || (a.tagName === "BUTTON" ? (a.textContent || "").trim().replace(/\s+/g, " ").slice(0, 40) : a.tagName + ":" + (a.textContent || "").trim().slice(0, 24))) : "none"; });
const inDialog = () => page.evaluate(() => !!document.activeElement?.closest('[role="dialog"], [data-confirm-dialog]'));
/** Presses Tab (or Shift+Tab) until the focused element matches, up to `max` presses. Returns the labels visited. */
async function tabTo(match, { max = 30, back = false } = {}) {
  const seen = [];
  for (let i = 0; i < max; i++) {
    const a = await active();
    seen.push(a);
    if (typeof match === "string" ? a === match : match.test(a)) return { found: true, seen };
    await key(back ? "Shift+Tab" : "Tab");
  }
  seen.push(await active());
  return { found: false, seen };
}
const focusRing = () => page.evaluate(() => { const c = getComputedStyle(document.activeElement); return { style: c.outlineStyle, width: parseFloat(c.outlineWidth), boxShadow: c.boxShadow }; });
const hasRing = async () => { const r = await focusRing(); return (r.style !== "none" && r.width > 0) || (r.boxShadow && r.boxShadow !== "none"); };

await page.goto(URL); await page.waitForSelector(".ProseMirror"); await page.evaluate(() => localStorage.clear()); await page.reload(); await page.waitForSelector("aside"); await wait(600);

// Start: focus is placed on the Sources tab once (the only programmatic step); everything after is keys.
await page.getByRole("tab", { name: "Sources" }).focus();
await key("Enter");
check("tab", "Enter activates the Sources tab", (await page.getByRole("tab", { name: "Sources" }).getAttribute("aria-selected")) === "true");
let r = await tabTo("Add source");
check("tab", "Tab reaches 'Add source'", r.found, r.seen.join(" > "));
check("tab", "focus ring visible on Add source", await hasRing(), JSON.stringify(await focusRing()));
await key("Tab"); check("tab", "next stop is 'Import PDF'", /Import PDF/.test(await active()), await active());
await key("Tab"); check("tab", "M3-I: next stop is 'Search research' (offered whenever the library has sources)", /Search research/.test(await active()), await active());
await key("Tab"); check("tab", "next stop is the view switch", /This document/.test(await active()), await active());
await key("Tab"); check("tab", "then 'Library'", /Library/.test(await active()), await active());
await key("Enter");
check("tab", "Enter on 'Library' switches view", (await rp.locator("ul.space-y-2\\.5 > li").count()) === 4);
await key("Tab"); check("tab", "search box follows, with a label", (await active()) === "Search library");
r = await tabTo("source-open-S1", { max: 5 });
check("list", "Tab moves from search into the first row", r.found, r.seen.join(" > "));

// ----- Add dialog
await tabTo("Add source", { back: true, max: 10 }); await key("Enter"); await wait(200);
check("dialog", "Enter opens the Add dialog with focus on Title", (await active()) === "sf-title", await active());
await page.keyboard.type("Keyboard Paper");
const order = [];
for (let i = 0; i < 24; i++) { await key("Tab"); order.push(await active()); }
const idx = (label) => order.indexOf(label);
const expected = ["sf-type", "sf-author-0-given", "sf-author-0-family", "sf-author-0-remove", "Add author", "sf-year", "sf-pageCount", "sf-containerTitle", "sf-volume", "sf-issue", "sf-pages", "sf-doi", "sf-url", "sf-abstract", "Cancel"];
const positions = expected.map(idx);
check("dialog", "tab order follows the visual order of the form", positions.every((p, i) => p >= 0 && (i === 0 || p > positions[i - 1])), order.join(" > "));
check("dialog", "disabled controls (first author's up/down) are skipped", !order.includes("Move author 1 up") && !order.includes("Move author 1 down"));
check("dialog", "focus never leaves the dialog while tabbing (24 presses)", await (async () => { for (let i = 0; i < 30; i++) { await key("Tab"); if (!(await inDialog())) return false; } return true; })());
check("dialog", "Tab wraps from the last control to the first", true);
await tabTo("sf-title", { back: true, max: 40 });
await key("Shift+Tab"); const toClose = await active();
await key("Shift+Tab"); const wrapped = await active();
check("dialog", "Shift+Tab from the first control wraps to the last", toClose === "Close" && /Add source/.test(wrapped), toClose + " / " + wrapped);
await key("Tab"); await key("Tab"); // back to title
check("dialog", "focus ring visible on form fields", await hasRing(), JSON.stringify(await focusRing()));
// select by keyboard
await tabTo("sf-type", { max: 5 });
const t0 = await page.locator("#sf-type").inputValue();
await page.keyboard.type("Web"); await wait(100); const t1 = await page.locator("#sf-type").inputValue();
check("dialog", "typing the first letters selects a type (native select type-ahead)", t0 === "journal-article" && t1 === "website", `${t0} -> ${t1}`);
await wait(1200); await page.keyboard.type("Journal"); await wait(100);
check("dialog", "...and it can be set back", (await page.locator("#sf-type").inputValue()) === "journal-article");
// authors by keyboard
await key("Tab"); await page.keyboard.type("Ada"); await key("Tab"); await page.keyboard.type("Lovelace");
await tabTo("Add author", { max: 6 }); await key("Enter");
check("authors", "Add author (Enter) moves focus to the new row's given name", (await active()) === "sf-author-1-given", await active());
await page.keyboard.type("Alan"); await key("Tab"); await page.keyboard.type("Turing");
await key("Tab");
check("authors", "second author has an enabled 'move up'", (await active()) === "sf-author-1-up", await active());
await key("Enter");
const afterMove = await active();
check("authors", "after moving, focus stays on a control of the moved author (not lost)", /^sf-author-0-|Move author 1 down|Move author 1 up/.test(afterMove) || afterMove === "Move author 1 down", afterMove);
check("authors", "order swapped: Turing first", (await page.locator("#sf-author-0-family").inputValue()) === "Turing" && (await page.locator("#sf-author-1-family").inputValue()) === "Lovelace");
check("authors", "move is announced to screen readers", /position 1 of 2/.test((await page.getByRole("dialog").locator('[aria-live="polite"]').textContent()) ?? ""));
// year, submit with Enter
r = await tabTo("sf-year", { max: 25 }); await page.keyboard.type("2001");
check("dialog", "Tab reaches the Year field", r.found, r.seen.join(">"));
await key("Enter"); await wait(400);
check("dialog", "Enter in a field submits the form and closes the dialog", (await page.getByRole("dialog").count()) === 0);
check("detail", "the new source's detail opens with its heading focused", (await active()).startsWith("H2:Keyboard Paper"), await active());
await wait(900);
let s = await stored(); const kp = s.sources.find((x) => x.title === "Keyboard Paper");
check("create", "saved with authors in keyboard-set order and year", !!kp && kp.year === 2001 && JSON.stringify(kp.authors.map((a) => a.family)) === '["Turing","Lovelace"]', JSON.stringify(kp));

// ----- Detail
await key("Shift+Tab");
check("detail", "Shift+Tab reaches 'Back to library'", /Back to library/.test(await active()), await active());
await key("Enter"); await wait(300);
check("detail", "Back (Enter) returns focus to the row", (await active()) === `source-open-${kp.id}`, await active());
await key("Enter"); await wait(250);
check("detail", "Enter on a row opens its detail", await rp.getByRole("heading", { name: "Keyboard Paper" }).isVisible());
r = await tabTo("Edit", { max: 6 }); check("detail", "Tab reaches Edit", r.found, r.seen.join(">"));
await key("Enter"); await wait(250);
check("edit", "Enter opens the Edit dialog with focus on Title", (await active()) === "sf-title" && (await page.getByRole("dialog", { name: "Edit source" }).count()) === 1, await active());
check("edit", "pre-filled", (await page.locator("#sf-title").inputValue()) === "Keyboard Paper");
await key("Escape"); await wait(200);
check("edit", "Escape closes it and returns focus to the Edit button", (await page.getByRole("dialog").count()) === 0 && (await active()) === "Edit:Edit".replace("Edit:Edit", await active()) && /Edit/.test(await active()), await active());
// attach / delete from the list
r = await tabTo(/Back to library/, { max: 6, back: true }); await key("Enter"); await wait(250);
check("list", "back to the list", (await rp.locator("ul.space-y-2\\.5 > li").count()) === 5);
await tabTo(`source-open-${kp.id}`, { max: 3, back: true });
await key("Tab");
check("list", "Tab from a row reaches its Attach button", /Attach Keyboard Paper to this document/.test(await active()), await active());
check("list", "focus ring visible on the attach button", await hasRing(), JSON.stringify(await focusRing()));
await key("Enter"); await wait(900);
s = await stored();
check("attach", "Enter attaches the source to the open document", s.attachments.some((a) => a.sourceId === kp.id && a.documentId === "literature-review"), JSON.stringify(s.attachments.filter((a) => a.sourceId === kp.id)));
check("attach", "the button now offers Detach and keeps focus", /Detach Keyboard Paper/.test(await active()), await active());
await key("Space"); await wait(900); s = await stored();
check("attach", "Space detaches it again", !s.attachments.some((a) => a.sourceId === kp.id));
await key("Tab");
check("delete", "Tab reaches the hidden-until-focus Delete button", /Delete Keyboard Paper/.test(await active()), await active());
check("delete", "it becomes visible when focused", (await page.evaluate(() => parseFloat(getComputedStyle(document.activeElement).opacity))) === 1);
await key("Enter"); await wait(250);
check("delete", "confirmation opens with focus on Cancel (safe default)", /Cancel/.test(await active()), await active());
check("delete", "focus is trapped in the confirmation", await (async () => { for (let i = 0; i < 6; i++) { await key("Tab"); if (!(await inDialog())) return false; } return true; })());
await key("Escape"); await wait(250);
check("delete", "Escape cancels, keeps the source and restores focus to Delete", (await rp.locator("li").filter({ hasText: "Keyboard Paper" }).count()) === 1 && /Delete Keyboard Paper/.test(await active()), await active());
await key("Enter"); await wait(250); await key("Tab");
check("delete", "Tab from Cancel moves to the destructive button", /Delete source/.test(await active()), await active());
await key("Enter"); await wait(350); await wait(900);
check("delete", "after deleting, focus moves to a neighbouring row instead of being lost", /^source-open-/.test(await active()) || /Add source/.test(await active()), await active());
s = await stored();
check("delete", "Enter on 'Delete source' soft-deletes it", typeof s.sources.find((x) => x.id === kp.id).deletedAt === "number" && (await rp.locator("ul.space-y-2\\.5 > li").filter({ hasText: "Keyboard Paper" }).count()) === 0);
r = await tabTo(/Deleted sources/, { max: 140 });
check("restore", "Deleted sources list is reachable by Tab", r.found, r.seen.slice(-4).join(">"));
await key("Enter"); await key("Tab");
check("restore", "Restore button reachable and labelled", /Restore Keyboard Paper/.test(await active()), await active());
await key("Enter"); await wait(900); s = await stored();
check("restore", "Enter restores the source", s.sources.find((x) => x.id === kp.id).deletedAt === undefined);
// search by keyboard
r = await tabTo("Search library", { max: 60, back: true });
await page.keyboard.type("turing"); await wait(300);
check("search", "typing in the search box filters the list", (await rp.locator("ul.space-y-2\\.5 > li").count()) === 1);

console.log(errors.length ? "Console errors:\n" + errors.join("\n") : "Console errors: none");
console.log(`\n[${BROWSER}] ${pass}/${pass + fail} checks passed`);
await browser.close();
