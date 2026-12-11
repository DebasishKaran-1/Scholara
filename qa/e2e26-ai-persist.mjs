// M6-F: AI conversations saved to the account. Server with a database AND AI_PROVIDER=mock. Checks: off by default (nothing is
// stored); after switching on, a question and its answer are saved with their citation/evidence snapshots; a refresh restores the
// conversation; a second device and a second account (isolation); a new conversation keeps the old one reachable in
// "Earlier conversations"; another document of the same project does not show it; switching off stops saving.
//   BROWSER=webkit node --experimental-strip-types e2e26-ai-persist.mjs   (skips when the server has no database)
import { launch, openTab, recorder, seededPage, src, T0 } from "./m3i-lib.mjs";

const { check, summary } = recorder("ai-persist");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const state = {
  version: 5,
  projects: [{ id: "p1", name: "Thesis", documents: [
    { id: "d1", projectId: "p1", title: "Chapter one", content: "<p>Employment effects of wages.</p>", createdAt: T0, updatedAt: T0 },
    { id: "d2", projectId: "p1", title: "Chapter two", content: "<p>Sleep and memory.</p>", createdAt: T0, updatedAt: T0 },
  ] }],
  sources: [src("S1", { title: "Wage study", authors: [{ family: "Card" }], year: 2000 })],
  attachments: [{ documentId: "d1", sourceId: "S1", addedAt: T0 }],
  evidence: [{ id: "ev-1", sourceId: "S1", type: "finding", excerpt: "Raising the minimum wage produced no detectable change in teen employment.", notes: "", tags: [], origin: "manual", createdAt: T0, updatedAt: T0 }],
  evidenceLinks: [{ documentId: "d1", evidenceId: "ev-1", addedAt: T0 }],
  activeDocId: "d1", activeProjectId: "p1",
};
async function until(fn, ms = 20000, step = 250) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch { /* retry */ } await wait(step); }
  return false;
}
const saved = (page, doc = "d1") => page.evaluate(async (doc) => (await (await fetch(`/api/conversations?projectId=p1&documentId=${doc}`)).json()).conversations ?? [], doc);
const full = (page, id) => page.evaluate(async (id) => (await fetch(`/api/conversations/${id}`)).json(), id);

