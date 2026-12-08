import { normaliseMode, parseCitationIds, parseLocators } from "../citation-model";
import { renderCitation, type SourceLookup } from "../citation-style";

/**
 * Turns the editor's saved HTML into plain-text paragraphs for the AI context. Pure string work, no DOM, so it runs the
 * same in the browser, on the server and in tests.
 *
 * - Block elements (paragraphs, headings, list items, quotes, code) each become one paragraph; empty ones are dropped.
 * - A citation node is written out as its rendered APA text, e.g. "(Lovelace, 2020, p. 5)", from the live library, so the
 *   model sees what the reader sees. A citation of a missing source becomes "(missing source)". Its display text
 *   inside the span (a cache) is ignored.
 * - Each paragraph remembers the nearest heading above it, so retrieval can show where it came from.
 */

export interface DocParagraph {
  text: string;
  /** The heading this paragraph sits under, if any. Headings themselves have `isHeading`. */
  heading?: string;
  isHeading?: boolean;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

const attr = (tag: string, name: string): string | null => {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i"));
  return m ? decodeEntities(m[1] ?? m[2] ?? "") : null;
};

/** Replaces each citation span (start tag, cached text, end tag) with its rendered text. Citation spans do not nest. */
function writeOutCitations(html: string, lookup: SourceLookup): string {
  return html.replace(/<span\b([^>]*?\sdata-citation\s*=[^>]*)>([\s\S]*?)<\/span>/gi, (_m, attrs: string) => {
    const tag = ` ${attrs}`;
    const ids = parseCitationIds(attr(tag, "data-citation"));
    const r = renderCitation({ ids, locators: parseLocators(attr(tag, "data-locators")), mode: normaliseMode(attr(tag, "data-mode")), label: attr(tag, "data-label") }, lookup);
    // Escape so the rendered text survives the tag stripping below unchanged.
    return r.text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  });
}

const BLOCK = /<(\/?)(p|h[1-6]|li|blockquote|pre|div|ul|ol|table|tr|td|th)\b[^>]*>|<br\s*\/?>/gi;

export function documentParagraphs(html: string, lookup: SourceLookup): DocParagraph[] {
  if (!html) return [];
  const withCitations = writeOutCitations(html.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ""), lookup);
  const out: DocParagraph[] = [];
  let heading: string | undefined;
  let buf = "";
  let headingLevel = false;
  const flush = () => {
    const text = decodeEntities(buf.replace(/<[^>]*>/g, "")).replace(/\s+/g, " ").trim();
    buf = "";
    if (!text) return;
    if (headingLevel) {
      heading = text;
      out.push({ text, isHeading: true });
    } else out.push(heading ? { text, heading } : { text });
  };
  let last = 0;
  for (const m of withCitations.matchAll(BLOCK)) {
    buf += withCitations.slice(last, m.index);
    last = m.index! + m[0].length;
    if (/^<br/i.test(m[0])) {
      buf += " ";
      continue;
    }
    // Every block boundary ends the current paragraph. A list item's inner <p> just produces one empty flush.
    flush();
    headingLevel = m[1] !== "/" && /^h[1-6]$/i.test(m[2]);
  }
  buf += withCitations.slice(last);
  flush();
  return out;
}

/** Plain text of the whole document, one paragraph per line. */
export const documentPlainText = (html: string, lookup: SourceLookup): string =>
  documentParagraphs(html, lookup)
    .map((p) => p.text)
    .join("\n");
