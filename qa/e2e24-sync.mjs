// M6 continuous sync in the browser against a server WITH a database. Two devices (two browser contexts, same seeded library)
// sign in to one account and switch sync on. Checks the header status, propagation of an edit, offline editing and catch-up,
// a two-device conflict (both texts kept), and that sync is off by default and uploads nothing until switched on.
//   E2E_EXPECT_BACKEND=1 node --experimental-strip-types e2e24-sync.mjs   (skips with a notice when the server has no database)
import { launch, recorder, seededPage, src, T0 } from "./m3i-lib.mjs";

const { check, summary } = recorder("sync");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const state = {
  version: 5,
  projects: [{ id: "p1", name: "Thesis", documents: [{ id: "d1", projectId: "p1", title: "Chapter one", content: "<p>Shared start.</p>", createdAt: T0, updatedAt: T0 }] }],
  sources: [src("S1")],
  attachments: [{ documentId: "d1", sourceId: "S1", addedAt: T0 }],
  evidence: [], evidenceLinks: [],
  activeDocId: "d1", activeProjectId: "p1",
};
const status = (page) => page.locator("[data-sync-status]").first().getAttribute("data-sync-status").catch(() => null);
async function until(fn, ms = 20000, step = 250) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch { /* retry */ } await wait(step); }
  return false;
}
const docs = (page) => page.evaluate(() => JSON.parse(localStorage.getItem("scholara:v1")).projects.flatMap((p) => p.documents.map((d) => ({ id: d.id, title: d.title, content: d.content }))));

const browser = await launch();
try {
  const A = await seededPage(browser, { state });
  const B = await seededPage(browser, { state });
  const uploads = [];
  for (const d of [A, B]) d.page.on("request", (r) => { if (/\/api\/sync\//.test(r.url()) && r.method() === "POST") uploads.push(r.url()); });

  const me = await A.page.evaluate(async () => (await (await fetch("/api/auth/me")).json()).backend);
  if (!me) { console.log("SKIP: this server has no database configured."); process.exit(0); }
  check("with sync off, no sync indicator and no uploads", (await A.page.locator("[data-sync-status]").count()) === 0 && uploads.length === 0);

  const email = `sync-${Date.now()}@example.com`;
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
    await until(async () => (await dlg.locator("[data-sync-line]").textContent()).startsWith("Synced"), 20000);
    await page.keyboard.press("Escape");
  }
  await enable(A.page, "signup");
  check("A shows Synced in the header", await until(async () => (await status(A.page)) === "synced"));
  await enable(B.page, "signin");
  check("B shows Synced in the header", await until(async () => (await status(B.page)) === "synced"));

  // edit on A reaches B
  const type = async (page, text) => { await page.locator(".scholara-prose").click(); await page.keyboard.press("End"); await page.keyboard.type(text); };
  const before = uploads.length;
  await type(A.page, " Written on A.");
  const sawUpload = await until(async () => uploads.length > before, 12000, 100);
  check("A uploads on its own a few seconds after typing", !!sawUpload);
  check("A returns to Synced", await until(async () => (await status(A.page)) === "synced", 20000));
  await B.page.locator("[data-sync-status]").click();
  check("B receives A's text in the editor without a reload", await until(async () => (await B.page.locator(".scholara-prose").textContent()).includes("Written on A."), 15000));
  check("B's saved library has it too", await until(async () => (await docs(B.page)).some((d) => d.content.includes("Written on A.")), 5000));

  // offline: edit, see Offline, come back, catch up
  await A.page.context().setOffline(true);
  await type(A.page, " Offline words.");
  check("A shows Offline while disconnected", await until(async () => (await status(A.page)) === "offline", 15000));
  check("the edit is still saved on A's device", await until(async () => (await docs(A.page)).some((d) => d.content.includes("Offline words.")), 5000));
  await A.page.context().setOffline(false);
  check("A catches up after reconnecting", await until(async () => (await status(A.page)) === "synced", 30000));
  await B.page.locator("[data-sync-status]").click();
  check("B receives the offline words", await until(async () => (await B.page.locator(".scholara-prose").textContent()).includes("Offline words."), 15000));

  // conflict: both offline, same document
  await A.page.context().setOffline(true);
  await B.page.context().setOffline(true);
  await type(A.page, " ALPHA.");
  await type(B.page, " BRAVO.");
  await wait(1500);
  await A.page.context().setOffline(false);
  check("A syncs first", await until(async () => (await status(A.page)) === "synced", 30000));
  await B.page.context().setOffline(false);
  check("B syncs and keeps both versions as a conflicted copy", await until(async () => { const d = await docs(B.page); return d.some((x) => x.title.includes("(conflicted copy)")) && d.some((x) => x.content.includes("BRAVO.")) && d.some((x) => x.content.includes("ALPHA.")); }, 40000));
  check("B says so in its sync message", await until(async () => /conflicted copy/i.test((await B.page.locator("[data-sync-status]").getAttribute("title")) ?? ""), 5000));
  await A.page.locator("[data-sync-status]").click();
  check("A receives the conflicted copy too", await until(async () => (await docs(A.page)).some((x) => x.title.includes("(conflicted copy)")), 30000));
  const aDocs = await docs(A.page), bDocs = await docs(B.page);
  check("both devices end with the same documents", JSON.stringify(aDocs.map((d) => d.id).sort()) === JSON.stringify(bDocs.map((d) => d.id).sort()));

  // turning sync off stops uploads and keeps the library
  await A.page.getByRole("button", { name: "Settings" }).click();
  await A.page.locator("[data-open-account]").click();
  await A.page.locator("[data-sync-toggle]").uncheck();
  await A.page.keyboard.press("Escape");
  const n = uploads.length;
  await type(A.page, " after off.");
  await wait(5000);
  check("with sync off again nothing more is uploaded and the indicator is gone", uploads.length === n && (await A.page.locator("[data-sync-status]").count()) === 0);
  const real = [...A.errors, ...B.errors].filter((e) => !/Failed to load resource|net::ERR|NetworkError|Load failed|offline/i.test(e));
  check("no page errors (failed requests while deliberately offline are expected)", real.length === 0, real.join(" | "));
} finally {
  await browser.close();
  summary();
}
