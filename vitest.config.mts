import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Unit tests cover the pure data layer in lib/. They need no DOM, so the plain Node environment is used.
// End-to-end interaction tests run separately with Playwright.
export default defineConfig({
  resolve: {
    // Server modules start with `import "server-only"`. Next.js handles that import at build time; tests replace it.
    alias: { "server-only": fileURLToPath(new URL("./tests/stubs/server-only.ts", import.meta.url)) },
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
  },
});
