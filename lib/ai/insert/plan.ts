import type { StoredCitation, StoredMessage, StoredSection } from "../conversation";

/**
 * Turns a finished answer or synthesis into editor content (M4-E, E1). Pure: no editor, no storage.
 *
 *  - Every citation whose `ref.sourceId` resolves to a live source becomes a real citation node for that source (E1-AC1).
 *    Citations of the same position are merged into one node with several ids. The page of a PDF passage becomes the locator.
 *  - A citation without a source id (the user's own draft or selection) or whose source no longer exists is written as plain
 *    text with a visible note, never as a citation node that points nowhere.
 *  - All inserted text, headings and citations carry the AI-assisted mark so they can be found and removed later (E1-AC3).
 */

export const AI_MARK = "aiAssisted";

export interface PlanNode {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  content?: PlanNode[];
  marks?: { type: string }[];
}

export interface InsertPlan {
  content: PlanNode[];
  /** Citation nodes created (one per position, however many sources it lists). */
  linked: number;
  /** Citations written as plain text because they have no live source. */
  unlinked: number;
}

type Msg = Pick<StoredMessage, "text" | "citations" | "sections">;
const marks = [{ type: AI_MARK }];
const text = (t: string): PlanNode => ({ type: "text", text: t, marks });

/** Block ranges of the message: one per section (heading first), else one per blank-line-separated paragraph. */
function blocks(m: Msg): { heading?: StoredSection; from: number; to: number }[] {
  const out: { heading?: StoredSection; from: number; to: number }[] = [];
  const sections = m.sections ?? [];
  const bodies: { heading?: StoredSection; from: number; to: number }[] = [];
  if (sections.length === 0) bodies.push({ from: 0, to: m.text.length });
  else {
    if (sections[0].at > 0) bodies.push({ from: 0, to: sections[0].at });
    sections.forEach((s, i) => bodies.push({ heading: s, from: s.at, to: sections[i + 1]?.at ?? m.text.length }));
  }
  for (const b of bodies) {
    if (b.heading) out.push({ heading: b.heading, from: b.from, to: b.from });
    const re = /[^\n]+/g;
    const slice = m.text.slice(b.from, b.to);
    for (const mt of slice.matchAll(re)) if (mt[0].trim()) out.push({ from: b.from + mt.index!, to: b.from + mt.index! + mt[0].length });
  }
  return out;
}

export function planInsertion(m: Msg, resolves: (sourceId: string) => boolean): InsertPlan {
  let linked = 0;
  let unlinked = 0;
  const content: PlanNode[] = [];
  for (const b of blocks(m)) {
    if (b.heading) {
      content.push({ type: "heading", attrs: { level: 3 }, content: [text(b.heading.title)] });
      continue;
    }
    // Citations at offsets within this block, grouped by position. An offset at the end belongs to the block it closes.
    const cits = m.citations.filter((c) => c.at > b.from && c.at <= b.to);
    const byAt = new Map<number, StoredCitation[]>();
    for (const c of cits) byAt.set(c.at, [...(byAt.get(c.at) ?? []), c]);
    const inline: PlanNode[] = [];
    let cursor = b.from;
    let pendingTrim = false;
    const push = (raw: string) => {
      let t = raw;
      if (pendingTrim) t = t.replace(/^\s+(?=[.,;:!?)])/, "");
      pendingTrim = false;
      if (t) inline.push(text(t));
    };
    for (const at of [...byAt.keys()].sort((a, c) => a - c)) {
      push(m.text.slice(cursor, at).replace(/\s+$/, ""));
      cursor = at;
      const group = byAt.get(at)!;
      const ids = [...new Set(group.map((c) => c.ref.sourceId).filter((id): id is string => !!id && resolves(id)))];
      const locators: Record<string, string> = {};
      for (const c of group) if (c.ref.sourceId && ids.includes(c.ref.sourceId) && c.ref.page !== undefined && !(c.ref.sourceId in locators)) locators[c.ref.sourceId] = String(c.ref.page);
      if (ids.length > 0) {
        inline.push({ type: "citation", attrs: { ids, locators, mode: "parenthetical", label: null }, marks });
        linked++;
      }
      const rest = [...new Set(group.filter((c) => !c.ref.sourceId || !ids.includes(c.ref.sourceId)).map((c) => c.label))];
      if (rest.length > 0) {
        inline.push(text(` (${rest.join("; ")}: not linked to a source)`));
        unlinked += rest.length;
      }
      pendingTrim = true;
    }
    push(m.text.slice(cursor, b.to));
    if (inline.length > 0) content.push({ type: "paragraph", content: inline });
  }
  return { content, linked, unlinked };
}
