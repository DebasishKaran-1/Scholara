import type { StoredMessage } from "../conversation";
import { DISCLAIMER } from "../grounding/display";
import { DIFFERENCES_NOTE, statementSection, synthesisBanner, synthesisCounts } from "./structure";

/**
 * Plain-text export of ONE synthesis (decision D11, S-AC29). Pure. It is produced only when the user presses Copy or Download,
 * sends nothing anywhere and writes nothing into the document. It holds the sections, each statement with the labels of the
 * sources it cites, the list of cited sources, the banner and the M4-C disclaimer. It carries no claim-level words: there is
 * no "verified", "supported" or "correct" except inside the negated disclaimer.
 */

export const EXPORT_FILE_NAME = "scholara-synthesis.txt";

export function synthesisPlainText(message: Pick<StoredMessage, "text" | "citations" | "statements" | "sections" | "context" | "synthesis">): string {
  const counts = synthesisCounts(message);
  const lines: string[] = [synthesisBanner(counts.passages, counts.sources), ""];
  const labelOf = (marker: string) => message.citations.find((c) => c.marker === marker)?.label;
  const sections = message.sections ?? [];
  const body = (from: number, to: number): string[] => {
    const out: string[] = [];
    for (const st of [...(message.statements ?? [])].sort((a, b) => a.from - b.from)) {
      if (st.from < from || st.from >= to) continue;
      const text = message.text.slice(st.from, st.to).replace(/\s+/g, " ").trim();
      if (!text) continue;
      const labels = [...new Set(st.markers.map(labelOf).filter((x): x is string => !!x))];
      out.push(labels.length ? `${text} (${labels.join("; ")})` : text);
    }
    return out;
  };
  if (sections.length === 0) lines.push(...body(0, message.text.length + 1));
  else {
    const first = sections[0].at;
    if (first > 0) lines.push(...body(0, first), "");
    sections.forEach((s, i) => {
      const end = sections[i + 1]?.at ?? message.text.length + 1;
      lines.push(s.title);
      if (s.id === "differences") lines.push(DIFFERENCES_NOTE);
      lines.push(...body(s.at, end), "");
    });
  }
  const cited = new Map<string, string>();
  for (const c of message.citations) if (!cited.has(c.label)) cited.set(c.label, c.label);
  if (cited.size > 0) lines.push("Sources cited", ...[...cited.keys()].map((l) => `- ${l}`), "");
  lines.push(DISCLAIMER);
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
}

// Exported for the tests: the section lookup the export relies on is the shared one.
export { statementSection };
