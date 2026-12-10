"use client";
import Collapsible from "@/components/ui/Collapsible";
import type { ContextReport as Report, StoredPassage } from "@/lib/ai/conversation";
import { BUCKET, BUCKET_LABEL, CLASS_LABEL, defaultClass } from "@/lib/ai/grounding/class";
import { retrievalNoteText } from "@/lib/ai/prompt";
import type { PassageKind } from "@/lib/ai/types";
import { type ChatLibrary, type ChatNav, openRef, refState, STATE_NOTE } from "./citation-view";

/**
 * What was sent with a question (M4-B plan §7.3): every passage, grouped, with its label and the snapshot of the text
 * the AI received; the conversation history, separately; what was left out and why; and a clear notice when no
 * research matched.
 */

const GROUPS: { title: string; kinds: PassageKind[] }[] = [
  { title: "Your document", kinds: ["selection", "draft"] },
  { title: "Sources", kinds: ["source"] },
  { title: "Evidence", kinds: ["evidence"] },
  { title: "PDF pages", kinds: ["pdf"] },
  { title: "Your notes", kinds: ["note"] },
];

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function notIncluded(r: Report): string[] {
  const s = r.skipped;
  const out: string[] = [];
  if (r.omitted > 0) out.push(`${plural(r.omitted, "matching passage")} left out to stay within the free-tier budget`);
  if (r.selectionShortened) out.push("your selection was shortened to fit");
  if (s.outsideProject.sources + s.outsideProject.evidence + s.outsideProject.files > 0)
    out.push(`${plural(s.outsideProject.sources + s.outsideProject.evidence + s.outsideProject.files, "library record")} outside this project not searched`);
  if (s.pdfsWithoutText > 0) out.push(`${plural(s.pdfsWithoutText, "PDF")} without extracted text`);
  if (s.pdfsNotSearched > 0) out.push(`${plural(s.pdfsNotSearched, "PDF")} not searched (PDF library ${r.pdfLibrary === "loading" ? "loading" : "unavailable"})`);
  if (s.deletedSources > 0) out.push(`${plural(s.deletedSources, "deleted source")}`);
  if (s.evidenceOfMissingSources + s.pdfsOfDeletedSources > 0) out.push(`${plural(s.evidenceOfMissingSources + s.pdfsOfDeletedSources, "record")} of deleted or missing sources`);
  // Duplicates are not listed: their text was sent once, so nothing was left out (the count stays in the stored report).
  return out;
}

function PassageItem({ p, cited, lib, nav }: { p: StoredPassage; cited: boolean; lib: ChatLibrary; nav: ChatNav }) {
  const state = refState(p.ref, lib);
  return (
    <li>
      <button
        type="button"
        onClick={() => openRef(p.kind, p.ref, p.quote, lib, nav)}
        className="block w-full rounded-md border border-line bg-surface p-2 text-left hover:border-accent/50"
      >
        <span className="flex items-baseline justify-between gap-2 text-[11px]">
          <span className="min-w-0 truncate font-medium text-accent" title={p.label}>{p.label}</span>
          <span className="shrink-0 text-muted">{cited ? "cited" : "sent, not cited"}</span>
        </span>
        <span className="block text-[11px] text-muted" data-passage-class>
          {CLASS_LABEL[p.cls ?? defaultClass(p.kind)]} · {BUCKET_LABEL[BUCKET[p.cls ?? defaultClass(p.kind)]]}
        </span>
        {state !== "ok" && <span className="block text-[11px] text-amber-200">{STATE_NOTE[state]}</span>}
        <span className="mt-1 line-clamp-3 block text-xs italic leading-relaxed text-muted">{p.quote}</span>
      </button>
    </li>
  );
}

export default function ContextReport({ report, cited, usage, lib, nav }: { report: Report; cited: ReadonlySet<string>; usage?: { inputTokens: number; outputTokens: number; estimated: boolean }; lib: ChatLibrary; nav: ChatNav }) {
  const left = notIncluded(report);
  return (
    <Collapsible title="Research used" count={report.sent.length}>
      <div data-testid="context-report" className="space-y-2 text-[11px] leading-relaxed text-muted">
        {!report.researchMatched && (
          <p className="rounded-md border border-amber-400/40 bg-amber-400/5 px-2 py-1.5 text-amber-200">
            {report.sent.length > 0 ? "No sources, evidence or PDF pages matched this question. The answer could only use your own writing." : "No research was sent with this question."}
          </p>
        )}
        {GROUPS.map(({ title, kinds }) => {
          const items = report.sent.filter((p) => kinds.includes(p.kind));
          if (items.length === 0) return null;
          return (
            <section key={title} aria-label={title}>
              <h4 className="mb-1 font-medium text-fg">{title} ({items.length})</h4>
              <ul className="space-y-1.5">
                {items.map((p) => <PassageItem key={p.marker} p={p} cited={cited.has(p.marker)} lib={lib} nav={nav} />)}
              </ul>
            </section>
          );
        })}
        <p>
          <span className="font-medium text-fg">Conversation history:</span>{" "}
          {report.historyTurns > 0 ? `${plural(report.historyTurns, "earlier turn")} sent (not research, never cited)` : "none sent"}
        </p>
        {left.length > 0 && (
          <div>
            <p className="font-medium text-fg">Not included</p>
            <ul className="list-disc pl-4">
              {left.map((l) => <li key={l}>{l}</li>)}
            </ul>
          </div>
        )}
        {report.retrievalNote && retrievalNoteText(report.retrievalNote) && (
          <p data-retrieval-note>
            <span className="font-medium text-fg">Retrieval note sent to the AI:</span> {retrievalNoteText(report.retrievalNote)}
          </p>
        )}
        <p>
          {`≈ ${report.estimatedInputTokens.toLocaleString("en")} tokens sent (estimate)`}
          {usage && ` · ${usage.inputTokens.toLocaleString("en")} in / ${usage.outputTokens.toLocaleString("en")} out ${usage.estimated ? "(estimated)" : "(reported by the provider)"}`}
          {report.promptVersion !== undefined && ` · prompt version ${report.promptVersion}`}
        </p>
      </div>
    </Collapsible>
  );
}
