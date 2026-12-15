"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { SynthesisSendResult } from "@/components/research/useAiChat";
import { CLASS_LABEL, defaultClass } from "@/lib/ai/grounding/class";
import { retrievalNoteText } from "@/lib/ai/prompt";
import { selectionKey, sentPassages, usableSourceCount } from "@/lib/ai/synthesis/context";
import { MAX_SYNTHESIS_SOURCES, MIN_SYNTHESIS_SOURCES, type SourceOption, type SynthesisSelection } from "@/lib/ai/synthesis/select";
import { MAX_SYNTHESIS_FOCUS } from "@/lib/ai/conversation";

/**
 * Synthesize mode of the AI Chat tab (M4-D plan 4.1, 11.2, 11.3): choose 2 to 8 sources of this project, optionally a focus,
 * review exactly what would be sent (free, local), then Send to Groq. Nothing leaves the browser before Send. On Send the
 * research is rebuilt and compared with this preview; if it changed, the preview is refreshed and nothing is sent.
 */

export interface SynthesisComposerProps {
  loadSources: () => Promise<SourceOption[]>;
  prepare: (sourceIds: readonly string[], focus: string) => Promise<SynthesisSelection | { ok: false; reason: string }>;
  send: (sourceIds: readonly string[], focus: string, previewKey: string) => Promise<SynthesisSendResult>;
  /** Why sending is blocked right now (AI off, rate limit, another request), shown as a status line. Null when free. */
  blockedReason: string | null;
  busy: boolean;
  documentId: string | null;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export default function SynthesisComposer(p: SynthesisComposerProps) {
  const [options, setOptions] = useState<SourceOption[] | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [focus, setFocus] = useState("");
  const [preview, setPreview] = useState<SynthesisSelection | null>(null);
  const [note, setNote] = useState("");
  const [working, setWorking] = useState(false);
  const panelRef = useRef<HTMLElement>(null);
  const prepareRef = useRef<HTMLButtonElement>(null);

  // Load the project's sources on mount (the panel remounts this component per document); preselect those attached to it (D1).
  useEffect(() => {
    let live = true;
    p.loadSources().then((o) => {
      if (!live) return;
      setOptions(o);
      setPicked(o.filter((x) => x.attached && x.usable).slice(0, MAX_SYNTHESIS_SOURCES).map((x) => x.id));
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.documentId]);

  const toggle = (id: string) => {
    setPreview(null);
    setNote("");
    setPicked((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : cur.length >= MAX_SYNTHESIS_SOURCES ? cur : [...cur, id]));
  };

  const prepare = async () => {
    setWorking(true);
    setNote("");
    const r = await p.prepare(picked, focus);
    setWorking(false);
    if (!r.ok) {
      setPreview(null);
      setNote(r.reason === "too_few_sources" ? `Choose at least ${MIN_SYNTHESIS_SOURCES} sources.` : `Choose at most ${MAX_SYNTHESIS_SOURCES} sources.`);
      return;
    }
    setPreview(r);
  };

  // Focus moves into the preflight panel when it opens.
  useEffect(() => {
    if (preview) panelRef.current?.focus();
  }, [preview]);

  const cancel = useCallback(() => {
    setPreview(null);
    setNote("");
    queueMicrotask(() => prepareRef.current?.focus());
  }, []);

  const doSend = async () => {
    if (!preview) return;
    setWorking(true);
    const r = await p.send(
      preview.sources.map((s) => s.sourceId),
      focus,
      selectionKey(preview),
    );
    setWorking(false);
    if (r.status === "changed") {
      setPreview(r.preview);
      setNote("Your research changed since this preview. It was rebuilt below. Nothing was sent; review it and send again.");
    } else if (r.status === "invalid") {
      setPreview(null);
      setNote("These sources can no longer be synthesised. Choose again.");
    } else {
      setPreview(null);
      setNote("");
    }
  };

  const count = picked.length;
  const canPrepare = count >= MIN_SYNTHESIS_SOURCES && count <= MAX_SYNTHESIS_SOURCES && !working && !p.busy;
  const usable = preview ? usableSourceCount(preview) : 0;
  const sendable = !!preview && usable >= MIN_SYNTHESIS_SOURCES && !p.blockedReason && !p.busy && !working;
  const passages = preview ? sentPassages(preview) : [];
  const left = preview ? retrievalNoteText(preview.body.retrieval) : "";

  return (
    <div data-synthesis-composer className="space-y-2">
      <fieldset className="min-w-0">
        <legend className="mb-1 text-[11px] font-medium text-fg">Sources to synthesise</legend>
        {options === null && <p role="status" className="text-[11px] text-muted">Looking at this project&apos;s sources…</p>}
        {options !== null && options.length === 0 && <p className="text-[11px] text-muted">This project has no sources yet. Attach or cite sources in its documents first.</p>}
        {options !== null && options.length > 0 && (
          <ul className="max-h-40 space-y-0.5 overflow-y-auto rounded-md border border-line p-1">
            {options.map((o) => {
              const on = picked.includes(o.id);
              const disabled = !o.usable || (!on && count >= MAX_SYNTHESIS_SOURCES);
              return (
                <li key={o.id}>
                  <label className={`flex items-start gap-2 rounded px-1.5 py-1 text-[12px] ${disabled ? "opacity-60" : "cursor-pointer hover:bg-elevated"}`}>
                    <input type="checkbox" data-synthesis-source={o.id} checked={on} disabled={disabled} onChange={() => toggle(o.id)} className="mt-0.5 accent-[var(--color-accent)]" />
                    <span className="min-w-0">
                      <span className="block truncate text-fg" title={o.title}>{o.label}</span>
                      <span className="block text-[11px] text-muted">
                        {o.usable ? `${plural(o.usablePassages, "passage")} available` : "no usable text"}
                        {o.attached && " · attached to this document"}
                      </span>
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        )}
        <p role="status" aria-live="polite" data-synthesis-count className="mt-1 text-[11px] text-muted">
          {count} of {MAX_SYNTHESIS_SOURCES} selected{count < MIN_SYNTHESIS_SOURCES ? ` (choose at least ${MIN_SYNTHESIS_SOURCES})` : ""}
        </p>
      </fieldset>

      <label className="block text-[11px] text-muted">
        Focus (optional)
        <input
          value={focus}
          onChange={(e) => {
            setFocus(e.target.value.slice(0, MAX_SYNTHESIS_FOCUS));
            setPreview(null);
            setNote("");
          }}
          maxLength={MAX_SYNTHESIS_FOCUS}
          placeholder="e.g. effects on sample size"
          data-synthesis-focus
          className="mt-1 w-full rounded-md border border-line bg-surface px-2 py-1.5 text-[12px] text-fg outline-none placeholder:text-muted/70 focus:border-accent/60"
        />
      </label>

      {!preview && (
        <button ref={prepareRef} type="button" data-synthesis-prepare onClick={prepare} disabled={!canPrepare} className="rounded-md bg-accent-strong px-3 py-1.5 text-[12px] font-medium text-accent-ink hover:bg-accent-strong/90 disabled:bg-elevated disabled:text-muted">
          Review what will be sent
        </button>
      )}
      {note && <p role="status" data-synthesis-note className="text-[11px] leading-relaxed text-amber-200">{note}</p>}

      {preview && (
        <section ref={panelRef} tabIndex={-1} aria-label="Preflight" data-synthesis-preflight className="space-y-2 rounded-lg border border-line bg-surface p-2.5 text-[11px] leading-relaxed text-muted outline-none">
          <h4 className="text-xs font-medium text-fg">Review before sending</h4>
          <p aria-live="polite" data-preflight-ready>Preflight ready. Nothing has been sent.</p>
          <ul data-preflight-sources className="space-y-0.5">
            {preview.sources.map((s) => {
              const o = options?.find((x) => x.id === s.sourceId);
              return (
                <li key={s.sourceId} data-preflight-source={s.sourceId}>
                  <span className="text-fg">{o?.label ?? s.sourceId}</span>: {s.included > 0 ? plural(s.included, "passage") : s.eligible > 0 ? "left out to fit the free-tier budget" : "no usable text"}
                </li>
              );
            })}
          </ul>
          <p data-preflight-tokens>≈ {preview.estimatedInputTokens.toLocaleString("en")} tokens will be sent (estimate)</p>
          {left && <p data-preflight-left>{left}</p>}
          {usable < MIN_SYNTHESIS_SOURCES ? (
            <p role="status" className="text-amber-200" data-preflight-toofew>
              Fewer than two of the selected sources have usable passages, so Scholara will not send this to the AI. Press the button to record a note in the chat instead (no free-tier request is used).
            </p>
          ) : (
            <p data-preflight-notice>This uses 1 of your free Groq requests and sends the passages listed below to Groq.</p>
          )}
          <details>
            <summary className="cursor-pointer text-fg">Passages that would be sent ({passages.length})</summary>
            <ul className="mt-1 space-y-1">
              {passages.map((q) => (
                <li key={q.marker} data-preflight-passage={q.marker} className="rounded border border-line p-1.5">
                  <span className="block font-medium text-accent">{q.label}</span>
                  <span className="block">{CLASS_LABEL[q.cls ?? defaultClass(q.kind)]}</span>
                  <span className="line-clamp-3 block italic">{q.quote}</span>
                </li>
              ))}
            </ul>
          </details>
          {p.blockedReason && <p role="status" className="text-amber-200">{p.blockedReason}</p>}
          <div className="flex gap-2">
            <button type="button" data-synthesis-send onClick={doSend} disabled={usable >= MIN_SYNTHESIS_SOURCES ? !sendable : working || p.busy} className="rounded-md bg-accent-strong px-3 py-1.5 text-[12px] font-medium text-accent-ink hover:bg-accent-strong/90 disabled:bg-elevated disabled:text-muted">
              {usable >= MIN_SYNTHESIS_SOURCES ? "Send to Groq" : "Add note to chat"}
            </button>
            <button type="button" data-synthesis-cancel onClick={cancel} className="rounded-md border border-line px-3 py-1.5 text-[12px] font-medium text-fg hover:border-accent/50">
              Cancel
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
