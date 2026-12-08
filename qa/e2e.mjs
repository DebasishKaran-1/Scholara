import { launch, BROWSER } from "./launch.mjs";
const URL = "http://localhost:3000";
const results = [];
const errors = [];
const check = (tc, name, ok, detail = "") => { results.push({ tc, name, ok: !!ok }); console.log(`${ok ? "PASS" : "FAIL"} [${tc}] ${name}${!ok && detail ? " :: " + detail : ""}`); };

const { browser, ctx, page } = await launch();
page.on("console", (m) => { if (["error", "warning"].includes(m.type())) errors.push(`${m.type()}: ${m.text().slice(0, 200)}`); });
page.on("pageerror", (e) => errors.push("pageerror: " + e.message.slice(0, 200)));

const side = page.locator('aside[aria-label="Navigation and documents"]');
const ed = page.locator(".ProseMirror");
const doc = (t) => side.getByRole("button", { name: t, exact: true });
const open = async (t) => { await doc(t).click(); await page.waitForTimeout(250); };
const h1 = async () => (await ed.locator("h1").first().textContent())?.trim();
const wait = (ms) => page.waitForTimeout(ms);

await page.goto(URL); await ed.waitFor(); await wait(500);

// 1. Document switching
await open("Introduction");
check(1, "Introduction loads", (await h1()) === "Introduction", await h1());
check(1, "Introduction highlighted", (await doc("Introduction").getAttribute("aria-current")) === "true");
await open("Methodology");
check(1, "Methodology loads", (await h1()) === "Methodology", await h1());
await open("Literature Review");
check(1, "Lit review loads w/ citations", (await h1()) === "Literature Review" && (await ed.locator("[data-citation]").count()) >= 5);
check(1, "Only one active doc", (await side.locator('[aria-current="true"]').count()) === 1);

// 2. Formatting (in Introduction, last empty paragraph)
await open("Introduction");
const lastP = ed.locator("p").last();
await lastP.click();
await page.keyboard.type("Alpha beta gamma");
await page.keyboard.press("Shift+Meta+ArrowLeft");
const tb = (n) => page.getByRole("toolbar").getByRole("button", { name: n, exact: true });
await tb("Bold").click(); await wait(120); check(2, "Bold", (await ed.locator("strong", { hasText: "Alpha beta gamma" }).count()) === 1);
await tb("Italic").click(); await wait(120); check(2, "Italic", (await ed.locator("em", { hasText: "Alpha beta gamma" }).count()) === 1);
const setHeading = async (label) => { await page.getByRole("toolbar").locator('button[aria-haspopup="listbox"]').click(); await page.getByRole("option", { name: label }).click(); await wait(120); };
for (const lvl of [1, 2, 3]) { await setHeading(`Heading ${lvl}`); check(2, `Heading ${lvl}`, (await ed.locator(`h${lvl}`, { hasText: "Alpha beta gamma" }).count()) === 1); }
await setHeading("Paragraph");
await page.keyboard.press("Meta+ArrowRight"); await page.keyboard.press("Enter");
await page.keyboard.type("Item one"); await tb("Bullet list").click(); await wait(120);
check(2, "Bullet list", (await ed.locator("ul li", { hasText: "Item one" }).count()) === 1, (await ed.innerHTML()).slice(-400));
await tb("Bullet list").click(); await wait(120); await page.keyboard.press("Enter"); await page.keyboard.type("Num one"); await tb("Numbered list").click(); await wait(120);
check(2, "Numbered list", (await ed.locator("ol li", { hasText: "Num one" }).count()) === 1);
await tb("Numbered list").click(); await wait(120); await page.keyboard.press("Enter"); await page.keyboard.type("linktext");
await page.keyboard.press("Shift+Meta+ArrowLeft"); await tb("Link").click(); await wait(120);
await page.getByPlaceholder(/URL/).fill("example.com"); await page.keyboard.press("Enter");
check(2, "Link", (await ed.locator('a[href="https://example.com"]', { hasText: "linktext" }).count()) === 1, (await ed.innerHTML()).slice(-500));
// formatting persists switching docs
await open("Methodology"); await open("Introduction");
check(2, "Formatting survives doc switch", (await ed.locator("strong, em").count()) >= 1 && (await ed.locator("a[href]").count()) >= 1);

