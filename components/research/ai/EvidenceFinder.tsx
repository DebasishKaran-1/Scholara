"use client";
import { useState } from "react";
import { CLASS_LABEL, defaultClass } from "@/lib/ai/grounding/class";
import { findEvidenceForClaim, MAX_CLAIM_CHARS, type EvidenceMatch, type FinderResult } from "@/lib/ai/finder/find";
import type { ResearchSnapshot } from "@/lib/ai/retrieval/collect";
import { getSemanticRanker } from "@/components/research/semantic";
import type { ChatNav } from "./citation-view";
import type { WriteTools } from "./write-tools";

/**
 * Claim-to-evidence finder (M4-E E2). Local and free: it makes no request and works with AI off. It lists the passages of this
 * project's research that share the most words with the sentence, and says so; it never says a passage supports the sentence.
 */
export default function EvidenceFinder(p: { getSnapshot: () => ResearchSnapshot; getSelection: () => string; write: WriteTools; nav: ChatNav; documentOpen: boolean; documentId: string | null }) {
  const [claim, setClaim] = useState("");
  const [result, setResult] = useState<FinderResult | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);

  const search = async () => {
    setBusy(true);
    setStatus("");
    const r = await findEvidenceForClaim(p.getSnapshot(), claim, undefined, getSemanticRanker());
    setResult(r);
    setBusy(false);
  };
  const useSelection = () => {
    setClaim(p.getSelection().replace(/\s+/g, " ").trim().slice(0, MAX_CLAIM_CHARS));
    setResult(null);
    setStatus("");
  };
  const insert = (m: EvidenceMatch) => {
    if (!m.ref.sourceId) return;
    const ok = p.write.insertCitation(m.ref.sourceId, m.ref.page);
    setStatus(ok ? `Citation inserted after your selection (or at the cursor): ${m.label}.` : "Open a document to insert a citation.");
  };
  const open = (m: EvidenceMatch) => {
    if (m.ref.fileId && m.ref.page) p.nav.openPdf(m.ref.fileId, m.ref.page, m.quote);
    else if (m.ref.evidenceId) p.nav.openEvidence(m.ref.evidenceId);
    else if (m.ref.sourceId) p.nav.openSource(m.ref.sourceId, "active");
  };

  return (
    <div data-evidence-finder className="space-y-2">
      <label className="block text-[11px] text-muted">
        Sentence from your draft
        <textarea
          value={claim}
          maxLength={MAX_CLAIM_CHARS}
          rows={3}
          data-finder-claim
          onChange={(e) => {
            setClaim(e.target.value);
            setResult(null);
          }}
          placeholder="Select a sentence in the document and press “Use my selection”, or type one."
          className="mt-1 w-full resize-none rounded-md border border-line bg-surface px-2 py-1.5 text-[12px] text-fg outline-none placeholder:text-muted/70 focus:border-accent/60"
        />
      </label>
      <div className="flex flex-wrap gap-2">
        <button type="button" data-finder-use-selection onClick={useSelection} className="rounded-md border border-line px-3 py-1.5 text-[12px] font-medium text-fg hover:border-accent/50">
          Use my selection
        </button>
        <button type="button" data-finder-search onClick={search} disabled={busy || !claim.trim()} className="rounded-md bg-accent-strong px-3 py-1.5 text-[12px] font-medium text-accent-ink hover:bg-accent-strong/90 disabled:bg-elevated disabled:text-muted">
          Find evidence
        </button>
      </div>
      <p className="text-[11px] leading-relaxed text-muted">Searches this project&apos;s sources, evidence and PDF text on this device. Nothing is sent anywhere. Matches are by shared words (and by meaning when semantic search is on); Scholara has not checked whether a passage supports your sentence.</p>

      <div role="status" aria-live="polite" data-finder-status className="text-[11px] text-muted">{status}</div>

      {result && (
        <div data-finder-results className="space-y-1.5">
          {result.noTerms && <p className="text-[11px] text-amber-200">This sentence has no searchable words. Add more of its content words.</p>}
          {!result.noTerms && result.matches.length === 0 && <p data-finder-empty className="text-[11px] text-amber-200">No passage in this project shares words with this sentence. Try other words, or add evidence or PDFs to this project.</p>}
          <ul className="space-y-1.5">
            {result.matches.map((m, i) => (
              <li key={`${m.label}-${i}`} data-finder-match={m.ref.evidenceId ?? m.ref.sourceId} className="rounded-lg border border-line bg-surface p-2 text-[11px]">
                <span className="block font-medium text-accent">{m.label}</span>
                <span className="block text-muted">{CLASS_LABEL[m.cls ?? defaultClass(m.kind)]}</span>
                <span className="mt-0.5 block italic leading-relaxed text-muted">{m.quote}</span>
                <span className="mt-0.5 block text-muted">{m.matched.length > 0 ? `Shared words: ${m.matched.join(", ")}` : "Similar in meaning; no shared words."}</span>
                <span className="mt-1 flex gap-1.5">
                  <button type="button" data-finder-insert onClick={() => insert(m)} disabled={!m.ref.sourceId || !p.documentOpen} className="rounded-md border border-line px-2 py-0.5 font-medium text-fg hover:border-accent/50 disabled:opacity-50">
                    Insert citation
                  </button>
                  <button type="button" data-finder-open onClick={() => open(m)} className="rounded-md border border-line px-2 py-0.5 font-medium text-fg hover:border-accent/50">
                    Open
                  </button>
                </span>
              </li>
            ))}
          </ul>
          {result.outsideProject.sources + result.outsideProject.evidence > 0 && <p className="text-[11px] text-muted">Research that belongs to other projects was not searched.</p>}
        </div>
      )}
    </div>
  );
}
