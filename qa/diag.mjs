import { writeFileSync, mkdirSync } from "node:fs";

/**
 * Failure diagnostics for the browser suites. Attach once per page; call step() at stages that can
 * stall; call dump(err) from a catch block. A failure then reports what was happening (current step,
 * last check), what the page was doing (in-flight and failed requests, console and page errors, panel
 * and dialog state, viewport) and saves a screenshot and DOM snapshot, instead of just "TimeoutError".
 */
export function attachDiagnostics(page, suite, browserName) {
  const t0 = Date.now();
  const s = { step: "start", stepAt: t0, lastCheck: "(none yet)", console: [], pageErrors: [], failed: [], inflight: new Map(), history: [] };
  page.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") { s.console.push(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${m.type()}: ${m.text().slice(0, 240)}`); if (s.console.length > 40) s.console.shift(); } });
  page.on("pageerror", (e) => s.pageErrors.push(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${e.message.slice(0, 240)}`));
  page.on("request", (r) => s.inflight.set(r, { url: r.url().slice(0, 140), at: Date.now() }));
  page.on("requestfinished", (r) => s.inflight.delete(r));
  page.on("requestfailed", (r) => { s.inflight.delete(r); s.failed.push(`${r.method()} ${r.url().slice(0, 140)} :: ${r.failure()?.errorText}`); });

  return {
    step(name) {
      s.history.push(`${((Date.now() - t0) / 1000).toFixed(1)}s ${name}`);
      if (s.history.length > 25) s.history.shift();
      s.step = name; s.stepAt = Date.now();
    },
    checked(name) { s.lastCheck = name; },
    async dump(err) {
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const base = `diag/${browserName}-${suite}-${stamp}`;
      mkdirSync("diag", { recursive: true });
      const out = [];
      out.push(`==== FAILURE DIAGNOSTICS [${browserName}] ${suite} ====`);
      out.push(`elapsed: ${((Date.now() - t0) / 1000).toFixed(1)}s; in step "${s.step}" for ${((Date.now() - s.stepAt) / 1000).toFixed(1)}s`);
      out.push(`last passed/failed check: ${s.lastCheck}`);
      out.push(`error: ${err?.name}: ${String(err?.message).slice(0, 1500)}`);
      out.push(`recent steps:\n  ${s.history.join("\n  ")}`);
      try {
        const info = await page.evaluate(() => {
          const q = (sel) => document.querySelector(sel);
          const aside = q('aside[aria-label="Research assistant"]');
          const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; };
          return {
            url: location.href,
            viewport: { w: innerWidth, h: innerHeight },
            readyState: document.readyState,
            activeElement: document.activeElement ? (document.activeElement.getAttribute("aria-label") || document.activeElement.id || document.activeElement.tagName) : null,
            researchPanel: aside ? { inert: aside.hasAttribute("inert"), ariaHidden: aside.getAttribute("aria-hidden"), rect: rect(aside) } : "missing",
            headerToggle: (() => { const b = [...document.querySelectorAll("button")].find((x) => /research panel/.test(x.getAttribute("aria-label") || "")); return b ? { label: b.getAttribute("aria-label"), rect: rect(b) } : "missing"; })(),
            openDialogs: [...document.querySelectorAll('[role="dialog"],[role="alertdialog"]')].map((d) => d.getAttribute("aria-label") || d.getAttribute("aria-labelledby") || "dialog"),
            editorPresent: !!q(".ProseMirror"),
            storageBytes: (localStorage.getItem("scholara:v1") ?? "").length,
          };
        });
        out.push("page state: " + JSON.stringify(info));
      } catch (e) { out.push("page state: unavailable (" + String(e.message).slice(0, 120) + ")"); }
      const pending = [...s.inflight.values()].map((r) => `${r.url} (pending ${((Date.now() - r.at) / 1000).toFixed(1)}s)`);
      out.push(`pending requests (${pending.length}): ${pending.slice(0, 10).join(" | ") || "none"}`);
      out.push(`failed requests (${s.failed.length}): ${s.failed.slice(0, 10).join(" | ") || "none"}`);
      out.push(`page errors (${s.pageErrors.length}): ${s.pageErrors.slice(0, 10).join(" | ") || "none"}`);
      out.push(`console errors/warnings (last ${s.console.length}):\n  ${s.console.join("\n  ") || "none"}`);
      try { await page.screenshot({ path: base + ".png", timeout: 5000 }); out.push("screenshot: " + base + ".png"); } catch { out.push("screenshot: failed"); }
      try { writeFileSync(base + ".html", await page.content()); out.push("dom snapshot: " + base + ".html"); } catch { out.push("dom snapshot: failed"); }
      const text = out.join("\n");
      writeFileSync(base + ".txt", text + "\n" + (err?.stack ?? ""));
      console.error("\n" + text + "\n(full report: " + base + ".txt)\n");
    },
  };
}