// 3. Autocomplete
await open("Methodology");
await ed.locator("p").nth(0).click(); await page.keyboard.press("Meta+ArrowRight"); await page.keyboard.press("Enter");
await page.keyboard.type("This paragraph is long enough to trigger an inline suggestion now.", { delay: 5 });
await wait(1800);
const ghost = page.locator(".ghost-suggestion");
check(3, "Suggestion appears after pause", (await ghost.count()) === 1);
const gtext = (await ghost.count()) ? await ghost.textContent() : "";
await page.keyboard.press("Tab");
check(3, "Tab accepts suggestion", gtext && (await ed.textContent()).includes(gtext.trim()) && (await ghost.count()) === 0);
await page.keyboard.type(" More text here to retrigger the suggestion engine.", { delay: 5 }); await wait(1800);
check(3, "Suggestion reappears", (await ghost.count()) === 1);
await page.keyboard.press("Escape");
check(3, "Escape dismisses", (await ghost.count()) === 0);
const pb = await ed.locator("p").nth(1).textContent(); await page.keyboard.type("x"); check(3, "Typing unaffected after dismiss", (await ed.locator("p").nth(1).textContent()) === pb + "x", pb.slice(-60));
await page.getByRole("switch").click();
await page.keyboard.type(" And some further words to go past the pause threshold.", { delay: 5 }); await wait(1800);
check(3, "Toggle off suppresses suggestions", (await ghost.count()) === 0);
await page.getByRole("switch").click();

// 4. Citation card
await open("Literature Review");
await ed.locator("[data-citation]").first().click(); await wait(300);
const card = page.locator('[aria-label="Source details"]');
check(4, "Card opens on [S1] click", (await card.count()) === 1);
if (await card.count()) {
  const t = await card.textContent();
  check(4, "Card shows title/author/venue/year", /Deep Learning/.test(t) && /LeCun/.test(t) && /Nature/.test(t) && /2015/.test(t), t.slice(0, 120));
  await page.mouse.click(1150, 250); await wait(200);
  check(4, "Outside click dismisses", (await card.count()) === 0);
  await ed.locator("[data-citation]").first().click(); await wait(200); await page.keyboard.press("Escape"); await wait(150);
  check(4, "Escape dismisses", (await card.count()) === 0);
} else check(4, "Card content/dismiss", false, "no card");

// 5. Outline
const rp = page.locator('aside[aria-label="Research assistant"]');
await rp.getByRole("tab", { name: "Outline" }).click();
const items = rp.locator('nav[aria-label="Document outline"] button');
const n = await items.count();
check(5, "Outline lists 5 headings", n === 5, String(n));
let navOk = true, activeOk = true;
for (let i = 0; i < n; i++) {
  await items.nth(i).click(); await wait(700);
  const txt = (await items.nth(i).textContent()).trim();
  const hd = ed.locator("h1,h2,h3").nth(i);
  const box = await hd.boundingBox(); const sc = await page.locator(".overflow-y-auto").filter({ has: ed }).boundingBox();
  if (!box || box.y < sc.y - 5 || box.y > sc.y + sc.height - 40) { navOk = false; console.log("  nav miss", txt, box?.y); }
  if ((await items.nth(i).getAttribute("aria-current")) !== "true") { activeOk = false; console.log("  active miss", txt); }
}
check(5, "Click scrolls to each heading (incl. nested)", navOk);
check(5, "Clicked heading becomes active", activeOk);
// scroll-spy
const scroller = page.locator("div.overflow-y-auto").filter({ has: ed });
await scroller.evaluate((el) => (el.scrollTop = 0)); await wait(300);
await scroller.evaluate((el) => (el.scrollTop = el.scrollHeight)); await wait(500);
const act = await rp.locator('nav[aria-label="Document outline"] button[aria-current="true"]').allTextContents();
check(5, "Scroll-spy updates active heading", act.length === 1 && /Open Questions/.test(act[0]), JSON.stringify(act));

// 6. Right panel
for (const [tab, probe] of [["Sources", "Add source"], ["AI Chat", "Ask about your research"], ["Outline", "Literature Review"]]) {
  await rp.getByRole("tab", { name: tab }).click(); await wait(150);
  const sel = (await rp.getByRole("tab", { name: tab }).getAttribute("aria-selected")) === "true";
  const vis = tab === "AI Chat" ? await rp.getByPlaceholder(probe).isVisible() : await rp.getByText(probe).first().isVisible();
  check(6, `${tab} tab renders & selected`, sel && vis);
}
await rp.getByRole("tab", { name: "AI Chat" }).click();
await rp.getByPlaceholder(/Ask about/).fill("Which sources discuss the Transformer?"); await page.keyboard.press("Enter"); await wait(1400);
check(6, "Chat mock reply w/ citations", (await rp.getByText("Sources cited").count()) === 1);
await rp.getByRole("tab", { name: "Outline" }).click(); await rp.getByRole("tab", { name: "AI Chat" }).click();
check(6, "Chat history kept across tabs", (await rp.getByText("Which sources discuss the Transformer?").count()) >= 1);
check(6, "Editor intact after tab switching", (await ed.locator("[data-citation]").count()) >= 5);

