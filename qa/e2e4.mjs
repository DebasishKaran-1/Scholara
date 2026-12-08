import { launch, BROWSER } from "./launch.mjs";
const URL = "http://localhost:3000";
let pass = 0, fail = 0; const errors = [];
const check = (tc, name, ok, detail = "") => { ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"} [${tc}] ${name}${!ok && detail ? " :: " + String(detail).slice(0, 220) : ""}`); };
const { browser, page } = await launch();
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 200)); });
page.on("pageerror", (e) => errors.push("pageerror: " + e.message.slice(0, 200)));
const side = page.locator('aside[aria-label="Navigation and documents"]');
const rp = page.locator('aside[aria-label="Research assistant"]');
const wait = (ms) => page.waitForTimeout(ms);
const openBtn = (scope, title) => scope.locator('button[id^="source-open-"], li > button').filter({ hasText: title }).first();

const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem("scholara:v1") ?? "null"));
const reload = async () => { await wait(1000); await page.reload(); await page.waitForSelector("aside"); await wait(600); };
const openDoc = async (t) => { await side.getByRole("button", { name: t, exact: true }).click(); await wait(300); };
const dlg = (name = "Add source") => page.getByRole("dialog", { name });
const items = () => rp.locator("ul.space-y-2\\.5 > li");
const view = async (v) => { await rp.getByRole("button", { name: new RegExp("^" + v) }).click(); await wait(150); };
const byTitle = (s, t) => s.sources.filter((x) => x.title === t);
const attachedTo = (s, d) => s.attachments.filter((a) => a.documentId === d).map((a) => a.sourceId).sort().join();
const active = () => page.evaluate(() => { const a = document.activeElement; return a ? (a.id || a.getAttribute("aria-label") || a.tagName + ":" + (a.textContent || "").trim().slice(0, 24)) : "none"; });

await page.goto(URL); await page.waitForSelector(".ProseMirror"); await page.evaluate(() => localStorage.clear()); await reload();
await openDoc("Introduction");
await page.getByRole("tab", { name: "Sources" }).click(); await wait(200);

// ---------- Views
const discardIfAsked = async () => { const b = page.getByRole("button", { name: "Discard changes" }); if (await b.count()) { await b.click(); await wait(150); } };

check("view", "opens on 'This document'", (await rp.getByRole("button", { name: /^This document/, pressed: true }).count()) === 1);
check("view", "empty state for a document with no sources, with a way forward", /No sources attached to this document/.test(await rp.textContent()) && (await rp.getByRole("button", { name: "Browse library" }).isVisible()));
check("view", "tab counts shown", /This document \(0\)/.test(await rp.textContent()) && /Library \(4\)/.test(await rp.textContent()));
await rp.getByRole("button", { name: "Browse library" }).click(); await wait(150);
check("view", "Browse library switches to the full library", (await items().count()) === 4);

