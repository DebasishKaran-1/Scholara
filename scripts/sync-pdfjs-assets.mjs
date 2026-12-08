// Copies the files pdf.js loads at run time (its worker and the standard fonts) from node_modules into public/pdfjs, so the
// browser can fetch them from the app's own origin. Runs after `npm install`. The worker must match the installed pdf.js
// version exactly, so a VERSION file is written next to them and checked by the unit tests.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = join(root, "node_modules", "pdfjs-dist");
const out = join(root, "public", "pdfjs");
try {
  const { version } = JSON.parse(readFileSync(join(pkg, "package.json"), "utf8"));
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  // The legacy build, because the modern one needs JavaScript features (Map.prototype.getOrInsertComputed) that current Chrome and Safari lack.
  cpSync(join(pkg, "legacy", "build", "pdf.worker.min.mjs"), join(out, "pdf.worker.min.mjs"));
  cpSync(join(pkg, "standard_fonts"), join(out, "standard_fonts"), { recursive: true });
  writeFileSync(join(out, "VERSION"), `${version}\n`);
  console.log(`pdf.js ${version}: worker and standard fonts copied to public/pdfjs`);
} catch (err) {
  console.warn("pdf.js assets were not copied (is pdfjs-dist installed?):", err instanceof Error ? err.message : err);
}
