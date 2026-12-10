"use client";
import { BUCKET, BUCKET_LABEL, CLASS_LABEL, DESCRIPTOR, defaultClass } from "@/lib/ai/grounding/class";
import { anyChange, CHANGE_NOTE, changeStates, checkLine } from "@/lib/ai/grounding/display";
import type { StoredCitation, StoredStatement } from "@/lib/ai/conversation";
import { type ChatLibrary, type ChatNav, KIND_LABEL, openRef, refState, STATE_NOTE } from "./citation-view";

/**
 * The cited passage as it was SENT, with its class, what it was checked for, and whether the live record has changed since
 * (M4-C plan 8.5). It never replaces the answer-time text with the live text, and it never says a passage supports a claim.
 */

function highlight(text: string, needles: string[]) {
  const lower = text.toLowerCase();
  const hits = needles
    .map((n) => n.replace(/^[“"]|[”"]$/g, "").trim())
    .filter((n) => n.length >= 8)
    .map((n) => ({ i: lower.indexOf(n.toLowerCase()), n }))
    .filter((h) => h.i >= 0)
    .sort((a, b) => a.i - b.i);
  if (hits.length === 0) return text;
  const h = hits[0];
  return (
    <>
      {text.slice(0, h.i)}
      <mark className="rounded bg-accent-soft px-0.5 text-fg">{text.slice(h.i, h.i + h.n.length)}</mark>
      {text.slice(h.i + h.n.length)}
    </>
  );
}

export default function EvidenceCard({ c, statement, lib, nav, onClose }: { c: StoredCitation; statement?: StoredStatement; lib: ChatLibrary; nav: ChatNav; onClose: () => void }) {
  const cls = c.cls ?? defaultClass(c.kind);
  const bucket = BUCKET[cls];
  const state = refState(c.ref, lib);
  const live = changeStates(c, {
    evidence: c.ref.evidenceId ? lib.evidence.find((e) => e.id === c.ref.evidenceId) : undefined,
    sourceTitle: c.ref.sourceId ? lib.sources.find((s) => s.id === c.ref.sourceId)?.title : undefined,
    fileHash: c.ref.fileId ? lib.files.find((f) => f.id === c.ref.fileId)?.hash : undefined,
  });
  const found = (statement?.checks ?? []).filter((k) => (k.code === "quote_in_cited" || k.code === "quote_in_other") && (k.marker === undefined || k.marker === c.marker));
  const text = c.passage || c.quote;
  return (
    <div data-evidence-card={c.marker} role="note" className="mt-2 rounded-md border border-line bg-surface p-2 text-xs">
      <p className="text-[11px] font-medium text-fg">
        {c.label}
        <span className="ml-2 font-normal text-muted">{KIND_LABEL[c.kind]}</span>
        {STATE_NOTE[state] && <span className="text-amber-200"> · {STATE_NOTE[state]}</span>}
      </p>
      <p className="mt-0.5 text-[11px] text-muted" data-card-class>
        {CLASS_LABEL[cls]} · {BUCKET_LABEL[bucket]}
      </p>
      <p className="mt-1.5 whitespace-pre-wrap italic leading-relaxed text-muted" data-card-passage>
        {text ? highlight(text, found.map((k) => k.text)) : "No snapshot of this passage is available."}
      </p>
      <p className="mt-1 text-[11px] text-muted">The text as it was sent with the question.</p>
      {found.length > 0 && <p className="mt-1 text-[11px] text-muted">{DESCRIPTOR[bucket]}</p>}
      {(statement?.checks ?? []).length > 0 && (
        <ul className="mt-1 list-disc pl-4 text-[11px] text-muted" data-card-checks>
          {(statement?.checks ?? []).map((k, i) => (
            <li key={i}>
              {checkLine(k.code)} <span className="italic">{k.text}</span>
            </li>
          ))}
        </ul>
      )}
      {anyChange(live) && (
        <ul className="mt-1 space-y-0.5 text-[11px] text-amber-200" data-card-changes>
          {live.content === "changed" && <li>{CHANGE_NOTE.content}</li>}
          {live.details === "changed" && <li>{CHANGE_NOTE.details}</li>}
          {live.pdf === "changed" && <li>{CHANGE_NOTE.pdf}</li>}
        </ul>
      )}
      <div className="mt-1.5 flex gap-3">
        {state !== "missing" && (
          <button type="button" onClick={() => openRef(c.kind, c.ref, c.quote, lib, nav)} className="text-[11px] text-accent hover:underline">
            Open the record
          </button>
        )}
        <button type="button" onClick={onClose} className="text-[11px] text-accent hover:underline">
          Close
        </button>
      </div>
    </div>
  );
}
