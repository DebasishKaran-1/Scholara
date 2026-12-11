"use client";
import { Copy, Download } from "lucide-react";
import { useState } from "react";
import Collapsible from "@/components/ui/Collapsible";
import type { StoredMessage, StoredSection } from "@/lib/ai/conversation";
import { EXPORT_FILE_NAME, synthesisPlainText } from "@/lib/ai/synthesis/export";
import { COVERAGE_TEXT, COVERAGE_TITLE, DIFFERENCES_NOTE, NOT_SENT_REASON_TEXT, sectionCountsLine, type SourceCoverage as Coverage, sourceCoverage, STRUCTURE_NOTE_TEXT, type StructureNote, structureNotes, synthesisBanner, synthesisCounts } from "@/lib/ai/synthesis/structure";
import type { ChatLibrary, ChatNav } from "./citation-view";

/**
 * The synthesis-specific parts around an AnswerView (M4-D plan 11.4): section headers, the standing banner, source coverage,
 * and plain-text Copy / Download. Everything shown here is derived from the stored message (lib/ai/synthesis/structure.ts);
 * nothing here claims a statement is right, supported or in conflict.
 */

export type SynthesisMessage = Pick<StoredMessage, "text" | "citations" | "statements" | "sections" | "context" | "synthesis">;

export function SectionHeader({ section, index, notes }: { section: StoredSection; index: number; notes: readonly StructureNote[] }) {
  const mine = notes.filter((n) => n.section === index && n.statement === undefined);
  return (
    <div className="mb-1 mt-3 first:mt-0" data-section={section.id}>
      <h4 className={`text-xs font-semibold ${section.id === "other" ? "text-muted" : "text-fg"}`}>
        {section.title}
        {section.id === "other" && <span className="ml-1.5 rounded border border-dashed border-line px-1 py-px align-middle text-[10px] font-normal text-muted">not a standard section</span>}
      </h4>
      {section.id === "differences" && <p data-differences-note className="text-[11px] text-muted">{DIFFERENCES_NOTE}</p>}
      {mine.map((n) => (
        <span key={n.code} data-structure-note={n.code} className="mr-1 mt-0.5 inline-block rounded bg-amber-400/15 px-1 py-px text-[11px] text-amber-200">
          {STRUCTURE_NOTE_TEXT[n.code]}
        </span>
      ))}
    </div>
  );
}

const sourceName = (c: Coverage, m: SynthesisMessage, lib: ChatLibrary): string => {
  const sent = m.context?.report?.sent.find((p) => p.ref.sourceId === c.sourceId);
  const live = lib.sources.find((s) => s.id === c.sourceId);
  return sent?.label.replace(/,\s*(?:PDF page|pp?\.)\s.*$/, "") ?? live?.title ?? c.sourceId;
};

function Coverage({ m, lib, nav }: { m: SynthesisMessage; lib: ChatLibrary; nav: ChatNav }) {
  const rows = sourceCoverage(m);
  if (rows.length === 0) return null;
  return (
    <Collapsible title={COVERAGE_TITLE} count={rows.length}>
      <ul data-testid="source-coverage" className="space-y-1.5">
        {rows.map((c) => {
          const live = lib.sources.find((s) => s.id === c.sourceId);
          return (
            <li key={c.sourceId}>
              <button
                type="button"
                data-coverage-source={c.sourceId}
                data-coverage-state={c.state}
                disabled={!live}
                onClick={() => live && nav.openSource(c.sourceId, live.deletedAt === undefined ? "active" : "deleted")}
                className="block w-full rounded-md border border-line bg-surface p-2 text-left hover:border-accent/50 disabled:opacity-60"
              >
                <span className="text-[11px] font-medium text-accent">{sourceName(c, m, lib)}</span>
                <span className="block text-[11px] text-muted">
                  {c.passagesSent} passage{c.passagesSent === 1 ? "" : "s"} sent · {c.statementsCiting} statement{c.statementsCiting === 1 ? "" : "s"} cite{c.statementsCiting === 1 ? "s" : ""} it
                </span>
                <span className={`block text-[11px] ${c.state === "cited" ? "text-muted" : "text-amber-200"}`}>
                  {COVERAGE_TEXT[c.state]}
                  {c.reason && `: ${NOT_SENT_REASON_TEXT[c.reason]}`}
                </span>
                {!live && <span className="block text-[11px] text-amber-200">no longer exists</span>}
              </button>
            </li>
          );
        })}
      </ul>
    </Collapsible>
  );
}

export function SynthesisFooter({ message, lib, nav }: { message: SynthesisMessage; lib: ChatLibrary; nav: ChatNav }) {
  const [status, setStatus] = useState("");
  const counts = synthesisCounts(message);
  const text = () => synthesisPlainText(message);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text());
      setStatus("Copied.");
    } catch {
      setStatus("Copy was not allowed by the browser. Use Download instead.");
    }
  };
  const download = () => {
    const url = URL.createObjectURL(new Blob([text()], { type: "text/plain;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = EXPORT_FILE_NAME;
    a.click();
    URL.revokeObjectURL(url);
    setStatus("Downloaded.");
  };
  return (
    <div data-synthesis-footer className="mt-1.5 space-y-1 text-[11px] text-muted">
      <p data-synthesis-banner>{synthesisBanner(counts.passages, counts.sources)}</p>
      {counts.bySection.length > 0 && <p data-section-counts>{sectionCountsLine(counts)}</p>}
      <div className="flex flex-wrap items-center gap-1.5">
        <button type="button" data-synthesis-copy onClick={copy} className="inline-flex items-center gap-1 rounded-md border border-line px-2 py-0.5 font-medium hover:border-accent/50 hover:text-fg">
          <Copy size={11} aria-hidden /> Copy as text
        </button>
        <button type="button" data-synthesis-download onClick={download} className="inline-flex items-center gap-1 rounded-md border border-line px-2 py-0.5 font-medium hover:border-accent/50 hover:text-fg">
          <Download size={11} aria-hidden /> Download .txt
        </button>
        <span role="status" className="text-[11px]">{status}</span>
      </div>
      <Coverage m={message} lib={lib} nav={nav} />
    </div>
  );
}

export { structureNotes };
