import type { StoredMessage } from "./conversation";
import type { HistoryTurn } from "./types";

/**
 * Conversation history for the next question (M4-B plan §5).
 *
 * - Earlier turns are sent as history, never as passages, so they can never be cited or count as evidence.
 * - An answer's citations are written out as their labels, e.g. "(Vaswani et al. (2017), PDF page 4)". [P#] markers are
 *   per request; a stale one would be rejected by the server, so none is ever sent again.
 * - A question is sent only together with its answer. Failed answers and Scholara's own local messages (B-D3) are left
 *   out with their question. Stopped or incomplete answers are kept and marked.
 * - Trimming to the history budget happens in packContext (newest first).
 */

const MARKER = /\[P\d{1,4}\]/g;

/** The answer text with each citation written out as its label at the cited position. */
export function answerWithLabels(m: Pick<StoredMessage, "text" | "citations">): string {
  const byAt = new Map<number, string[]>();
  for (const c of m.citations) {
    const at = Math.max(0, Math.min(m.text.length, c.at));
    const labels = byAt.get(at) ?? [];
    if (!labels.includes(c.label)) labels.push(c.label);
    byAt.set(at, labels);
  }
  let out = m.text;
  for (const at of [...byAt.keys()].sort((a, b) => b - a)) out = `${out.slice(0, at)} (${byAt.get(at)!.join("; ")})${out.slice(at)}`;
  return out.replace(MARKER, "").trim();
}

const usable = (a: StoredMessage | undefined): a is StoredMessage =>
  !!a && a.role === "assistant" && a.origin !== "local" && a.status !== "error" && a.text.trim().length > 0;

export function historyFor(messages: readonly StoredMessage[]): HistoryTurn[] {
  const out: HistoryTurn[] = [];
  for (let i = 0; i < messages.length; i++) {
    const q = messages[i];
    if (q.role !== "user") continue;
    const a = messages[i + 1];
    if (!usable(a)) continue;
    const answer = answerWithLabels(a) + (a.status === "complete" ? "" : " (answer incomplete)");
    out.push({ role: "user", text: q.text }, { role: "assistant", text: answer });
    i++;
  }
  return out;
}

/** The most recent question in the conversation, for follow-up retrieval. */
export const previousQuestion = (messages: readonly StoredMessage[]): string | undefined => [...messages].reverse().find((m) => m.role === "user")?.text;