const browser = await launch();
try {
  const A = await seededPage(browser, { state });
  if (!(await A.page.evaluate(async () => (await (await fetch("/api/auth/me")).json()).backend))) { console.log("SKIP: this server has no database configured."); process.exit(0); }
  const email = `ai-${Date.now()}@example.com`;
  async function account(page, mode, { persist }) {
    await page.getByRole("button", { name: "Settings" }).click();
    await page.locator("[data-open-account]").click();
    const dlg = page.locator("[data-account-dialog]");
    await dlg.locator("[data-account-email], [data-account-email-shown]").first().waitFor();
    if ((await dlg.locator("[data-account-email]").count()) === 1) {
      if (mode === "signup") await dlg.getByRole("button", { name: "Create an account" }).click();
      await dlg.locator("[data-account-email]").fill(email);
      await dlg.locator("[data-account-password]").fill("a long enough password");
      await dlg.locator("[data-account-submit]").click();
    }
    await dlg.locator("[data-persist-toggle]").waitFor();
    if (persist) await dlg.locator("[data-persist-toggle]").check(); else await dlg.locator("[data-persist-toggle]").uncheck();
    await page.keyboard.press("Escape");
  }
  const chat = async (page) => { await openTab(page, "chat"); const p = page.locator("#panel-chat"); const n = p.getByRole("region", { name: "About AI answers" }); if (await n.count()) await n.getByRole("button", { name: "Got it" }).click(); return p; };
  const ask = async (page, q) => { const p = await chat(page); const input = p.getByLabel("Message"); await input.fill(q); await input.press("Enter"); };
  const thread = async (page) => (await (await chat(page)).textContent()) ?? "";

  // 1. off by default
  await account(A.page, "signup", { persist: false });
  await ask(A.page, "What does the evidence say about wages?");
  await wait(3500);
  check("with saving off nothing is stored in the account", (await saved(A.page)).length === 0);

  // 2. on: a new question is saved
  await account(A.page, "signin", { persist: true });
  check("the chat says conversations are saved to the account", await until(async () => /saved to your account/i.test(await (await chat(A.page)).locator("[data-persist-status]").textContent()), 8000));
  check("switching on uploaded the conversation already on screen", await until(async () => (await saved(A.page)).length === 1, 15000));
  await ask(A.page, "And what about teen employment?");
  check("the new question and its answer reach the account (4 messages)", await until(async () => (await saved(A.page))[0]?.messageCount === 4, 25000));
  const c1 = (await saved(A.page))[0];
  const body = await full(A.page, c1.id);
  const answer = body.messages.filter((m) => m.role === "assistant").at(-1);
  check("the stored answer keeps its context snapshot (what was sent)", !!answer?.context?.report?.sent?.length && answer.context.report.sent.every((p) => p.marker && p.ref), JSON.stringify(answer?.context?.report?.sent?.[0] ?? null).slice(0, 200));
  check("the conversation is tied to the right project and document", c1.projectId === "p1" && c1.documentId === "d1");

  // 3. refresh restores it
  await A.page.reload();
  await A.page.waitForSelector('[aria-label="Document editor"]');
  check("after a refresh the conversation is back in the chat", await until(async () => { const t = await thread(A.page); return t.includes("And what about teen employment?") && t.includes("What does the evidence say about wages?"); }, 15000));

  // 4. another document does not show it
  await A.page.getByRole("button", { name: /Chapter two/ }).first().click();
  await wait(1200);
  check("another document of the same project shows no conversation", !(await thread(A.page)).includes("teen employment"));
  await A.page.getByRole("button", { name: /Chapter one/ }).first().click();
  check("going back to the first document restores it again", await until(async () => (await thread(A.page)).includes("teen employment"), 15000));

  // 5. second device
  const D = await seededPage(browser, { state });
  await account(D.page, "signin", { persist: true });
  check("a second device restores the same conversation", await until(async () => (await thread(D.page)).includes("teen employment"), 20000));

  // 6. new conversation keeps the old one reachable
  const pA = await chat(A.page);
  await pA.getByRole("button", { name: "New conversation" }).click();
  await ask(A.page, "A second, separate question about wages.");
  check("the second conversation is saved separately", await until(async () => (await saved(A.page)).length === 2, 25000));
  await pA.locator("[data-saved-conversations] summary").click();
  check("the first conversation is listed under Earlier conversations", await until(async () => (await pA.locator("[data-open-conversation]").count()) === 1, 8000));
  await pA.locator("[data-open-conversation]").first().click();
  check("opening it shows that conversation", await until(async () => (await thread(A.page)).includes("teen employment"), 10000));

  // 7. other accounts see nothing
  const E = await seededPage(browser, { state });
  const other = await E.page.evaluate(async () => { await fetch("/api/auth/signup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: `other-${Date.now()}@example.com`, password: "another long password" }) }); return (await (await fetch("/api/conversations?projectId=p1")).json()).conversations; });
  check("a different account sees none of these conversations", Array.isArray(other) && other.length === 0);
  const peek = await E.page.evaluate(async (id) => (await fetch(`/api/conversations/${id}`)).status, c1.id);
  check("and cannot read one by id", peek === 404);

  // 8. off again
  await account(A.page, "signin", { persist: false });
  const before = (await saved(A.page)).reduce((n, c) => n + c.messageCount, 0);
  await pA.getByRole("button", { name: "New conversation" }).click().catch(() => {});
  await ask(A.page, "A question asked after saving was switched off.");
  await wait(4500);
  check("after switching off, new messages are not saved", (await saved(A.page)).reduce((n, c) => n + c.messageCount, 0) === before);
  check("and the saved-conversations section is gone", (await (await chat(A.page)).locator("[data-saved-conversations]").count()) === 0);
  const real = [...A.errors, ...D.errors, ...E.errors].filter((e) => !/Failed to load resource|404|net::ERR/i.test(e));
  check("no page errors", real.length === 0, real.join(" | "));
} finally {
  await browser.close();
  summary();
}
