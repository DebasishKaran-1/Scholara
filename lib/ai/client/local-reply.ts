import type { ContextReport } from "../conversation";

/**
 * The message Scholara shows itself when a question has nothing to be answered from (decision B-D3): no passages and
 * no earlier conversation. Groq is not called, so no free-tier quota is used.
 *
 * It is not an AI answer and never reads like one: it states that the question was not sent, gives only the factual
 * reasons taken from the context report (counts, never content), and says what the user can do. It never mentions a
 * finding, a source's content or a reference.
 */

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function localReplyReasons(r: ContextReport): string[] {
  const out: string[] = [];
  if (!r.documentId) out.push("No document is open.");
  else if (r.emptyDocument) out.push("This document is empty.");
  const s = r.skipped;
  if (s.outsideProject.sources > 0)
    out.push(`${plural(s.outsideProject.sources, "library source is", "library sources are")} not attached to or cited in this project's documents, so ${s.outsideProject.sources === 1 ? "it was" : "they were"} not searched.`);
  if (s.pdfsWithoutText > 0) out.push(`${plural(s.pdfsWithoutText, "PDF has", "PDFs have")} no extracted text yet.`);
  if (s.pdfsNotSearched > 0) out.push(`${plural(s.pdfsNotSearched, "PDF was", "PDFs were")} not searched because the PDF library is ${r.pdfLibrary === "loading" ? "still loading" : "unavailable"}.`);
  if (s.deletedSources > 0) out.push(`${plural(s.deletedSources, "deleted source was", "deleted sources were")} left out.`);
  if (s.evidenceOfMissingSources > 0) out.push(`${plural(s.evidenceOfMissingSources, "evidence record belongs", "evidence records belong")} to a deleted or missing source and ${s.evidenceOfMissingSources === 1 ? "was" : "were"} left out.`);
  return out;
}

export const LOCAL_REPLY_INTRO = "Scholara did not send this question to the AI: nothing in this project's documents, sources, evidence or PDFs matched it, and there is no earlier conversation to continue.";
export const LOCAL_REPLY_HINT = "Attach sources to a document in this project, add evidence, or write in the document, then ask again.";

export function localReplyText(r: ContextReport): string {
  const reasons = localReplyReasons(r);
  return [LOCAL_REPLY_INTRO, ...reasons, LOCAL_REPLY_HINT].join("\n");
}