// 7. Projects
const docCount = () => side.locator("li button[aria-current], li button:not([aria-haspopup]):not(:has-text(\"New Document\"))").count();
const before7 = await docCount();
await side.getByRole("button", { name: "New Project" }).click(); await wait(400);
check(7, "New project in sidebar", (await side.getByText("Untitled Project 2").count()) === 1);
check(7, "Opens its (blank) document", (await doc("Untitled document").getAttribute("aria-current")) === "true" && (await ed.locator("h1").count()) === 0);
await lastP.click().catch(() => {}); await ed.locator("p").last().click(); await page.keyboard.type("Project two text");
await open("Methodology"); // original project
check(7, "Original project docs unaffected", !(await ed.textContent()).includes("Project two text") && (await h1()) === "Methodology");
check(7, "Original tree intact", (await docCount()) === before7 + 1);
await side.getByRole("button", { name: "Untitled Project 2", exact: true }).click();
check(7, "Project folder collapses independently", (await doc("Methodology").count()) === 1);
await side.getByRole("button", { name: "Untitled Project 2", exact: true }).click();

// 8. Sidebar
await open("Literature Review");
const w0 = (await ed.boundingBox()).width;
await page.getByRole("button", { name: "Hide sidebar" }).click(); await wait(400);
const w1 = (await page.locator("main").boundingBox()).width;
check(8, "Main widens when sidebar hidden", w1 > 1000 + 200, String(w1));
check(8, "No horizontal overflow", await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
await page.getByRole("button", { name: "Show sidebar" }).click(); await wait(400);
check(8, "Active selection intact after reopen", (await doc("Literature Review").getAttribute("aria-current")) === "true");
check(8, "Tree intact after reopen", (await docCount()) === before7 + 1);

// 9. Persistence
await open("Introduction");
await ed.locator("p").last().click(); await page.keyboard.press("Meta+ArrowRight"); await page.keyboard.press("Enter");
await page.keyboard.type("PERSIST-MARKER-123"); await wait(2600);
await open("Methodology"); await open("Introduction");
check(9, "Edit intact after switching", (await ed.textContent()).includes("PERSIST-MARKER-123"));
await page.reload(); await ed.waitFor(); await wait(800);
check(9, "Active doc restored after refresh", (await h1()) === "Introduction", await h1());
check(9, "Edit survives refresh", (await ed.textContent()).includes("PERSIST-MARKER-123"));
check(9, "Formatting survives refresh", (await ed.locator("strong").count()) >= 1 && (await ed.locator("a[href]").count()) >= 1);
check(9, "Created project survives refresh", (await side.getByText("Untitled Project 2").count()) === 1);
await open("Methodology");
check(9, "Methodology edit survives refresh", (await ed.textContent()).includes("trigger an inline suggestion"));
await doc("Untitled document").click(); await wait(300);
check(9, "New project's text survives", (await ed.textContent()).includes("Project two text"));
// malformed storage
await wait(1500); await page.evaluate(() => localStorage.setItem("scholara:v1", "{not json"));
await page.reload(); await ed.waitFor(); await wait(600);
check(9, "Malformed storage -> safe fallback", (await h1()) === "Literature Review" && (await side.getByText("Machine Learning Research").count()) === 1, await h1());
check(9, "Corrupt blob backed up", (await page.evaluate(() => localStorage.getItem("scholara:v1:corrupt"))) === "{not json");
await page.evaluate(() => localStorage.setItem("scholara:v1", JSON.stringify({version:1,projects:[{id:"x",name:"Bad",documents:[{id:1}]}],sources:[]}))); await wait(200); await page.reload(); await page.waitForSelector("aside"); await wait(600);
// A project whose only document is malformed is kept (now empty); the unreadable original is backed up.
check(9, "Invalid doc dropped, project kept empty, original backed up", (await side.getByText("Bad", { exact: true }).count()) === 1 && (await side.getByText("Machine Learning Research").count()) === 0 && (await page.evaluate(() => localStorage.getItem("scholara:v1:corrupt"))).includes('"id":1'));
await page.evaluate(() => localStorage.setItem("scholara:v1", JSON.stringify({version:1,projects:[{id:"x"}],sources:[]}))); await wait(200); await page.reload(); await page.waitForSelector("aside"); await wait(600);
check(9, "No valid projects -> seed fallback", (await side.getByText("Machine Learning Research").count()) === 1);

console.log("\nConsole errors/warnings (expected: 2 intentional corrupt-data warnings):", errors.length ? "\n" + [...new Set(errors)].join("\n") : "none");
console.log(`\n${results.filter((r) => r.ok).length}/${results.length} checks passed`);
await browser.close();
