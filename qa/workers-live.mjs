// Drives the deployed Worker's auth + persistence flow over HTTP (client-mode key derivation), printing statuses only.
// Usage: BASE=https://<name>.workers.dev node --experimental-strip-types qa/workers-live.mjs
import { deriveClientKey, CLIENT_KDF } from "../lib/store/client-kdf.ts";
const BASE = process.env.BASE; if (!BASE) throw new Error("set BASE");
const email = `live-${Date.now()}@example.com`, pw = "a long enough password", ip = () => `203.0.113.${Math.floor(Math.random() * 250) + 1}`;
let cookie = ""; const out = []; const check = (n, ok, d = "") => { out.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${n}${d ? " :: " + d : ""}`); };
async function call(path, method = "GET", body, extraHeaders = {}) {
  const t = Date.now();
  const r = await fetch(BASE + path, { method, headers: { "content-type": "application/json", origin: BASE, cookie, ...extraHeaders }, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get("set-cookie"); if (sc) cookie = sc.split(";")[0];
  let j = null; try { j = await r.json(); } catch {}
  return { s: r.status, j, ms: Date.now() - t };
}
const creds = async (e, p) => ({ email: e, password: await deriveClientKey(e, p), kdf: CLIENT_KDF });
const me = await call("/api/auth/me"); check("server is in client mode", me.j?.authMode === "client" && me.j?.backend === true);
const su = await call("/api/auth/signup", "POST", await creds(email, pw)); check("registration succeeds", su.s === 200 || su.s === 201, `status ${su.s} ${su.ms}ms`);
const raw = await call("/api/auth/signin", "POST", { email, password: pw }); check("raw password (no client key) is rejected", raw.s >= 400 && raw.s < 500, `status ${raw.s}`);
cookie = "";
const bad = await call("/api/auth/signin", "POST", await creds(email, "wrong password here")); check("wrong password is rejected (401)", bad.s === 401, `status ${bad.s}`);
const dup = await call("/api/auth/signup", "POST", await creds(email, pw)); check("duplicate registration is rejected", dup.s === 409 || dup.s === 400, `status ${dup.s}`);
const lat = [];
for (let i = 0; i < 6; i++) { const si = await call("/api/auth/signin", "POST", await creds(email, pw)); lat.push(si.ms); if (i === 0) check("sign-in with the right password succeeds", si.s === 200, `status ${si.s}`); if (si.s !== 200) check(`sign-in #${i + 1}`, false, `status ${si.s}`); }
console.log("sign-in wall ms:", lat.join(","));
const me2 = await call("/api/auth/me"); check("session is recognised", me2.j?.account?.email === email);
// persistence is covered by e2e24-sync (run with BASE set to the same URL)
const ai = await call("/api/ai/status"); check("AI status available (Groq key reached the Worker)", ai.j?.available === true && ai.j?.provider === "groq");
const out2 = await call("/api/auth/signout", "POST"); cookie = "";
const gone = await call("/api/sync/pull"); check("after sign-out, data is not readable", gone.s === 401, `status ${gone.s}`);
const si2 = await call("/api/auth/signin", "POST", await creds(email, pw)); void si2;
const del = await call("/api/account/delete", "POST", await creds(email, pw)); check("account deletion works", del.s === 200, `status ${del.s}`);
console.log(`\nworkers live: ${out.filter(Boolean).length}/${out.length} passed`); process.exit(out.every(Boolean) ? 0 : 1);
