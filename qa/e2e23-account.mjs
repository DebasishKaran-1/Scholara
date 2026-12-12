// M6: account and backup dialog. Always checks the local-only behaviour (backup file, add-from-file with a safety copy,
// nothing uploaded, library untouched). When the server has a database (SCHOLARA_DATABASE_URL_APP/_AUTH), also signs up,
// backs up, verifies counts, undoes, restores into a wiped browser, and deletes the account.
//   E2E_EXPECT_BACKEND=1 BROWSER=webkit node --experimental-strip-types e2e23-account.mjs
import { writeFileSync, readFileSync } from "node:fs";
import { launch, recorder, seededPage, src, T0 } from "./m3i-lib.mjs";

const { check, summary } = recorder("account");
const backend = process.env.E2E_EXPECT_BACKEND === "1";
const state = {
  version: 5,
  projects: [{ id: "p1", name: "Thesis", documents: [{ id: "d1", projectId: "p1", title: "Chapter one", content: '<p>Text <span data-citation="S1" role="button">[S1]</span></p>', createdAt: T0, updatedAt: T0 }] }],
  sources: [src("S1")],
  attachments: [{ documentId: "d1", sourceId: "S1", addedAt: T0 }],
  evidence: [{ id: "ev-1", sourceId: "S1", type: "finding", excerpt: "x", notes: "", tags: [], origin: "manual", createdAt: T0, updatedAt: T0 }],
  evidenceLinks: [{ documentId: "d1", evidenceId: "ev-1", addedAt: T0 }],
  activeDocId: "d1",
  activeProjectId: "p1",
};
const open = async (page) => {
  await page.getByRole("button", { name: "Settings" }).click();
  await page.locator("[data-open-account]").click();
  await page.locator("[data-account-dialog]").waitFor();
  await page.locator("[data-no-backend], [data-account-email], [data-account-email-shown]").first().waitFor();
};

