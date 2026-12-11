/**
 * Allow-list sanitiser for document HTML that arrives from a client (roadmap 3.12). A tokenizer, not a regular-expression filter:
 * it walks the markup, keeps only known tags and attributes, drops everything else including the content of script-like
 * elements, escapes text, and refuses unsafe URL schemes. The output is what the editor itself can produce, so a stored
 * document that came through the editor is unchanged by it.
 */

const VOID = new Set(["br", "hr"]);
const TAGS = new Set(["p", "h1", "h2", "h3", "ul", "ol", "li", "blockquote", "br", "hr", "strong", "b", "em", "i", "u", "s", "code", "pre", "a", "span", "mark", "sub", "sup"]);
const DROP_CONTENT = new Set(["script", "style", "iframe", "object", "embed", "template", "noscript", "svg", "math", "textarea", "title", "head"]);
const GLOBAL_ATTRS = new Set<string>();
const ATTRS: Record<string, Set<string>> = {
  a: new Set(["href", "title"]),
  span: new Set(["data-citation", "data-locators", "data-mode", "data-label", "data-ai-assisted", "role", "title"]),
  ol: new Set(["start"]),
};
const SAFE_URL = /^(https?:|mailto:|#|\/)/i;

const escapeText = (s: string) => s.replace(/&(?!(?:[a-z]+|#\d+|#x[0-9a-f]+);)/gi, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escapeAttr = (s: string) => s.replace(/&(?!(?:[a-z]+|#\d+|#x[0-9a-f]+);)/gi, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const decodeForCheck = (s: string) => s.replace(/&#x([0-9a-f]+);?/gi, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/&#(\d+);?/g, (_, d) => String.fromCharCode(Number(d))).replace(/&(tab|newline|colon);/gi, (_, n) => ({ tab: "\t", newline: "\n", colon: ":" })[n.toLowerCase() as "tab"]);

function parseAttrs(src: string): [string, string][] {
  const out: [string, string][] = [];
  const re = /([^\s"'<>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (const m of src.matchAll(re)) out.push([m[1].toLowerCase(), m[2] ?? m[3] ?? m[4] ?? ""]);
  return out;
}

export function sanitizeHtml(html: string): string {
  let out = "";
  let i = 0;
  let skipUntil: string | null = null;
  const n = html.length;
  while (i < n) {
    const lt = html.indexOf("<", i);
    if (lt === -1) {
      if (!skipUntil) out += escapeText(html.slice(i));
      break;
    }
    if (!skipUntil) out += escapeText(html.slice(i, lt));
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      i = end === -1 ? n : end + 3;
      continue;
    }
    const m = /^<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/.exec(html.slice(lt));
    if (!m) {
      // a lone "<" or a malformed tag: keep it as text
      if (!skipUntil) out += "&lt;";
      i = lt + 1;
      continue;
    }
    i = lt + m[0].length;
    const closing = m[1] === "/";
    const tag = m[2].toLowerCase();
    if (skipUntil) {
      if (closing && tag === skipUntil) skipUntil = null;
      continue;
    }
    if (DROP_CONTENT.has(tag)) {
      if (!closing && !m[3].trimEnd().endsWith("/")) skipUntil = tag;
      continue;
    }
    if (!TAGS.has(tag)) continue; // unknown tag: drop the tag, keep its text
    if (closing) {
      if (!VOID.has(tag)) out += `</${tag}>`;
      continue;
    }
    let attrs = "";
    for (const [name, value] of parseAttrs(m[3])) {
      if (!(ATTRS[tag]?.has(name) || GLOBAL_ATTRS.has(name))) continue;
      if (name === "href" && !SAFE_URL.test(decodeForCheck(value).replace(/[\u0000- ]/g, ""))) continue;
      attrs += ` ${name}="${escapeAttr(value)}"`;
    }
    if (tag === "a" && attrs.includes("href=")) attrs += ' rel="noopener noreferrer nofollow"';
    out += `<${tag}${attrs}>`;
  }
  return out;
}