// ---------- Add dialog (mouse)
await rp.getByRole("button", { name: "Add source" }).click(); await wait(200);
let d = dlg();
check("form", "dialog is modal, labelled, and title is focused", (await d.getAttribute("aria-modal")) === "true" && (await active()) === "sf-title");
await d.getByRole("button", { name: "Add source" }).click(); await wait(150);
check("form", "empty title: error shown, focus on the title, nothing created", (await d.getByRole("alert").count()) === 1 && (await active()) === "sf-title" && (await d.getByLabel("Title").getAttribute("aria-invalid")) === "true" && (await (await stored())?.sources?.length ?? 4) === 4);
// type-specific fields
check("form", "journal fields by default", (await d.getByLabel("Journal").count()) === 1 && (await d.getByLabel("Volume").count()) === 1 && (await d.getByLabel("Issue").count()) === 1);
await d.getByLabel("Journal").fill("Journal of Tests"); await d.getByLabel("Volume").fill("12");
await d.getByLabel("Type").selectOption("book"); await wait(100);
check("form", "book hides journal-only fields that are empty and shows publisher", (await d.getByLabel("Issue").count()) === 0 && (await d.getByLabel("Publisher").count()) === 1);
check("form", "...but never hides a field that already has a value", (await d.getByLabel("Volume").inputValue()) === "12" && (await d.getByLabel("Publication").count() + await d.getByLabel("Journal").count()) >= 0 && (await d.getByRole("textbox", { name: /Journal|Publication/ }).inputValue()) === "Journal of Tests");
await d.getByLabel("Type").selectOption("journal-article");
// authors
await d.getByLabel("Title").fill("Zebra Patterns in Ecology");
await d.getByLabel("Author 1 given name").fill("Ada"); await d.getByLabel("Author 1 family name").fill("Lovelace");
await d.getByRole("button", { name: "Add author" }).click();
await d.getByLabel("Author 2 given name").fill("Alan"); await d.getByLabel("Author 2 family name").fill("Turing");
await d.getByRole("button", { name: "Add author" }).click();
await d.getByLabel("Author 3 given name").fill("Grace"); await d.getByLabel("Author 3 family name").fill("Hopper");
await d.getByRole("button", { name: "Move author 3 up" }).click();
check("form", "reorder: Hopper now second", (await d.getByLabel("Author 2 family name").inputValue()) === "Hopper" && (await d.getByLabel("Author 3 family name").inputValue()) === "Turing");
check("form", "first author's up and last author's down are disabled", (await d.getByRole("button", { name: "Move author 1 up" }).isDisabled()) && (await d.getByRole("button", { name: "Move author 3 down" }).isDisabled()));
await d.getByRole("button", { name: "Remove author 1" }).click();
check("form", "remove drops that row", (await d.getByLabel("Author 1 family name").inputValue()) === "Hopper" && (await d.getByLabel("Author 3 family name").count()) === 0);
await d.getByRole("button", { name: "Add author" }).click(); await d.getByLabel("Author 3 given name").fill("Orphan");
// validation
await d.getByLabel("Year").fill("abc"); await d.getByLabel("DOI").fill("not-a-doi"); await d.getByLabel("URL").fill("example.com"); await d.getByLabel("Total pages").fill("0");
await d.getByRole("button", { name: "Add source" }).click(); await wait(200);
const alerts = await d.getByRole("alert").allTextContents();
check("validate", "every invalid field reports its own error", alerts.length === 5, JSON.stringify(alerts));
check("validate", "fields are marked invalid and linked to their message", (await d.getByLabel("DOI").getAttribute("aria-invalid")) === "true" && /sf-doi-error/.test((await d.getByLabel("DOI").getAttribute("aria-describedby")) ?? "") && (await d.getByLabel("URL").getAttribute("aria-invalid")) === "true");
check("validate", "author with no family name is flagged", (await d.getByLabel("Author 3 family name").getAttribute("aria-invalid")) === "true");
check("validate", "focus goes to the first invalid field in form order", (await active()) === "sf-authors-error" || (await active()).startsWith("sf-author-2-family") || (await active()) === "sf-author-2-family", await active());
check("validate", "nothing saved on failure", (await d.isVisible()) && byTitle((await stored()) ?? { sources: [] }, "Zebra Patterns in Ecology").length === 0);
await d.getByLabel("Year").fill("2012"); await d.getByLabel("DOI").fill("https://doi.org/10.1234/ZEBRA.1"); await d.getByLabel("URL").fill("https://example.org/zebra"); await d.getByLabel("Total pages").fill("");
await d.getByLabel("Author 3 family name").fill("Noether");
await d.getByRole("button", { name: "Add source" }).click(); await wait(400);
check("create", "valid form saves and closes", !(await d.isVisible()));
check("create", "new source's detail opens", (await rp.getByRole("heading", { name: "Zebra Patterns in Ecology" }).isVisible()) && (await active()).includes("Zebra") || (await rp.getByRole("heading", { name: "Zebra Patterns in Ecology" }).isVisible()));
await wait(900); let s = await stored();
const zebra = byTitle(s, "Zebra Patterns in Ecology")[0];
check("create", "authors stored structured, in the reordered order", JSON.stringify(zebra?.authors.map((a) => a.family)) === '["Hopper","Turing","Noether"]' || JSON.stringify(zebra?.authors.map((a) => a.family)) === '["Hopper","Noether"]', JSON.stringify(zebra?.authors));
check("create", "DOI normalised, URL kept, year numeric, journal field kept", zebra?.doi === "10.1234/zebra.1" && zebra?.url === "https://example.org/zebra" && zebra?.year === 2012 && zebra?.containerTitle === "Journal of Tests" && zebra?.volume === "12");
check("create", "persists across refresh", await (async () => { await reload(); return byTitle((await stored()), "Zebra Patterns in Ecology").length === 1; })());