const browser = await launch();
try {
  const { page, errors } = await seededPage(browser, { state });
  const uploads = [];
  page.on("request", (r) => { if (r.method() === "POST" && /\/api\/(sync|import)/.test(r.url())) uploads.push(r.url()); });
  await open(page);
  const dlg = page.locator("[data-account-dialog]");
  check("the dialog shows this device's counts", /1 projects, 1 documents, 1 sources, 1 evidence/.test(await dlg.locator("[data-local-counts]").textContent()));
  if (!backend) check("without a server database it says so and offers no sign-in", (await dlg.locator("[data-no-backend]").count()) === 1 && (await dlg.locator("[data-account-email]").count()) === 0);
  else check("with a database it offers sign-in", (await dlg.locator("[data-account-email]").count()) === 1);
  check("opening the dialog uploads nothing", uploads.length === 0);

  const [download] = await Promise.all([page.waitForEvent("download"), dlg.locator("[data-backup-file]").click()]);
  const file = `/tmp/scholara-e2e-backup-${Date.now()}.json`;
  await download.saveAs(file);
  const backup = JSON.parse(readFileSync(file, "utf8"));
  check("the backup file holds every record with ids unchanged", backup.library.documents[0].id === "d1" && backup.library.documents[0].content.includes('data-citation="S1"') && backup.library.sources[0].id === "S1" && backup.library.evidence[0].id === "ev-1");

  // add-from-file into a library that has since changed: nothing is lost, a safety copy is kept
  const extra = structuredClone(backup);
  extra.library.sources.push({ ...extra.library.sources[0], id: "S2", title: "From file" });
  extra.library.documents[0].content = "<p>Different</p>";
  extra.library.documents[0].updatedAt = T0 + 1000;
  writeFileSync(file, JSON.stringify(extra));
  await Promise.all([page.waitForEvent("load"), dlg.locator("[data-restore-input]").setInputFiles(file)]);
  await page.waitForLoadState("domcontentloaded");
  const after = await page.evaluate(() => ({ lib: JSON.parse(localStorage.getItem("scholara:v1")), safety: Object.keys(localStorage).filter((k) => k.startsWith("scholara:backup:pre-cloud-restore:")) }));
  const docs = after.lib.projects[0].documents;
  check("add-from-file keeps both versions of a document that differs", docs.length === 2 && docs.some((d) => d.title.includes("(conflicted copy)") && d.content.includes("data-citation")));
  check("add-from-file adds the new source and keeps the old ones", after.lib.sources.map((s) => s.id).sort().join() === "S1,S2");
  check("a safety copy of the previous library was stored", after.safety.length === 1);
  check("no upload happened", uploads.length === 0);

  if (backend) {
    await open(page);
    const email = `e2e-${Date.now()}@example.com`;
    await dlg.getByRole("button", { name: "Create an account" }).click();
    await dlg.locator("[data-account-email]").fill(email);
    await dlg.locator("[data-account-password]").fill("a long enough password");
    await dlg.locator("[data-account-submit]").click();
    await dlg.locator("[data-account-email-shown]").waitFor();
    check("signed in as the new account", (await dlg.locator("[data-account-email-shown]").textContent()) === email);
    const cookies = await page.context().cookies();
    const sc = cookies.find((c) => c.name === "scholara_session");
    check("the session cookie is HttpOnly and not readable by page scripts", !!sc && sc.httpOnly && !(await page.evaluate(() => document.cookie)).includes("scholara_session"));
    await Promise.all([page.waitForEvent("download"), dlg.locator("[data-backup-up]").click()]);
    await dlg.locator("[data-backup-report]").waitFor();
    check("backup reports success and the counts match", /Backup finished/.test(await dlg.locator("[data-backup-report]").textContent()) && /same number/.test(await dlg.locator("[data-verify]").textContent()));
    await dlg.locator("[data-backup-up]").click();
    await dlg.locator("[data-backup-report]").filter({ hasText: /Added: 0 projects, 0 documents/ }).waitFor({ timeout: 20000 }).catch(() => {});
    check("repeating the backup adds nothing", /Added: 0 projects, 0 documents/.test(await dlg.locator("[data-backup-report]").textContent()));
    await dlg.locator("[data-undo-backup]").click();
    await dlg.locator("[data-backup-report]").filter({ hasText: /was undone/ }).waitFor({ timeout: 20000 }).catch(() => {});
    check("undo removes the backup", /was undone/.test(await dlg.locator("[data-backup-report]").textContent()));
    await dlg.locator("[data-backup-up]").click();
    await dlg.locator("[data-backup-report]").waitFor();
    check("export link points at the export route", (await dlg.locator("[data-export-link]").getAttribute("href")) === "/api/account/export");
    // a fresh browser context: restore from the account
    const ctx2 = await browser.newContext();
    const p2 = await ctx2.newPage();
    await p2.goto(page.url());
    await p2.getByRole("button", { name: "Settings" }).click();
    await p2.locator("[data-open-account]").click();
    const d2 = p2.locator("[data-account-dialog]");
    await d2.locator("[data-account-email]").fill(email);
    await d2.locator("[data-account-password]").fill("a long enough password");
    await d2.locator("[data-account-submit]").click();
    await d2.locator("[data-account-email-shown]").waitFor();
    await d2.locator("[data-restore-down]").click();
    await Promise.all([p2.waitForEvent("load"), d2.locator("[data-confirm-restore]").click()]);
    await p2.waitForLoadState("domcontentloaded");
    const restored = await p2.evaluate(() => JSON.parse(localStorage.getItem("scholara:v1")));
        check("restoring into a new browser brings the library with ids and citations intact", restored.sources.some((s) => s.id === "S1") && restored.projects.flatMap((p) => p.documents).some((d) => d.id === "d1" && d.content.includes("Different")) && restored.projects.flatMap((p) => p.documents).some((d) => d.id.startsWith("d1-conflict-") && d.content.includes('data-citation="S1"')) && restored.evidence.some((e) => e.id === "ev-1"));
    await ctx2.close();
    // delete
    await dlg.getByRole("button", { name: "Delete my account…" }).click();
    await dlg.locator("[data-delete-password]").fill("a long enough password");
    await dlg.locator("[data-confirm-delete]").click();
    await page.waitForTimeout(800);
    check("deleting the account signs out and leaves the local library", (await dlg.locator("[data-account-email]").count()) === 1 && (await page.evaluate(() => JSON.parse(localStorage.getItem("scholara:v1")).sources.length)) >= 1);
  }
  check("no page errors", errors.length === 0, errors.join(" | "));
} finally {
  await browser.close();
  summary();
}
