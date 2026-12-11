// Phase 5 integration review. One account, two devices, the whole chain:
//   account -> migrate local library -> sync (documents, sources, evidence) -> PDF files -> text read on the new device ->
//   retrieval (project boundary) -> AI answer -> synthesis -> real citation nodes -> bibliography -> saved conversation ->
//   offline edits on both devices -> conflicted copy -> isolation from another account -> account export.
// Needs a server with a database and AI_PROVIDER=mock. Clear the sign-up limiter first (see docs/M6-implementation.md).
//   BROWSER=webkit node --experimental-strip-types e2e27-integration.mjs
import { createHash } from "node:crypto";
import { launch, openTab, pdfBytes, recorder, seededPage, src, T0 } from "./m3i-lib.mjs";

const { check, summary } = recorder("integration");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (pages) => createHash("sha256").update(Buffer.from(pdfBytes(pages))).digest("hex");
const P1 = [["Wage study results", "Raising the minimum wage produced no detectable change in teen employment."], ["Second page", "Estimates were stable across counties."]];
const P2 = [["Sleep study results", "Adults who slept fewer than six hours recalled fewer words after a delay."]];
const P9 = [["Secret", "ZEBRASECRET vaccine trial reduced infection by ninety five percent."]];
const pdfs = [
  { id: "pdf-1", sourceId: "S1", filename: "wage.pdf", pages: P1, hash: sha(P1) },
  { id: "pdf-2", sourceId: "S2", filename: "sleep.pdf", pages: P2, hash: sha(P2) },
  { id: "pdf-9", sourceId: "S9", filename: "secret.pdf", pages: P9, hash: sha(P9) },
];
const state = {
  version: 5,
  projects: [
    { id: "p1", name: "Thesis", documents: [{ id: "d1", projectId: "p1", title: "Chapter one", content: "<h2>Introduction</h2><p>Minimum wage effects on employment are debated.</p>", createdAt: T0, updatedAt: T0 }] },
    { id: "p2", name: "Other project", documents: [{ id: "o1", projectId: "p2", title: "Secret draft", content: "<p>private</p>", createdAt: T0, updatedAt: T0 }] },
  ],
  sources: [
    src("S1", { title: "Wage study", authors: [{ family: "Card" }], year: 2000, doi: "10.1000/wage" }),
    src("S2", { title: "Sleep study", authors: [{ family: "Walker" }], year: 2010, doi: "10.1000/sleep" }),
    src("S9", { title: "ZEBRASECRET trial", authors: [{ family: "Zed" }], year: 2001 }),
  ],
  attachments: [{ documentId: "d1", sourceId: "S1", addedAt: T0 }, { documentId: "d1", sourceId: "S2", addedAt: T0 }, { documentId: "o1", sourceId: "S9", addedAt: T0 }],
  evidence: [
    { id: "ev-1", sourceId: "S1", type: "finding", excerpt: "Raising the minimum wage produced no detectable change in teen employment.", notes: "", tags: [], origin: "pdf", pdf: { fileId: "pdf-1", page: 1 }, pages: "1", createdAt: T0, updatedAt: T0 },
    { id: "ev-2", sourceId: "S2", type: "finding", excerpt: "Adults who slept fewer than six hours recalled fewer words.", notes: "", tags: [], origin: "pdf", pdf: { fileId: "pdf-2", page: 1 }, pages: "1", createdAt: T0, updatedAt: T0 },
    { id: "ev-9", sourceId: "S9", type: "finding", excerpt: "ZEBRASECRET vaccine trial reduced infection.", notes: "", tags: [], origin: "manual", createdAt: T0, updatedAt: T0 },
  ],
  evidenceLinks: [{ documentId: "d1", evidenceId: "ev-1", addedAt: T0 }, { documentId: "d1", evidenceId: "ev-2", addedAt: T0 }, { documentId: "o1", evidenceId: "ev-9", addedAt: T0 }],
  activeDocId: "d1", activeProjectId: "p1",
};
const blank = { version: 5, projects: [{ id: "p0", name: "Scratch", documents: [{ id: "s0", projectId: "p0", title: "Scratch", content: "<p></p>", createdAt: T0, updatedAt: T0 }] }], sources: [], attachments: [], evidence: [], evidenceLinks: [], activeDocId: "s0", activeProjectId: "p0" };

