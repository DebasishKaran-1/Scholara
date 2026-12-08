import { launch, BROWSER } from "./launch.mjs";
const URL = "http://localhost:3000";
let pass = 0, fail = 0; const errors = [];
const check = (tc, name, ok, detail = "") => { ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"} [${tc}] ${name}${!ok && detail ? " :: " + detail : ""}`); };
const { browser, ctx, page } = await launch();
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 200)); });
page.on("pageerror", (e) => errors.push("pageerror: " + e.message.slice(0, 200)));
const side = page.locator('aside[aria-label="Navigation and documents"]');
const ed = page.locator(".ProseMirror");
const wait = (ms) => page.waitForTimeout(ms);
let scope = null;
const doc = (t) => (scope ? side.locator("div.mb-1\\.5").filter({ has: page.getByRole("button", { name: scope, exact: true }) }) : side).getByRole("button", { name: t, exact: true });
const project = (name) => side.locator("div.mb-1\\.5").filter({ has: page.getByRole("button", { name, exact: true }) });
const titles = async (name) => (await project(name).locator("ul > li span.truncate").allTextContents()).map((t) => t.trim());
const header = async () => (await page.locator('header [aria-current="page"]').textContent())?.trim();
const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem("scholara:v1") ?? "null"));
const reload = async () => { await wait(1000); await page.reload(); await page.waitForSelector("aside"); await wait(600); };
const ML = "Machine Learning Research";
const create = async (proj, title) => { await project(proj).getByRole("button", { name: "New Document", exact: true }).click(); const inp = side.getByLabel("Document title"); await inp.waitFor(); if (title) await inp.fill(title); await page.keyboard.press("Enter"); await wait(300); };
const menuFor = async (t, item) => { await doc(t).click({ button: "right" }); await page.getByRole("menuitem", { name: item }).click(); await wait(150); };

await page.goto(URL); await page.waitForSelector(".ProseMirror"); await page.evaluate(() => localStorage.clear()); await reload();

// ---- Create
const base = await titles(ML);
check("create", "'+ New Document' visible in project", await project(ML).getByRole("button", { name: "New Document", exact: true }).isVisible());
await create(ML, "Related Work");
check("create", "appears at end of correct project", JSON.stringify(await titles(ML)) === JSON.stringify([...base, "Related Work"]), JSON.stringify(await titles(ML)));
check("create", "opens & highlights new doc", (await doc("Related Work").getAttribute("aria-current")) === "true" && (await header()) === "Related Work");
check("create", "is blank", (await ed.textContent()).trim() === "" && (await ed.locator("h1").count()) === 0);
await page.keyboard.type("AAA content");
check("create", "immediately editable (focused, no click)", (await ed.textContent()).includes("AAA content"));
// empty title -> default; numbering
await create(ML, "");
await create(ML, "   ");
const t = await titles(ML);
check("create", "empty/blank title -> default, numbered", t.includes("Untitled document") && t.includes("Untitled document 2"), JSON.stringify(t));
// escape cancels
await project(ML).getByRole("button", { name: "New Document", exact: true }).click(); await side.getByLabel("Document title").fill("Ghost"); await page.keyboard.press("Escape"); await wait(200);
check("create", "Escape cancels creation", !(await titles(ML)).includes("Ghost") && (await side.getByLabel("Document title").count()) === 0);
// other project
await side.getByRole("button", { name: "New Project" }).click(); await wait(300);
const P2 = "Untitled Project 2";
const p1Before = await titles(ML);
await create(P2, "Notes");
check("create", "doc in different project", JSON.stringify(await titles(P2)) === JSON.stringify(["Untitled document", "Notes"]), JSON.stringify(await titles(P2)));
check("create", "first project's tree untouched", JSON.stringify(await titles(ML)) === JSON.stringify(p1Before));
await page.keyboard.type("BBB notes");

// ---- Independence
await doc("Related Work").click(); await wait(300);
check("indep", "Related Work has AAA only", (await ed.textContent()).includes("AAA content") && !(await ed.textContent()).includes("BBB"));
await doc("Notes").click(); await wait(300);
check("indep", "Notes has BBB only", (await ed.textContent()).includes("BBB notes") && !(await ed.textContent()).includes("AAA"));
await doc("Literature Review").click(); await wait(300);
check("indep", "seeded doc intact", (await ed.locator("[data-citation]").count()) >= 5);