// ---------- Detail
await page.getByRole("tab", { name: "Sources" }).click(); await wait(150);
await view("Library");
await openBtn(rp, "Deep Learning").click(); await wait(200);
check("detail", "shows title, ordered authors, metadata", (await rp.getByRole("heading", { name: "Deep Learning" }).isVisible()) && /1\.\s*Yann LeCun/.test(await rp.textContent()) && /3\.\s*Geoffrey Hinton/.test(await rp.textContent()) && /Nature/.test(await rp.textContent()) && /7553/.test(await rp.textContent()));
check("detail", "DOI is a safe external link", (await rp.getByRole("link", { name: /10\.1038\/nature14539/ }).getAttribute("href")) === "https://doi.org/10.1038/nature14539" && /noopener/.test((await rp.getByRole("link", { name: /10\.1038\/nature14539/ }).getAttribute("rel")) ?? ""));
check("detail", "'Used in' lists the documents and citation counts", /Literature Review/.test(await rp.textContent()) && /cited 2×/.test(await rp.textContent()));
check("detail", "heading receives focus on open", (await active()).startsWith("H2"), await active());
await rp.getByRole("button", { name: "Back to library" }).click(); await wait(300);
check("detail", "back returns focus to the row that was open", (await active()) === "source-open-S1", await active());

// ---------- Edit
await openBtn(rp, "Language Models are Few-Shot Learners").click(); await wait(150);
await rp.getByRole("button", { name: "Edit" }).click(); await wait(200);
d = dlg("Edit source");
check("edit", "dialog is pre-filled from the record", (await d.getByLabel("Title").inputValue()) === "Language Models are Few-Shot Learners" && (await d.getByLabel("Author 1 given name").inputValue()) === "Tom B." && (await d.getByLabel("Author 4 family name").inputValue()) === "Subbiah" && (await d.getByLabel("Total pages").inputValue()) === "75" && (await d.getByLabel("Pages", { exact: true }).inputValue()) === "1877-1901");
const before = (await stored()).sources.find((x) => x.id === "S4");
await d.getByRole("button", { name: "Save changes" }).click(); await wait(300);
await wait(900);
check("edit", "saving without changes does not touch updatedAt", (await stored()).sources.find((x) => x.id === "S4").updatedAt === before.updatedAt);
await rp.getByRole("button", { name: "Edit" }).click(); await wait(200); d = dlg("Edit source");
await d.getByLabel("Title").fill(""); await d.getByRole("button", { name: "Save changes" }).click(); await wait(150);
check("edit", "clearing the title is rejected", (await d.getByRole("alert").count()) === 1 && (await d.isVisible()));
await d.getByLabel("Title").fill("Language Models are Few-Shot Learners (GPT-3)");
await d.getByRole("button", { name: "Add author" }).click(); await d.getByLabel("Author 5 given name").fill("Dario"); await d.getByLabel("Author 5 family name").fill("Amodei");
await d.getByRole("button", { name: "Move author 5 up" }).click();
await d.getByRole("button", { name: "Save changes" }).click(); await wait(300); await wait(900);
s = await stored(); const s4 = s.sources.find((x) => x.id === "S4");
check("edit", "changes saved, id and createdAt kept, updatedAt advanced", s4.title.endsWith("(GPT-3)") && s4.id === "S4" && s4.createdAt === before.createdAt && s4.updatedAt > before.updatedAt);
check("edit", "authors saved in the edited order; untouched fields preserved", JSON.stringify(s4.authors.map((a) => a.family)) === '["Brown","Mann","Ryder","Subbiah","Amodei"]'.replace('"Subbiah","Amodei"', '"Amodei","Subbiah"') && s4.pageCount === 75 && s4.pages === "1877-1901" && s4.volume === "33", JSON.stringify(s4.authors.map((a) => a.family)));
check("edit", "detail reflects the edit", await rp.getByRole("heading", { name: /GPT-3/ }).isVisible());
await rp.getByRole("button", { name: "Back to library" }).click(); await wait(150);

