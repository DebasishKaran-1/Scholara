// M6: email confirmation and password reset in the browser. Needs a server with a database and
// SCHOLARA_MAIL_MODE=file SCHOLARA_MAIL_DIR=<dir> (set MAIL_DIR to the same dir here). Nothing is sent anywhere.
import { existsSync, readFileSync, rmSync } from "node:fs";
import { launch, recorder, BASE } from "./m3i-lib.mjs";

const { check, summary } = recorder("email");
const dir = process.env.MAIL_DIR;
if (!dir) { console.log("email: skipped (set MAIL_DIR to the server's SCHOLARA_MAIL_DIR)"); process.exit(0); }
const box = `${dir}/outbox.jsonl`;
rmSync(box, { force: true });
const mails = () => (existsSync(box) ? readFileSync(box, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const link = (m, kind) => m.text.match(new RegExp(`https?://[^\\s]+/#${kind}=[A-Za-z0-9_-]+`))[0];
const email = `mail${Date.now()}@example.com`;
const PW = "a long enough password", NEW = "a brand new password";

const browser = await launch();
try {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  const openAccount = async () => { await page.getByRole("button", { name: "Settings" }).click(); await page.locator("[data-open-account]").click(); await page.locator("[data-account-dialog]").waitFor(); };
  await page.goto(BASE);
  await openAccount();
  const dlg = page.locator("[data-account-dialog]");
  await dlg.getByRole("button", { name: "Create an account" }).click();
  await dlg.locator("[data-account-email]").fill(email);
  await dlg.locator("[data-account-password]").fill(PW);
  await dlg.locator("[data-account-submit]").click();
  await dlg.locator("[data-account-email-shown]").waitFor();
  check("sign-up sends a confirmation email", await page.waitForFunction(() => true).then(() => mails().length === 1));
  check("the dialog says the address is not confirmed", /not confirmed/i.test(await dlg.locator("[data-email-state]").textContent()));
  const verifyUrl = link(mails()[0], "verify");
  const p2 = await ctx.newPage();
  await p2.goto(verifyUrl.replace(/^https?:\/\/[^/]+/, BASE));
  await p2.locator("[data-account-dialog]").waitFor();
  await p2.locator("[data-email-state]").getByText(/^Email address confirmed/).waitFor();
  check("the emailed link confirms the address and opens the dialog", /Email address confirmed/.test(await p2.locator("[data-email-state]").textContent()));
  check("the token is removed from the address bar", !(await p2.evaluate(() => location.hash)));
  const reuse = await p2.evaluate(async (t) => (await fetch("/api/auth/verify/confirm", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: t }) })).status, verifyUrl.split("#verify=")[1]);
  check("the same link cannot be used twice", reuse === 400);
  await p2.close();

  // password reset from a signed-out browser
  const ctx2 = await browser.newContext();
  const p3 = await ctx2.newPage();
  await p3.goto(BASE);
  await p3.getByRole("button", { name: "Settings" }).click(); await p3.locator("[data-open-account]").click();
  const d3 = p3.locator("[data-account-dialog]");
  await d3.locator("[data-forgot]").click();
  await d3.locator("[data-account-email]").fill(email);
  await d3.locator("[data-account-submit]").click();
  await d3.locator("[data-account-status]").getByText("reset link", { exact: false }).waitFor();
  check("asking for a reset sends one email", mails().length === 2 && /reset/i.test(mails()[1].subject));
  const resetUrl = link(mails()[1], "reset").replace(/^https?:\/\/[^/]+/, BASE);
  await p3.goto(resetUrl);
  await p3.locator("[data-reset-form]").waitFor();
  await p3.locator("[data-reset-password]").fill("short");
  await p3.locator("[data-reset-submit]").click().catch(() => {});
  await p3.locator("[data-reset-password]").fill(NEW);
  await p3.locator("[data-reset-submit]").click();
  await p3.locator("[data-account-status]").getByText("password was changed", { exact: false }).waitFor();
  check("the new password is accepted and a notice email is sent", mails().some((m) => /password was changed/i.test(m.subject)));
  // the first browser's session was ended everywhere
  const me = await page.evaluate(async () => (await (await fetch("/api/auth/me")).json()).account);
  check("the other signed-in browser was signed out", me === null);
  const okNew = await p3.evaluate(async ([e, pw]) => (await fetch("/api/auth/signin", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: e, password: pw }) })).status, [email, NEW]);
  const okOld = await p3.evaluate(async ([e, pw]) => (await fetch("/api/auth/signin", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: e, password: pw }) })).status, [email, PW]);
  check("the new password signs in and the old one does not", okNew === 200 && okOld === 401);
  const again = await p3.evaluate(async (t) => (await fetch("/api/auth/reset/confirm", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: t, password: "yet another password" }) })).status, resetUrl.split("#reset=")[1]);
  check("the reset link cannot be used twice", again === 400);
  check("no page errors", errors.length === 0, errors.join(" | "));
} finally { await browser.close(); }
summary();
