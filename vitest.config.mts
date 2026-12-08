import { defineConfig } from "vitest/config";

// Unit tests cover the pure data layer in lib/. They need no DOM, so the plain Node environment is used.
// End-to-end interaction tests run separately with Playwright.
export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
  },
});
