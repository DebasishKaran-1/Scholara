import { describe, expect, it } from "vitest";
import { decodeEntities, documentParagraphs, documentPlainText } from "../lib/ai/document-text";
import type { Source } from "../lib/types";
import { cite, src } from "./helpers";

const lib: Source[] = [src("S1", { authors: [{ given: "Ada", family: "Lovelace" }], year: 2020 }), src("S2", { authors: [{ family: "Turing" }], year: 1950, deletedAt: 5 })];
const lookup = (id: string) => lib.find((s) => s.id === id);

describe("documentParagraphs", () => {
  it("splits blocks, keeps headings and attaches each paragraph to its heading", () => {
    const html = "<h1>Intro</h1><p>First   para.</p><h2>Methods</h2><p>Second<br>line</p><ul><li><p>Item one</p></li><li><p>Item two</p></li></ul><blockquote><p>Quoted</p></blockquote>";
    expect(documentParagraphs(html, lookup)).toEqual([
      { text: "Intro", isHeading: true },
      { text: "First para.", heading: "Intro" },
      { text: "Methods", isHeading: true },
      { text: "Second line", heading: "Methods" },
      { text: "Item one", heading: "Methods" },
      { text: "Item two", heading: "Methods" },
      { text: "Quoted", heading: "Methods" },
    ]);
  });

  it("writes citations out as rendered APA text from the live library, ignoring the cached span text", () => {
    const html = `<p>Claim ${cite("S1", "STALE LABEL")}.</p>`;
    expect(documentPlainText(html, lookup)).toBe("Claim (Lovelace, 2020).");
  });

  it("renders locators, narrative mode, multi-source, deleted and missing citations", () => {
    const loc = `<span data-citation="S1" data-locators='{"S1":"5"}'>x</span>`;
    const narr = `<span data-citation="S1" data-mode="narrative">x</span>`;
    const multi = `<span data-citation="S1 S2">x</span>`;
    const missing = `<span data-citation="NOPE">x</span>`;
    const text = documentPlainText(`<p>${loc} ${narr} ${multi} ${missing}</p>`, lookup);
    expect(text).toContain("(Lovelace, 2020, p. 5)");
    expect(text).toContain("Lovelace (2020)");
    expect(text).toContain("Turing");
    expect(text).toContain("missing source");
    expect(text).not.toContain("x x");
  });

  it("decodes entities and never leaks markup", () => {
    expect(documentPlainText("<p>a &amp; b &lt;tag&gt; &#8212; &#x2014; &nbsp;c</p><script>alert(1)</script>", lookup)).toBe("a & b <tag> — — c");
    expect(decodeEntities("&bogus; &#0;")).toBe("&bogus; &#0;");
  });

  it("handles empty and blank documents", () => {
    expect(documentParagraphs("", lookup)).toEqual([]);
    expect(documentParagraphs("<p></p><p>   </p>", lookup)).toEqual([]);
  });

  it("handles a very large document quickly", () => {
    const html = Array.from({ length: 5000 }, (_, i) => `<p>Paragraph ${i} ${cite("S1")} with some words.</p>`).join("");
    const t0 = performance.now();
    const paras = documentParagraphs(html, lookup);
    expect(paras).toHaveLength(5000);
    expect(performance.now() - t0).toBeLessThan(1000);
  });
});
