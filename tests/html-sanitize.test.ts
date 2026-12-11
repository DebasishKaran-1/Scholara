import { describe, expect, it } from "vitest";
import { sanitizeHtml } from "../lib/server/html-sanitize";

/** Document HTML arriving at the server (roadmap 3.12). Editor output must pass unchanged; every script vector must not. */

describe("what the editor produces is unchanged", () => {
  const same = [
    "<h2>Introduction</h2><p>Plain <strong>bold</strong> <em>italic</em> <u>u</u> <s>s</s> <code>c</code></p>",
    '<p>Cited <span data-citation="S1 S2" data-locators="{&quot;S1&quot;:&quot;4&quot;}" data-mode="narrative" role="button">(Vaswani, 2017)</span>.</p>',
    '<p><span data-ai-assisted="1">AI text</span></p>',
    "<ul><li><p>one</p></li><li><p>two</p></li></ul><ol start=\"3\"><li><p>three</p></li></ol>",
    "<blockquote><p>quote</p></blockquote><pre><code>code</code></pre><hr><p>a<br>b</p>",
    "<p>1 &lt; 2 &amp; 3 &gt; 2</p>",
  ];
  for (const h of same) it(h.slice(0, 50), () => expect(sanitizeHtml(h)).toBe(h));
  it("keeps safe links and adds rel", () => {
    expect(sanitizeHtml('<p><a href="https://example.org/x?a=1&amp;b=2">x</a></p>')).toBe('<p><a href="https://example.org/x?a=1&amp;b=2" rel="noopener noreferrer nofollow">x</a></p>');
  });
});

describe("script vectors are removed", () => {
  const bad: [string, RegExp][] = [
    ["<script>alert(1)</script><p>x</p>", /script|alert/i],
    ["<p onclick=\"alert(1)\">x</p>", /onclick|alert/i],
    ['<img src=x onerror=alert(1)>', /img|onerror|alert/i],
    ['<a href="javascript:alert(1)">x</a>', /javascript/i],
    ['<a href="  JaVaScRiPt:alert(1)">x</a>', /javascript/i],
    ['<a href="&#106;avascript:alert(1)">x</a>', /javascript|&#106/i],
    ['<a href="java&#x09;script:alert(1)">x</a>', /script:/i],
    ['<a href="data:text/html,<script>alert(1)</script>">x</a>', /data:/i],
    ["<iframe src=\"https://evil\"></iframe><p>ok</p>", /iframe|evil/i],
    ["<style>body{display:none}</style><p>ok</p>", /style|display/i],
    ["<svg onload=alert(1)><circle/></svg>", /svg|onload|circle/i],
    ["<math><mi xlink:href=\"javascript:alert(1)\">x</mi></math>", /math|javascript/i],
    ["<object data=\"x\"></object><embed src=\"x\">", /object|embed/i],
    ["<p style=\"background:url(javascript:alert(1))\">x</p>", /style|javascript/i],
    ["<scr<script>ipt>alert(1)</scr</script>ipt>", /<script|alert\(1\)<\/script/i],
    ["<!--<script>alert(1)</script>--><p>ok</p>", /script|alert/i],
    ['<p title="x" class="y" id="z" data-x="1">k</p>', /title|class|id=|data-x/],
    ['<span data-citation="S1" onmouseover="alert(1)">c</span>', /onmouseover|alert/i],
    ['<form action="https://evil"><input name=x></form>', /form|input|evil/i],
  ];
  for (const [h, re] of bad) it(h.slice(0, 60), () => expect(sanitizeHtml(h)).not.toMatch(re));
  it("keeps the text around removed elements", () => {
    expect(sanitizeHtml("<p>before<script>x</script>after</p>")).toBe("<p>beforeafter</p>");
  });
  it("is idempotent", () => {
    for (const h of ["<p>a<script>x</script><b>b</b></p>", '<p><a href="https://a.b">x</a></p>', "<p>1 &lt; 2</p>"]) expect(sanitizeHtml(sanitizeHtml(h))).toBe(sanitizeHtml(h));
  });
});
