// M6-E: PDF files follow the account. Device A has a PDF (with text and evidence pointing at it); device B has the same library
// without the file. With sync on in both, B receives the verified bytes, reads the text itself, evidence keeps pointing at the
// same file id, and removing the PDF on A removes it on B. Needs a server with a database; skips otherwise.
//   BROWSER=webkit node --experimental-strip-types e2e25-pdf-sync.mjs
import { createHash } from "node:crypto";
import { launch, pdfBytes, recorder, seededPage, src, T0 } from "./m3i-lib.mjs";

const { check, summary } = recorder("pdf-sync");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const pages = [["Minimum wage study", "Employment did not fall after the increase."], ["Second page", "Sleep and memory results."]];
const hash = createHash("sha256").update(Buffer.from(pdfBytes(pages))).digest("hex");
const state = {
  version: 5,
  projects: [{ id: "p1", name: "Thesis", documents: [{ id: "d1", projectId: "p1", title: "Chapter one", content: "<p>Start.</p>", createdAt: T0, updatedAt: T0 }] }],
  sources: [src("S1", { title: "Wage study" })],
  attachments: [{ documentId: "d1", sourceId: "S1", addedAt: T0 }],
  evidence: [{ id: "ev-1", sourceId: "S1", type: "finding", excerpt: "Employment did not fall", notes: "", tags: [], origin: "pdf", pdf: { fileId: "pdf-1", page: 1 }, createdAt: T0, updatedAt: T0 }],
  evidenceLinks: [{ documentId: "d1", evidenceId: "ev-1", addedAt: T0 }],
  activeDocId: "d1", activeProjectId: "p1",
};
const idb = (page) => page.evaluate(() => new Promise((res) => {
  const r = indexedDB.open("scholara-files");
  r.onsuccess = () => {
    const db = r.result;
    const tx = db.transaction(["files", "bytes", "text"], "readonly");
    const out = { files: [], bytes: [], text: [] };
    tx.objectStore("files").getAll().onsuccess = (e) => { out.files = e.target.result.map((f) => ({ id: f.id, hash: f.hash, status: f.extraction.status, filename: f.filename })); };
    tx.objectStore("bytes").getAllKeys().onsuccess = (e) => { out.bytes = e.target.result; };
    tx.objectStore("text").getAllKeys().onsuccess = (e) => { out.text = e.target.result; };
    tx.oncomplete = () => { db.close(); res(out); };
  };
}));
async function until(fn, ms = 30000, step = 300) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch { /* retry */ } await wait(step); }
  return false;
}
const status = (page) => page.locator("[data-sync-status]").first().getAttribute("data-sync-status").catch(() => null);

const browser = await launch();
try {
  const A = await seededPage(browser, { state, pdfs: [{ id: "pdf-1", sourceId: "S1", filename: "wage.pdf", pages, hash }] });
  const B = await seededPage(browser, { state });
  if (!(await A.page.evaluate(async () => (await (await fetch("/api/auth/me")).json()).backend))) { console.log("SKIP: this server has no database configured."); process.exit(0); }
  const email = `pdf-${Date.now()}@example.com`;
  async function enable(page, mode) {
    await page.getByRole("button", { name: "Settings" }).click();
    await page.locator("[data-open-account]").click();
    const dlg = page.locator("[data-account-dialog]");
    await dlg.locator("[data-account-email], [data-account-email-shown]").first().waitFor();
    if (mode === "signup") await dlg.getByRole("button", { name: "Create an account" }).click();
    await dlg.locator("[data-account-email]").fill(email);
    await dlg.locator("[data-account-password]").fill("a long enough password");
    await dlg.locator("[data-account-submit]").click();
    await dlg.locator("[data-sync-toggle]").waitFor();
    await dlg.locator("[data-sync-toggle]").check();
    await until(async () => (await dlg.locator("[data-sync-line]").textContent()).startsWith("Synced"), 25000);
    await page.keyboard.press("Escape");
  }
  await enable(A.page, "signup");
  const listed = await A.page.evaluate(async () => (await (await fetch("/api/files")).json()));
  check("A's PDF is stored in the account with its details", listed.files.length === 1 && listed.files[0].id === "pdf-1" && listed.files[0].hasObject && listed.files[0].sha256 === hash, JSON.stringify(listed.files));
  check("the account reports usage against its allowance", listed.usedBytes > 0 && listed.quotaBytes > listed.usedBytes);
  const down = await A.page.evaluate(async () => { const r = await fetch("/api/files/pdf-1"); const b = new Uint8Array(await r.arrayBuffer()); return { status: r.status, type: r.headers.get("content-type"), n: b.length, head: String.fromCharCode(...b.slice(0, 5)) }; });
  check("downloading returns a PDF", down.status === 200 && down.type === "application/pdf" && down.head === "%PDF-");

  await enable(B.page, "signin");
  check("B receives the PDF, verified", await until(async () => { const d = await idb(B.page); return d.files.some((f) => f.id === "pdf-1" && f.hash === hash) && d.bytes.includes("pdf-1"); }));
  check("B reads the text itself", await until(async () => { const d = await idb(B.page); return d.text.includes("pdf-1") && d.files.find((f) => f.id === "pdf-1")?.status === "done"; }, 40000));
  const stateB = await B.page.evaluate(() => JSON.parse(localStorage.getItem("scholara:v1")));
  check("B's evidence still points at the same file id and page", stateB.evidence[0].pdf.fileId === "pdf-1" && stateB.evidence[0].pdf.page === 1);
  check("B reports Synced", await until(async () => (await status(B.page)) === "synced", 20000));

  // removing on A removes on B
  const rp = A.page.locator('aside[aria-label="Research assistant"]');
  await A.page.getByRole("tab", { name: "Sources" }).click();
  await rp.getByRole("button", { name: /^Library/ }).click();
  await rp.locator("#source-open-S1").click();
  await rp.locator("[data-pdf-file]").filter({ hasText: "wage.pdf" }).getByRole("button", { name: /^Remove PDF/ }).click();
  await A.page.getByRole("alertdialog").getByRole("button", { name: "Remove PDF" }).click();
  check("A's removal leaves the account within a few seconds", await until(async () => (await A.page.evaluate(async () => (await (await fetch("/api/files")).json()).files[0]?.deletedAt)) !== undefined, 20000));
  check("the stored bytes are gone from the account", (await A.page.evaluate(async () => (await fetch("/api/files/pdf-1")).status)) === 404);
  await B.page.locator("[data-sync-status]").click();
  check("B removes its copy too", await until(async () => { const d = await idb(B.page); return !d.files.some((f) => f.id === "pdf-1") && !d.bytes.includes("pdf-1") && !d.text.includes("pdf-1"); }, 25000));
  const after = await B.page.evaluate(() => JSON.parse(localStorage.getItem("scholara:v1")));
  check("evidence and the source are kept (only the file went)", after.evidence.length === 1 && after.sources.some((s) => s.id === "S1"));
  const real = [...A.errors, ...B.errors].filter((e) => !/Failed to load resource|net::ERR|404/i.test(e));
  check("no page errors", real.length === 0, real.join(" | "));
} finally {
  await browser.close();
  summary();
}