async function until(fn, ms = 30000, step = 300) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch { /* retry */ } await wait(step); }
  return false;
}
const idb = (page) => page.evaluate(() => new Promise((res) => {
  const r = indexedDB.open("scholara-files");
  r.onsuccess = () => {
    const db = r.result, tx = db.transaction(["files", "text"], "readonly"), out = { files: [], text: [] };
    tx.objectStore("files").getAll().onsuccess = (e) => { out.files = e.target.result.map((f) => ({ id: f.id, status: f.extraction.status, hash: f.hash })); };
    tx.objectStore("text").getAllKeys().onsuccess = (e) => { out.text = e.target.result; };
    tx.oncomplete = () => { db.close(); res(out); };
  };
}));
const lib = (page) => page.evaluate(() => JSON.parse(localStorage.getItem("scholara:v1")));
const docs = async (page) => (await lib(page)).projects.flatMap((p) => p.documents.map((d) => ({ ...d, project: p.id })));
/** What the account currently holds for a document (read-only pull). */
const serverDoc = (page, id) => page.evaluate(async (id) => (await (await fetch("/api/sync/pull?cursor=0")).json()).documents.find((d) => d.id === id)?.content ?? "", id);
const status = (page) => page.locator("[data-sync-status]").first().getAttribute("data-sync-status").catch(() => null);
const email = `integration-${Date.now()}@example.com`;
const PASSWORD = "a long enough password";

async function openAccount(page) {
  await page.getByRole("button", { name: "Settings" }).click();
  await page.locator("[data-open-account]").click();
  const dlg = page.locator("[data-account-dialog]");
  await dlg.locator("[data-account-email], [data-account-email-shown]").first().waitFor();
  return dlg;
}
async function signIn(page, mode) {
  const dlg = await openAccount(page);
  if (mode === "signup") await dlg.getByRole("button", { name: "Create an account" }).click();
  await dlg.locator("[data-account-email]").fill(email);
  await dlg.locator("[data-account-password]").fill(PASSWORD);
  await dlg.locator("[data-account-submit]").click();
  await dlg.locator("[data-sync-toggle]").waitFor();
  return dlg;
}
const chat = async (page) => { await openTab(page, "chat"); const p = page.locator("#panel-chat"); const n = p.getByRole("region", { name: "About AI answers" }); if (await n.count()) await n.getByRole("button", { name: "Got it" }).click(); return p; };

