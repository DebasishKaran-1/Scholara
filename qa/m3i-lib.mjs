// Shared QA helpers: browser launch, seeding of localStorage + IndexedDB, and a check() recorder.
import { chromium, webkit } from "playwright-core";
import { textPdf } from "../tests/pdf-fixtures.ts";

export const BASE = process.env.BASE ?? "http://localhost:3000";
export const BROWSER = process.env.BROWSER ?? "chrome";

export async function launch() {
  return BROWSER === "webkit" ? webkit.launch() : chromium.launch({ channel: "chrome" });
}

export function recorder(suite) {
  const results = [];
  const check = (name, ok, detail = "") => {
    results.push({ name, ok: !!ok, detail });
    console.log(`${ok ? "PASS" : "FAIL"} [${BROWSER}] ${suite}: ${name}${!ok && detail ? ` — ${detail}` : ""}`);
  };
  const summary = () => {
    const failed = results.filter((r) => !r.ok);
    console.log(`\n${suite} [${BROWSER}]: ${results.length - failed.length}/${results.length} passed`);
    return failed.length;
  };
  return { check, summary, results };
}

export const T0 = Date.UTC(2026, 0, 1);
export const pdfBytes = (pages) => Array.from(textPdf(pages));

/** Fresh context with seeded data. `pdfs`: [{ id, sourceId, filename, pages: string[][], status, storeText }] */
export async function seededPage(browser, { state, pdfs = [], viewport = { width: 1440, height: 900 }, noIndexedDb = false }) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
  // Same origin, without the app running, so the seed is written before the app opens its stores.
  await page.goto(`${BASE}/__qa_seed__`);
  await page.evaluate(async ({ state, pdfs }) => {
    localStorage.clear();
    localStorage.setItem("scholara:v1", JSON.stringify(state));
    await new Promise((res, rej) => { const r = indexedDB.deleteDatabase("scholara-files"); r.onsuccess = res; r.onerror = rej; r.onblocked = res; });
    const db = await new Promise((res, rej) => {
      const r = indexedDB.open("scholara-files", 1);
      r.onupgradeneeded = () => { r.result.createObjectStore("files", { keyPath: "id" }); r.result.createObjectStore("bytes"); r.result.createObjectStore("text"); };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    const tx = db.transaction(["files", "bytes", "text"], "readwrite");
    for (const p of pdfs) {
      const bytes = new Uint8Array(p.bytes).buffer;
      tx.objectStore("files").put({ id: p.id, sourceId: p.sourceId, filename: p.filename, size: bytes.byteLength, hash: p.hash ?? p.id, pageCount: p.pages.length, importedAt: 1, extraction: { status: p.status ?? "done", updatedAt: 1, ...(p.status === "failed" ? { error: "Seeded as failed." } : { pagesWithText: p.pages.length }) } });
      tx.objectStore("bytes").put(bytes, p.id);
      if ((p.status ?? "done") === "done" && !p.noText) tx.objectStore("text").put(p.pages.map((lines) => lines.join("\n")), p.id);
    }
    await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = rej; });
    db.close();
  }, { state, pdfs: pdfs.map((p) => ({ ...p, bytes: pdfBytes(p.pages) })) });
  errors.length = 0; // the seed page is a 404 on purpose
  // Simulates a browser where IndexedDB cannot be used (private modes, blocked storage).
  if (noIndexedDb) await page.addInitScript(() => Object.defineProperty(window, "indexedDB", { get: () => undefined }));
  await page.goto(BASE);
  await page.waitForSelector('[aria-label="Document editor"]', { timeout: 20000 });
  return { context, page, errors };
}

export const src = (id, over = {}) => ({ id, type: "journal-article", title: `Title ${id}`, authors: [{ given: "Ada", family: "Lovelace" }], year: 2018, createdAt: T0, updatedAt: T0, ...over });
export const ev = (id, over = {}) => ({ id, sourceId: "S-sleep", type: "quotation", excerpt: "", notes: "", tags: [], origin: "manual", createdAt: T0, updatedAt: T0, ...over });
export const baseState = (sources, evidence) => ({
  version: 5,
  projects: [{ id: "p1", name: "Thesis", documents: [{ id: "d1", projectId: "p1", title: "Chapter one", content: "<p>Draft text.</p>", createdAt: T0, updatedAt: T0 }] }],
  sources,
  attachments: [],
  evidence,
  evidenceLinks: [],
  activeDocId: "d1",
  activeProjectId: "p1",
});

/** Makes sure the right panel is shown and the given tab is selected. */
export async function openTab(page, name) {
  const show = page.getByRole("button", { name: "Show research panel" });
  if (await show.count()) await show.click();
  await page.locator(`#tab-${name}`).click();
}

/**
 * POSTs credentials to an auth route from inside the page, in whichever mode the server runs: the plain password, or (when the server
 * says authMode is "client") the same PBKDF2 stretch the app uses (lib/store/client-kdf.ts). Returns the HTTP status.
 */
export async function postCreds(page, path, email, password, extra = {}) {
  return page.evaluate(async ([path, email, password, extra]) => {
    const me = await (await fetch("/api/auth/me")).json();
    let body = { email, password, ...extra };
    if (me.authMode === "client") {
      const enc = new TextEncoder();
      const base = await crypto.subtle.importKey("raw", enc.encode(password.normalize("NFKC")), "PBKDF2", false, ["deriveBits"]);
      const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", iterations: 1000000, salt: enc.encode(`scholara/auth/v1/${email.trim().toLowerCase()}`) }, base, 256);
      let b = ""; for (const x of new Uint8Array(bits)) b += String.fromCharCode(x);
      body = { email, password: btoa(b).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""), kdf: "pbkdf2-sha256:1000000", ...extra };
    }
    return (await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).status;
  }, [path, email, password, extra]);
}