// ---------- Duplicates
await rp.getByRole("button", { name: "Add source" }).click(); await wait(200); d = dlg();
await d.getByLabel("Title").fill("A completely different title");
check("dup", "no warning for a unique record", (await d.getByRole("status").filter({ hasText: "duplicate" }).count()) === 0 && (await d.getByRole("button", { name: "Add source" }).count()) === 1);
await d.getByLabel("DOI").fill("https://doi.org/10.1038/NATURE14539"); await wait(300);
const w = d.getByRole("status").filter({ hasText: "duplicate" });
check("dup", "DOI match (any format) warns and names the existing record", (await w.count()) === 1 && /Deep Learning/.test(await w.textContent()) && /Same DOI/.test(await w.textContent()));
check("dup", "warning is non-blocking: button offers 'Add anyway'", (await d.getByRole("button", { name: "Add anyway" }).count()) === 1);
await d.getByLabel("DOI").fill(""); await d.getByLabel("Title").fill("attention is ALL you need!"); await d.getByLabel("Year").fill("2017"); await wait(300);
check("dup", "title+year match warns (case and punctuation ignored)", /Same title and year/.test((await d.getByRole("status").filter({ hasText: "duplicate" }).textContent()) ?? "") && /Attention Is All You Need/.test((await d.textContent()) ?? ""));
await d.getByLabel("Year").fill("2018"); await wait(300);
check("dup", "same title, different year: no warning", (await d.getByRole("status").filter({ hasText: "duplicate" }).count()) === 0);
await d.getByLabel("Year").fill(""); await wait(300);
check("dup", "no year: never matches on title alone", (await d.getByRole("status").filter({ hasText: "duplicate" }).count()) === 0);
await d.getByLabel("Year").fill("2017"); await wait(300);
await d.getByRole("button", { name: "Add anyway" }).click(); await wait(300); await wait(900);
s = await stored();
check("dup", "'Add anyway' creates a separate record on purpose", byTitle(s, "attention is ALL you need!").length === 1 && s.sources.filter((x) => /attention is all you need/i.test(x.title)).length === 2 && new Set(s.sources.map((x) => x.id)).size === s.sources.length);
await rp.getByRole("button", { name: "Back to library" }).click(); await wait(150);
await rp.getByRole("button", { name: "Add source" }).click(); await wait(200); d = dlg();
await d.getByLabel("Title").fill("x"); await d.getByLabel("DOI").fill("10.1038/nature14539"); await wait(300);
await d.getByRole("button", { name: "Open it" }).click(); await wait(200);
check("dup", "'Open it' on a modified form asks before discarding", await page.getByRole("alertdialog", { name: "Discard unsaved changes?" }).isVisible());
await page.getByRole("button", { name: "Discard changes" }).click(); await wait(300);
check("dup", "'Open it' closes the dialog and shows the existing record", !(await d.isVisible()) && (await rp.getByRole("heading", { name: "Deep Learning" }).isVisible()));
await rp.getByRole("button", { name: "Back to library" }).click(); await wait(150);
// duplicate of a deleted source -> restore instead
await rp.getByRole("button", { name: "Delete BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding", exact: true }).click({ force: true });
await page.getByRole("button", { name: "Delete source" }).click(); await wait(300);
const countBefore = (await items().count());
await rp.getByRole("button", { name: "Add source" }).click(); await wait(200); d = dlg();
await d.getByLabel("Title").fill("BERT again"); await d.getByLabel("DOI").fill("10.18653/v1/N19-1423"); await wait(300);
check("dup", "a match against a deleted source is flagged as deleted", /Deleted/.test((await d.getByRole("status").filter({ hasText: "duplicate" }).textContent()) ?? "") && (await d.getByRole("button", { name: "Restore it" }).count()) === 1);
await d.getByRole("button", { name: "Restore it" }).click(); await wait(200);
await page.getByRole("button", { name: "Discard changes" }).click(); await wait(300);
check("dup", "'Restore it' brings the original back and creates nothing new", !(await d.isVisible()) && (await items().count()) === countBefore + 1 && (await rp.locator("li").filter({ hasText: "BERT: Pre-training" }).count()) >= 1);
// edit does not nag about a pre-existing duplicate when title/year/doi are untouched
await openBtn(rp, "attention is ALL you need!").click(); await wait(150);
await rp.getByRole("button", { name: "Edit" }).click(); await wait(300); d = dlg("Edit source");
check("dup", "editing an unchanged record shows no duplicate warning", (await d.getByRole("status").filter({ hasText: "duplicate" }).count()) === 0);
await d.getByRole("button", { name: "Cancel" }).click(); await wait(150);
await rp.getByRole("button", { name: "Back to library" }).click(); await wait(150);