// ---- Rename
const countBefore = (await titles(ML)).length;
await doc("Related Work").click(); await wait(200);
await menuFor("Related Work", "Rename");
const rin = side.getByLabel("Document title");
check("rename", "context menu opens inline editor prefilled", (await rin.inputValue()) === "Related Work");
await rin.fill("Prior Work"); await page.keyboard.press("Enter"); await wait(300);
const t2 = await titles(ML);
check("rename", "sidebar updated, same count, no duplicate", t2.includes("Prior Work") && !t2.includes("Related Work") && t2.length === countBefore, JSON.stringify(t2));
check("rename", "header updated (active doc)", (await header()) === "Prior Work");
check("rename", "content preserved", (await ed.textContent()).includes("AAA content"));
check("rename", "still active", (await doc("Prior Work").getAttribute("aria-current")) === "true");
await doc("Prior Work").dblclick(); await side.getByLabel("Document title").fill("Background"); await page.keyboard.press("Enter"); await wait(250);
check("rename", "double-click rename", (await titles(ML)).includes("Background"));
await doc("Background").focus(); await page.keyboard.press("F2"); await side.getByLabel("Document title").fill("Context"); await page.keyboard.press("Enter"); await wait(250);
check("rename", "F2 rename", (await titles(ML)).includes("Context"));
await menuFor("Context", "Rename"); await side.getByLabel("Document title").fill("   "); await page.keyboard.press("Enter"); await wait(250);
check("rename", "empty rename keeps old title", (await titles(ML)).includes("Context"));
await menuFor("Context", "Rename"); await side.getByLabel("Document title").fill("Nope"); await page.keyboard.press("Escape"); await wait(250);
check("rename", "Escape cancels rename", (await titles(ML)).includes("Context") && !(await titles(ML)).includes("Nope"));
// the ⋯ button path + Escape closes menu
await side.getByRole("button", { name: "Actions for Context" }).click({ force: true });
check("menu", "⋯ button opens menu", (await page.getByRole("menu").count()) === 1);
await page.keyboard.press("Escape"); await wait(100);
check("menu", "Escape closes menu", (await page.getByRole("menu").count()) === 0);
await doc("Context").click({ button: "right" }); await page.mouse.click(900, 500); await wait(100);
check("menu", "outside click closes menu", (await page.getByRole("menu").count()) === 0);

// ---- Persistence after create + rename
await reload();
const t3 = await titles(ML);
check("persist", "created+renamed docs survive refresh", t3.includes("Context") && t3.includes("Untitled document 2"), JSON.stringify(t3));
await doc("Context").click(); await wait(250);
check("persist", "renamed doc content survives", (await ed.textContent()).includes("AAA content"));
check("persist", "second project & its docs survive", JSON.stringify(await titles(P2)) === JSON.stringify(["Untitled document", "Notes"]));
await doc("Notes").click(); await wait(250);
check("persist", "other project's doc content survives", (await ed.textContent()).includes("BBB notes"));

// ---- Delete
scope = ML;
const dlg = page.getByRole("alertdialog");
await menuFor("Untitled document 2", "Delete");
check("delete", "confirmation dialog appears", (await dlg.count()) === 1 && /Untitled document 2/.test(await dlg.textContent()));
check("delete", "focus starts on Cancel", await page.evaluate(() => document.activeElement?.textContent === "Cancel"));
await page.keyboard.press("Escape"); await wait(150);
check("delete", "Escape cancels, doc remains", (await dlg.count()) === 0 && (await titles(ML)).includes("Untitled document 2"));
await menuFor("Untitled document 2", "Delete"); await dlg.getByRole("button", { name: "Cancel" }).click(); await wait(150);
check("delete", "Cancel keeps doc", (await titles(ML)).includes("Untitled document 2"));
// delete a non-active doc: active stays
const activeBefore = await header();
await menuFor("Untitled document 2", "Delete"); await dlg.getByRole("button", { name: "Delete document" }).click(); await wait(300);
check("delete", "removes only that doc", !(await titles(ML)).includes("Untitled document 2") && (await project(ML).count()) === 1 && (await titles(ML)).includes("Context"));
check("delete", "non-active deletion keeps active doc", (await header()) === activeBefore, `${await header()} vs ${activeBefore}`);
// delete active doc -> neighbour opens
await doc("Introduction").click(); await wait(200);
const order = await titles(ML);
const idx = order.indexOf("Introduction");
await menuFor("Introduction", "Delete"); await dlg.getByRole("button", { name: "Delete document" }).click(); await wait(400);
check("delete", "active deleted -> next sibling opens", (await header()) === order[idx + 1] && (await doc(order[idx + 1]).getAttribute("aria-current")) === "true", await header());
check("delete", "editor shows neighbour's content, not the deleted doc's", !(await ed.textContent()).includes("Introduce the research problem"));
check("delete", "project not deleted, other docs intact", (await side.getByRole("button", { name: ML, exact: true }).count()) === 1 && (await titles(ML)).length === order.length - 1);
// delete last doc in list -> previous opens
const cur = await titles(ML); const last = cur[cur.length - 1];
await wait(1000); const snap = await stored(); const lastId = snap.projects.find((p) => p.name === ML).documents.find((d) => d.title === last)?.id;
check("delete", "(precondition) found id of doc to delete", !!lastId);
await doc(last).click(); await wait(200);
await menuFor(last, "Delete"); await dlg.getByRole("button", { name: "Delete document" }).click(); await wait(400);
check("delete", "deleting last doc opens previous", (await header()) === cur[cur.length - 2], await header());
// typing after deletion goes to the new active doc only
await ed.click(); await page.keyboard.type("ZZZ"); await wait(200);
await wait(1200);
check("delete", "deleted doc id never reappears in storage after later edits", !JSON.stringify(await stored()).includes(lastId));

