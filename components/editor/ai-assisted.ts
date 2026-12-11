import { Mark, mergeAttributes, type Editor } from "@tiptap/core";

/**
 * Marks text that came from the AI assistant (M4-E, E1). It is saved with the document as <span data-ai-assisted>, survives
 * reload, and can be listed and removed. Typing at its edge does not extend it, so the user's own words are never marked.
 */
export const AiAssisted = Mark.create({
  name: "aiAssisted",
  inclusive: false,
  excludes: "",
  parseHTML() {
    return [{ tag: "span[data-ai-assisted]" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["span", mergeAttributes(HTMLAttributes, { "data-ai-assisted": "1" }), 0];
  },
});

export interface AiPassage {
  from: number;
  to: number;
  /** Plain text of the passage (citations as their rendered text), shortened for a list. */
  text: string;
}

/** The AI-assisted passages of the document, in order. Adjacent marked ranges within one block are one passage. */
export function aiPassages(editor: Editor): AiPassage[] {
  const out: AiPassage[] = [];
  const type = editor.state.schema.marks.aiAssisted;
  if (!type) return out;
  editor.state.doc.descendants((node, pos) => {
    if (!node.isInline || !type.isInSet(node.marks)) return;
    const last = out.at(-1);
    const to = pos + node.nodeSize;
    const t = node.isText ? (node.text ?? "") : node.type.name === "citation" ? "(citation)" : "";
    if (last && last.to === pos) {
      last.to = to;
      last.text += t;
    } else out.push({ from: pos, to, text: t });
  });
  return out.map((p) => ({ ...p, text: p.text.length > 90 ? `${p.text.slice(0, 89)}…` : p.text }));
}

/** Removes the mark from the given ranges (all passages when none are given) in one undoable step. The text stays. */
export function clearAiAssisted(editor: Editor, ranges?: readonly { from: number; to: number }[]): void {
  const list = ranges ?? aiPassages(editor);
  const type = editor.state.schema.marks.aiAssisted;
  if (!type || list.length === 0) return;
  const tr = editor.state.tr;
  for (const r of list) tr.removeMark(r.from, r.to, type);
  editor.view.dispatch(tr);
}

/** Inserts planned content after the block holding the cursor, as a single undo step. Nothing else in the document changes. */
export function insertAiContent(editor: Editor, content: object[]): void {
  if (content.length === 0) return;
  const { doc, selection } = editor.state;
  const $to = selection.$to;
  const at = $to.depth >= 1 ? $to.after(1) : doc.content.size;
  editor.chain().focus().insertContentAt(at, content, { updateSelection: true }).run();
}
