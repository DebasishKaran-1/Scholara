import type { Editor } from "@tiptap/react";
import { needsLeadingSpace, needsTrailingSpace, type CitationMode } from "@/lib/citation-model";

/**
 * Inserts a citation at the cursor. A selection is kept: the citation goes after it, so selecting a
 * phrase and citing it never deletes the phrase. Spaces are added where the surrounding text needs
 * one, and the cursor ends up after the citation so typing carries on.
 */
export function insertCitation(editor: Editor, ids: string[], mode: CitationMode, locators: Record<string, string> = {}): void {
  if (ids.length === 0) return;
  const { doc, selection } = editor.state;
  const at = selection.to;
  const $at = doc.resolve(at);
  // "￼" stands in for an inline atom (another citation) so it counts as non-space text.
  const prev = doc.textBetween(Math.max($at.start(), at - 1), at, "", "￼");
  const next = doc.textBetween(at, Math.min($at.end(), at + 1), "", "￼");
  const content = [
    ...(needsLeadingSpace(prev) ? [{ type: "text", text: " " }] : []),
    { type: "citation", attrs: { ids, locators, mode, label: null } },
    ...(needsTrailingSpace(next, mode) ? [{ type: "text", text: " " }] : []),
  ];
  editor.chain().focus().insertContentAt(at, content).run();
}