// ---- Refresh after delete
await reload();
const t4 = await titles(ML);
check("persist", "deletions survive refresh", !t4.includes("Introduction") && !t4.includes("Untitled document 2") && !t4.includes(last), JSON.stringify(t4));
check("persist", "active doc restored after delete+refresh", (await header()) === cur[cur.length - 2], await header());

// ---- Storage integrity
const st = await stored();
const allDocs = st.projects.flatMap((p) => p.documents);
check("storage", "version 5", st.version === 5);
check("storage", "all doc ids unique (and distinct from project ids)", new Set([...allDocs.map((d) => d.id), ...st.projects.map((p) => p.id)]).size === allDocs.length + st.projects.length);
check("storage", "every doc.projectId equals owning project", st.projects.every((p) => p.documents.every((d) => d.projectId === p.id)));
check("storage", "all docs have createdAt <= updatedAt", allDocs.every((d) => typeof d.createdAt === "number" && d.updatedAt >= d.createdAt));
const ctxDoc = allDocs.find((d) => d.title === "Context");
check("storage", "edited doc has later updatedAt than createdAt", ctxDoc.updatedAt > ctxDoc.createdAt);
check("storage", "deleted docs absent from storage", !allDocs.some((d) => d.title === "Introduction"));

// ---- Zero-document project
scope = P2;
scope = ML; await doc(cur[cur.length - 2]).click().catch(() => {}); scope = P2;
for (const title of await titles(P2)) { await menuFor(title, "Delete"); await dlg.getByRole("button", { name: "Delete document" }).click(); await wait(300); }
check("empty", "project with zero docs stays in sidebar", (await side.getByRole("button", { name: P2, exact: true }).count()) === 1 && (await titles(P2)).length === 0);
check("empty", "tree says 'No documents yet'", (await project(P2).getByText("No documents yet").count()) === 1);
await side.getByRole("button", { name: P2, exact: true }).click(); await wait(200); // opens the empty project (also collapses it)
check("empty", "main area shows empty state w/ action", (await page.getByRole("heading", { name: new RegExp("No documents in " + P2) }).count()) === 1);
check("empty", "no toolbar/editor in empty state", (await ed.count()) === 0 || !(await ed.isVisible()));
await side.getByRole("button", { name: P2, exact: true }).click(); await wait(100);
await reload();
check("empty", "zero-doc project & empty state survive refresh", (await titles(P2)).length === 0 && (await page.getByRole("heading", { name: new RegExp("No documents in " + P2) }).count()) === 1);
await page.getByRole("button", { name: "New Document", exact: true }).last().click(); // empty-state button
await side.getByLabel("Document title").fill("Fresh"); await page.keyboard.press("Enter"); await wait(400);
check("empty", "can create a doc from empty state", (await titles(P2)).includes("Fresh") && (await header()) === "Fresh");
await page.keyboard.type("hello fresh"); check("empty", "new doc editable", (await ed.textContent()).includes("hello fresh"));
check("empty", "other project untouched by zero-doc flow", (await titles(ML)).length === t4.length);

// ---- Migration & corrupt data (v1 blob)
scope = null;
await wait(1000);
await page.evaluate(() => localStorage.setItem("scholara:v1", JSON.stringify({
  version: 1, savedAt: 1700000000000, activeDocId: "a2",
  projects: [{ id: "pA", name: "Legacy", documents: [{ id: "a1", title: "One", content: "<p>one body</p>" }, { id: "a2", title: "Two", content: "<p>two body</p>" }] },
             { id: "pB", name: "Other", documents: [{ id: "a1", title: "Dup id", content: "<p>dup</p>" }, { id: "b2", title: "B2", content: "<p>b2 body</p>" }] }],
  sources: [] })));
await page.reload(); await page.waitForSelector("aside"); await wait(600);
check("migrate", "v1 data loads", (await titles("Legacy")).join() === "One,Two" && (await header()) === "Two" && (await ed.textContent()).includes("two body"));
check("migrate", "duplicate doc id dropped, other docs kept", (await titles("Other")).join() === "B2", (await titles("Other")).join());
await ed.click(); await page.keyboard.type(" edited"); await wait(1200);
const mig = await stored();
check("migrate", "re-saved as v5 with projectId + timestamps", mig.version === 5 && mig.projects.every((p) => p.documents.every((d) => d.projectId === p.id && d.createdAt === 1700000000000 && d.updatedAt >= d.createdAt)));
check("migrate", "edited content saved, sibling untouched", mig.projects[0].documents[1].content.includes("two body edited") && mig.projects[0].documents[0].content === "<p>one body</p>");

console.log("\nConsole errors:", errors.length ? "\n" + [...new Set(errors)].join("\n") : "none");
console.log(`\n${pass}/${pass + fail} checks passed`);
await browser.close();
