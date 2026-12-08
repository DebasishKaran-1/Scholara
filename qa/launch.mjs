import { chromium, firefox, webkit } from "playwright-core";
export const BROWSER = process.env.BROWSER ?? "chrome";
export async function launch(viewport = { width: 1600, height: 950 }) {
  const browser = BROWSER === "firefox" ? await firefox.launch({ headless: true })
    : BROWSER === "webkit" ? await webkit.launch({ headless: true })
    : await chromium.launch({ channel: "chrome", headless: true });
  const ctx = await browser.newContext({ viewport });
  if (BROWSER === "chrome") await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: "http://localhost:3000" });
  return { browser, ctx, page: await ctx.newPage(), name: BROWSER };
}
export const MOD = process.platform === "darwin" ? "Meta" : "Control";