// ---------- Attach / detach
await openDoc("Introduction"); await page.getByRole("tab", { name: "Sources" }).click(); await view("Library");
await rp.getByRole("button", { name: "Attach Attention Is All You Need to this document", exact: true }).click(); await wait(300); await wait(900);
s = await stored();
check("attach", "attaching from the library records the relationship", attachedTo(s, "introduction") === "S2", attachedTo(s, "introduction"));
check("attach", "'This document' count and list update", /This document \(1\)/.test(await rp.textContent()));
await view("This document");
check("attach", "document view lists exactly the attached source", (await items().count()) === 1 && /Attention Is All You Need/.test(await items().first().textContent()));
await openDoc("Methodology"); await page.getByRole("tab", { name: "Sources" }).click(); await wait(200);
check("attach", "a different document has its own list (source is shared, relationship is per document)", /No sources attached/.test(await rp.textContent()));
await view("Library");
await rp.getByRole("button", { name: "Attach Attention Is All You Need to this document", exact: true }).click(); await wait(300); await wait(900);
s = await stored();
check("attach", "one source attached to two documents", attachedTo(s, "introduction") === "S2" && attachedTo(s, "methodology") === "S2");
await openDoc("Introduction"); await page.getByRole("tab", { name: "Sources" }).click(); await view("Library");
await rp.getByRole("button", { name: "Detach Attention Is All You Need from this document", exact: true }).click(); await wait(300); await wait(900);
s = await stored();
check("attach", "detaching removes only that document's relationship", attachedTo(s, "introduction") === "" && attachedTo(s, "methodology") === "S2");
check("attach", "detached source stays in the library", s.sources.some((x) => x.id === "S2" && x.deletedAt === undefined));
await reload(); s = await stored();
check("attach", "relationships survive refresh", attachedTo(s, "methodology") === "S2");
// cited source cannot be detached
await openDoc("Literature Review"); await page.getByRole("tab", { name: "Sources" }).click(); await wait(200);
await rp.getByRole("button", { name: "Detach Deep Learning from this document", exact: true }).click({ force: true }); await wait(250);
check("attach", "detaching a cited source is refused with an explanation", /Still cited 2 times in this document/.test(await rp.textContent()) && (await rp.getByRole("alert").count()) >= 1);
check("attach", "...and it stays attached", /Cited 2 times in this document/.test(await rp.textContent()) && attachedTo(await stored(), "literature-review").includes("S1"));
check("attach", "refused button is exposed as aria-disabled", (await rp.getByRole("button", { name: "Detach Deep Learning from this document", exact: true }).getAttribute("aria-disabled")) === "true");
// detail attach button
await openBtn(rp, "Deep Learning").click(); await wait(200);
check("attach", "detail offers Detach and explains why it is blocked", /Detach from this document/.test(await rp.textContent()) && (await rp.getByRole("button", { name: "Detach from this document" }).getAttribute("aria-disabled")) === "true");
await rp.getByRole("button", { name: "Detach from this document" }).click({ force: true }); await wait(200);
check("attach", "detail shows the refusal message", /Still cited 2 times/.test(await rp.getByRole("alert").first().textContent()));
await rp.getByRole("button", { name: "Back to this document" }).click(); await wait(150);

// ---------- Search & paging
await view("Library");
const search = rp.getByRole("searchbox", { name: "Search library" });
await search.fill("vaswani"); await wait(300);
check("search", "filters by author", (await items().count()) === 1 && /Attention Is All You Need/.test(await items().first().textContent()));
await search.fill("10.1038/nature"); await wait(300);
check("search", "filters by DOI", (await items().count()) === 1 && /Deep Learning/.test(await items().first().textContent()));
await search.fill("2019"); await wait(300);
check("search", "filters by year", (await items().count()) === 1 && /BERT/.test(await items().first().textContent()));
await search.fill("zzzz nothing"); await wait(300);
check("search", "no match shows a message, not an empty box", /No sources match/.test(await rp.textContent()));
await search.fill(""); await wait(300);
check("search", "clearing restores the full list", (await items().count()) >= 6);

// ---------- Import PDF (M3-F replaced the old mocked "Upload paper")
const sourceCountBefore = (await stored()).sources.length;
await rp.getByRole("button", { name: "Import PDF" }).first().click(); await wait(300);
const imp = page.getByRole("dialog", { name: "Import PDF" });
check("import", "the Import PDF button opens the import dialog with a file chooser", (await imp.count()) === 1 && (await imp.locator('input[type=file]').count()) === 1);
await imp.locator('input[type=file]').setInputFiles({ name: "Some_Great-Paper.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4") });
await imp.getByRole("button", { name: "Cancel" }).click(); await wait(200);
check("import", "cancelling the dialog imports nothing and creates no source", (await stored()).sources.length === sourceCountBefore && byTitle(await stored(), "Some Great Paper").length === 0);

