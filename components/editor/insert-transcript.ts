import type { Editor } from "@tiptap/react";
import { needsLeadingSpace } from "@/lib/citation-model";

/** Mirrors needsLeadingSpace's rule but for what follows the insertion point, for a trailing space instead. */
const needsTrailingSpace = (nextChar: string): boolean => nextChar !== "" && !/[\s.,;:!?)\]]/.test(nextChar);

/**
 * Inserts a dictated transcript at the cursor, replacing any current selection — the same as typing over it. A
 * space is added on either side when the surrounding text needs one (dictation can start or end mid-sentence, even
 * mid-word, wherever the cursor happens to be), and the cursor ends up after the transcript so typing, or dictating
 * again, continues naturally.
 */
export function insertTranscript(editor: Editor, text: string): void {
  const trimmed = text.trim();
  if (!trimmed) return;
  const { doc, selection } = editor.state;
  const { from, to } = selection;
  const $from = doc.resolve(from);
  const $to = doc.resolve(to);
  // "￼" stands in for an inline atom (e.g. a citation) so it counts as non-space text.
  const prev = doc.textBetween(Math.max($from.start(), from - 1), from, "", "￼");
  const next = doc.textBetween(to, Math.min($to.end(), to + 1), "", "￼");
  const content = (needsLeadingSpace(prev) ? " " : "") + trimmed + (needsTrailingSpace(next) ? " " : "");
  editor.chain().focus().insertContentAt({ from, to }, content).run();
}