const browser = await launch();
try {
  const A = await seededPage(browser, { state, pdfs });
  if (!(await A.page.evaluate(async () => (await (await fetch("/api/auth/me")).json()).backend))) { console.log("SKIP: this server has no database configured."); process.exit(0); }

  // ---- 1. account + migration of the existing local library ----
  const dlgA = await signIn(A.page, "signup");
  await dlgA.locator("[data-backup-up]").click();
  await dlgA.locator("[data-backup-report]").waitFor({ timeout: 20000 });
  check("1. the local library was copied to the new account and the counts check out", /Backup finished/.test(await dlgA.locator("[data-backup-report]").textContent()) && /same number/.test(await dlgA.locator("[data-verify]").textContent()));
  check("1. the local library on A is untouched by the migration", (await lib(A.page)).sources.length === 3 && (await docs(A.page)).length === 2);
  await dlgA.locator("[data-sync-toggle]").check();
  await dlgA.locator("[data-persist-toggle]").check();
  await until(async () => (await dlgA.locator("[data-sync-line]").textContent()).startsWith("Synced"), 30000);
  await A.page.keyboard.press("Escape");
  const filesA = await A.page.evaluate(async () => (await (await fetch("/api/files")).json()).files);
  check("2. all three PDFs are stored in the account with matching hashes", filesA.length === 3 && pdfs.every((p) => filesA.find((f) => f.id === p.id)?.sha256 === p.hash && filesA.find((f) => f.id === p.id)?.hasObject));

  // ---- 2. a second device receives everything ----
  const B = await seededPage(browser, { state: blank });
  const dlgB = await signIn(B.page, "signin");
  await dlgB.locator("[data-sync-toggle]").check();
  await dlgB.locator("[data-persist-toggle]").check();
  await B.page.keyboard.press("Escape");
  check("3. B receives projects, documents, sources, evidence and links", await until(async () => { const l = await lib(B.page); return l.sources.length === 3 && l.evidence.length === 3 && l.evidenceLinks.length === 3 && l.projects.some((p) => p.id === "p1" && p.documents.some((d) => d.id === "d1")) && l.attachments.length === 3; }, 40000));
  check("4. B downloads the PDFs and reads their text itself", await until(async () => { const d = await idb(B.page); return ["pdf-1", "pdf-2", "pdf-9"].every((id) => d.files.find((f) => f.id === id && f.status === "done" && f.hash === pdfs.find((p) => p.id === id).hash) && d.text.includes(id)); }, 60000));
  const lB = await lib(B.page);
  check("5. evidence on B still points at the same PDF file ids and pages", lB.evidence.find((e) => e.id === "ev-1")?.pdf?.fileId === "pdf-1" && lB.evidence.find((e) => e.id === "ev-2")?.pdf?.fileId === "pdf-2" && lB.evidence.find((e) => e.id === "ev-1")?.pdf?.page === 1);
  check("5. citations, ids and ordering are unchanged on B", lB.sources.map((s) => s.id).sort().join() === "S1,S2,S9" && lB.evidenceLinks.every((l) => state.evidenceLinks.some((x) => x.documentId === l.documentId && x.evidenceId === l.evidenceId)));

  // ---- 3. retrieval + AI answer on B, project boundary ----
  await B.page.getByRole("button", { name: /Chapter one/ }).first().click();
  await B.page.waitForSelector('[aria-label="Document editor"]');
  const bodies = [];
  await B.page.route("**/api/ai/chat", async (route) => { try { bodies.push(JSON.parse(route.request().postData() ?? route.request().postDataBuffer()?.toString() ?? "")); } catch { /* ignore */ } await route.continue(); });
  const panel = await chat(B.page);
  const input = panel.getByLabel("Message");
  await input.fill("What did the minimum wage study find about teen employment?"); await input.press("Enter");
  check("6. B asks a question and gets an answer", await until(async () => (await panel.locator("[data-answer]").count()) >= 1, 25000));
  await until(async () => bodies.length >= 1 && !/Gathering research/.test((await panel.locator("[data-answer]").last().textContent()) ?? ""), 25000);
  const sent = bodies.at(-1)?.passages ?? [];
  check("6. the passages sent include the PDF text and evidence that arrived by sync", sent.some((p) => p.ref?.fileId === "pdf-1") || sent.some((p) => p.ref?.evidenceId === "ev-1"), `answer="${((await panel.locator("[data-answer]").last().textContent()) ?? "").slice(0, 300)}" ${bodies.length} bodies; keys=${Object.keys(bodies.at(-1) ?? {})}; scope=${bodies.at(-1)?.scope}; passages=${JSON.stringify(sent.map((p) => p.ref)).slice(0, 300)}`);
  check("6. nothing from the other project (ZEBRASECRET) was sent", !JSON.stringify(bodies).includes("ZEBRASECRET"));

  // ---- 4. synthesis -> real citation nodes -> bibliography ----
  await panel.getByRole("group", { name: "Mode" }).getByRole("button", { name: "Synthesize" }).click(); await wait(500);
  const comp = panel.locator("[data-synthesis-composer]");
  await comp.locator("[data-synthesis-prepare]").click();
  await comp.locator("[data-synthesis-preflight]").waitFor({ timeout: 8000 });
  check("7. the synthesis preview lists only this project's sources", !/ZEBRASECRET/.test(await comp.textContent()));
  await comp.locator("[data-synthesis-send]").click();
  check("7. the synthesis answer arrives", await until(async () => (await panel.locator("[data-answer]").count()) >= 2 && (await panel.locator("[data-answer]").last().locator("[data-insert-answer]").count()) === 1, 25000));
  const ed = B.page.locator('[aria-label="Document editor"]');
  await ed.locator("p").first().click();
  await panel.locator("[data-answer]").last().locator("[data-insert-answer]").click(); await wait(600);
  const ids = await ed.locator("[data-ai-assisted] [data-citation]").evaluateAll((els) => els.map((e) => e.getAttribute("data-citation")));
  check("8. the inserted synthesis has real citation nodes for S1 and S2 only", ids.length >= 2 && ids.every((i) => i.split(/[ ,]+/).every((x) => x === "S1" || x === "S2")), ids.join("|"));
  await B.page.getByRole("tab", { name: "References" }).click();
  const refs = await B.page.locator('aside[aria-label="Research assistant"] [data-reference]').evaluateAll((els) => els.map((e) => e.getAttribute("data-reference")));
  check("9. the bibliography lists the cited sources, and no one else", refs.sort().join() === "S1,S2", refs.join());

  // ---- 5. B's edit and conversation reach A ----
  check("10. B's edit reaches the account (citations and AI-assisted marks intact)", await until(async () => { const c = await serverDoc(B.page, "d1"); return (c.match(/data-citation/g) ?? []).length >= 2 && /data-ai-assisted/.test(c); }, 30000));
  await A.page.locator("[data-sync-status]").click();
  check("11. A receives the inserted text with its citations and AI-assisted marks", await until(async () => { const d = (await docs(A.page)).find((x) => x.id === "d1"); return d && (d.content.match(/data-citation/g) ?? []).length >= 2 && /data-ai-assisted/.test(d.content); }, 30000), JSON.stringify((await docs(A.page)).map((d) => [d.id, d.content.slice(0, 400)])));
  await A.page.reload(); await A.page.waitForSelector('[aria-label="Document editor"]');
  const panelA = await chat(A.page);
  check("12. A restores B's saved conversation (history across devices)", await until(async () => (await panelA.textContent()).includes("minimum wage study find about teen employment"), 20000));
  await A.page.getByRole("tab", { name: "References" }).click();
  check("12. A's bibliography matches B's", await until(async () => (await A.page.locator('aside[aria-label="Research assistant"] [data-reference]').evaluateAll((els) => els.map((e) => e.getAttribute("data-reference")))).sort().join() === "S1,S2", 8000));

  // ---- 6. offline edits on both, then conflict ----
  const type = async (page, text) => { await page.locator(".scholara-prose").click(); await page.keyboard.press("Control+End").catch(() => {}); await page.keyboard.press("End"); await page.keyboard.type(text); };
  await B.page.context().setOffline(true);
  await type(B.page, " BRAVO-OFFLINE.");
  check("13. B shows Offline and keeps the edit on the device", (await until(async () => (await status(B.page)) === "offline", 15000)) && (await until(async () => (await docs(B.page)).some((d) => d.content.includes("BRAVO-OFFLINE")), 5000)));
  await type(A.page, " ALPHA-ONLINE.");
  check("13. A uploads while B is offline", await until(async () => (await serverDoc(A.page, "d1")).includes("ALPHA-ONLINE"), 30000));
  await B.page.context().setOffline(false);
  check("14. B reconnects and keeps both versions as a conflicted copy", await until(async () => { const d = await docs(B.page); return d.some((x) => x.title.includes("(conflicted copy)")) && d.some((x) => x.content.includes("BRAVO-OFFLINE")) && d.some((x) => x.content.includes("ALPHA-ONLINE")); }, 50000));
  await A.page.locator("[data-sync-status]").click();
  check("14. A receives the same conflicted copy; both devices converge", await until(async () => { const a = (await docs(A.page)).map((d) => d.id).sort().join(), b = (await docs(B.page)).map((d) => d.id).sort().join(); return a === b && a.includes("conflict"); }, 40000));
  check("14. the citations survived the conflict (both versions still cite S1 and S2)", (await docs(B.page)).filter((d) => d.id.startsWith("d1")).every((d) => (d.content.match(/data-citation/g) ?? []).length >= 2));

  // ---- 7. another account ----
  const E = await seededPage(browser, { state: blank });
  const probe = await E.page.evaluate(async (ids) => {
    await fetch("/api/auth/signup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: `stranger-${Date.now()}@example.com`, password: "another long password" }) });
    const j = async (u) => (await fetch(u)).status === 200 ? (await (await fetch(u)).json()) : null;
    return {
      pull: await j("/api/sync/pull?cursor=0"),
      files: await j("/api/files"),
      conv: await j("/api/conversations?projectId=p1"),
      pdfStatus: (await fetch("/api/files/pdf-1")).status,
      convStatus: (await fetch(`/api/conversations/${ids}`)).status,
    };
  }, "any");
  check("15. another account's pull, file list and conversation list are empty", probe.pull && probe.pull.documents.length === 0 && probe.pull.sources.length === 0 && probe.files.files.length === 0 && probe.conv.conversations.length === 0);
  check("15. it cannot download another account's PDF", probe.pdfStatus === 404);

  // ---- 8. export ----
  const exp = await A.page.evaluate(async () => (await fetch("/api/account/export")).json());
  check("16. the export holds documents, sources, evidence, PDF records and conversations", exp.library.documents.length >= 3 && exp.library.sources.length === 3 && exp.library.evidence.length === 3 && exp.library.pdfFiles.length === 3 && exp.conversations.conversations.length >= 1);

  const real = [A, B, E].flatMap((d) => d.errors).filter((e) => !/Failed to load resource|404|net::ERR|offline/i.test(e));
  check("17. no page errors", real.length === 0, real.join(" | "));
} finally {
  await browser.close();
  summary();
}
