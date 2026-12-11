import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Vendored pdf.js worker and fonts, copied by scripts/sync-pdfjs-assets.mjs. Not our code.
    "public/pdfjs/**",
    // Local databases, logs and the generated Workers preview copy.
    ".local/**",
    ".open-next/**",
  ]),
]);

export default eslintConfig;
