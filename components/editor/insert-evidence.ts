import type { Editor } from "@tiptap/react";
import { needsLeadingSpace, needsTrailingSpace } from "@/lib/citation-model";
import { planInsertion } from "@/lib/evidence";
import type { Evidence } from "@/lib/types";

type Node = { type: string; text?: string; attrs?: Record<string, unknown>; content?: Node[] };

/** Plain text lines as inline nodes: text, with a hard break between lines. */
function lineNodes(lines: string[]): Node[] {
  return lines.flatMap((line, i) => [...(i > 0 ? [{ type: "hardBreak" }] : []), ...(line ? [{ type: "text", text: line }] : [])]);
}

function citationNode(e: Pick<Evidence, "sourceId" | "pages">): Node {
  const pages = e.pages?.trim();
  return { type: "citation", attrs: { ids: [e.sourceId], locators: pages ? { [e.sourceId]: pages } : {}, mode: "parenthetical", label: null } };
}

/**
 * Inserts evidence text at the cursor. By default NO citation is created: evidence is not a citation.
 * With `withCitation` an ordinary linked citation to the evidence's source is added after the text,
 * carrying the evidence's pages as its locator. The caller has already checked the source can be cited.
 *
 * Inline text goes after any selection (the selection is never overwritten) and the cursor ends
 * after it, so typing carries on. A long quotation becomes a block quotation after the current
 * block, and the cursor stays exactly where it was.
 */
export function insertEvidence(editor: Editor, evidence: Pick<Evidence, "type" | "excerpt" | "sourceId" | "pages">, opts: { withCitation?: boolean } = {}): void {
  const plan = planInsertion(evidence);
  const { doc, selection } = editor.state;

  if (plan.kind === "block") {
    const $to = selection.$to;
    // Top-level position just after the block holding the cursor.
    const at = $to.depth >= 1 ? $to.after(1) : doc.content.size;
    const paragraphs: Node[] = plan.lines.map((line) => ({ type: "paragraph", content: line ? [{ type: "text", text: line }] : [] }));
    if (opts.withCitation) {
      const last = paragraphs[paragraphs.length - 1];
      last.content = [...(last.content ?? []), { type: "text", text: " " }, citationNode(evidence)];
    }
    // focus() hands the keyboard back to the editor without moving the cursor, so typing carries on where it was.
    editor.chain().focus().insertContentAt(at, { type: "blockquote", content: paragraphs }, { updateSelection: false }).run();
    return;
  }

  const to = selection.to;
  const $to = doc.resolve(to);
  const prev = doc.textBetween(Math.max($to.start(), to - 1), to, "", "￼");
  const next = doc.textBetween(to, Math.min($to.end(), to + 1), "", "￼");
  const content: Node[] = [
    ...(needsLeadingSpace(prev) ? [{ type: "text", text: " " }] : []),
    ...lineNodes(plan.lines),
    ...(opts.withCitation ? [{ type: "text", text: " " }, citationNode(evidence)] : []),
    // A trailing space only when a word follows; punctuation and spaces already read correctly.
    ...(next !== "" && needsTrailingSpace(next, "narrative") ? [{ type: "text", text: " " }] : []),
  ];
  editor.chain().focus().insertContentAt(to, content).run();
}