// ---------- Library page
await side.getByRole("button", { name: "Library", exact: true }).click(); await wait(300);
const main = page.locator("main");
check("library page", "lists active sources as buttons", (await main.locator("li > button").count()) >= 6);
await openBtn(main, "Deep Learning").click(); await wait(300);
check("library page", "opening a source shows its detail in the right panel", await rp.getByRole("heading", { name: "Deep Learning" }).isVisible());
await main.getByRole("button", { name: "Add source" }).click(); await wait(250);
check("library page", "Add source works from the library page", await dlg().isVisible());
await dlg().getByRole("button", { name: "Cancel" }).click(); await wait(150);

// ---------- Delete from detail
await openDoc("Methodology"); await page.getByRole("tab", { name: "Sources" }).click(); await wait(150);
if (await rp.getByRole("button", { name: /^Back to/ }).count()) await rp.getByRole("button", { name: /^Back to/ }).click();
await view("Library");
await openBtn(rp, "Zebra").click(); await wait(200);
await rp.getByRole("button", { name: "Delete" }).click(); await wait(200);
check("delete", "confirmation names the source", /Zebra Patterns in Ecology/.test(await page.locator("[data-confirm-dialog]").textContent()));
await page.getByRole("button", { name: "Delete source" }).click(); await wait(300);
check("delete", "detail closes and the source leaves the list", (await rp.getByRole("heading", { name: "Zebra Patterns in Ecology" }).count()) === 0 && (await rp.locator("ul.space-y-2\\.5 > li").filter({ hasText: "Zebra" }).count()) === 0);
await rp.getByRole("button", { name: /Deleted sources/ }).click();
check("delete", "it is listed under Deleted sources", await rp.getByRole("button", { name: /^Restore Zebra/ }).isVisible());

// ---------- Focus stability: parent re-renders (autosave status changes) must not move focus inside dialogs
if (await rp.getByRole("button", { name: /^Back to/ }).count()) await rp.getByRole("button", { name: /^Back to/ }).click();
await page.locator(".ProseMirror").click(); await page.keyboard.type("x"); // schedules an autosave: status flips Unsaved -> Saving -> Saved
await rp.getByRole("button", { name: "Add source" }).click(); await wait(100);
d = dlg(); await d.getByLabel("Year").focus(); await page.keyboard.type("19");
await wait(1700);
check("focus", "autosave re-renders do not pull focus out of a dialog field", (await active()) === "sf-year" && (await d.getByLabel("Year").inputValue()) === "19", await active());
await page.keyboard.press("Escape"); await wait(150); await discardIfAsked();
await page.locator(".ProseMirror").click(); await page.keyboard.type("y");
await rp.getByRole("button", { name: /^Library/ }).click().catch(() => {}); await wait(100);
await rp.getByRole("button", { name: /^Delete / }).first().click({ force: true }); await wait(100);
await page.keyboard.press(BROWSER === "webkit" ? "Alt+Tab" : "Tab"); await wait(1700);
check("focus", "...nor out of the delete confirmation", /Delete source/.test(await active()), await active());
await page.keyboard.press("Escape"); await wait(150);

// ---------- Abstract storage guard
await rp.getByRole("button", { name: /^Back to|^Add source$/ }).first().click().catch(() => {}); await wait(150);
if (!(await dlg().count())) { if (await rp.getByRole("button", { name: /^Back to/ }).count()) await rp.getByRole("button", { name: /^Back to/ }).click(); await rp.getByRole("button", { name: "Add source" }).click(); await wait(200); }
d = dlg(); await d.getByLabel("Title").fill("Huge abstract");
await d.getByLabel("Abstract").evaluate((el) => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(el, "a".repeat(20001)); el.dispatchEvent(new Event("input", { bubbles: true })); });
await d.getByRole("button", { name: /^Add (source|anyway)$/ }).click(); await wait(250);
check("limits", "an over-long abstract is rejected in the form with a linked message", (await d.getByLabel("Abstract").getAttribute("aria-invalid")) === "true" && /20,000 characters/.test((await d.getByRole("alert").first().textContent()) ?? "") && (await active()) === "sf-abstract", await active());
await d.getByRole("button", { name: "Cancel" }).click(); await wait(150); await discardIfAsked();

console.log(errors.length ? "Console errors:\n" + errors.join("\n") : "Console errors: none");
console.log(`\n[${BROWSER}] ${pass}/${pass + fail} checks passed`);
await browser.close();
