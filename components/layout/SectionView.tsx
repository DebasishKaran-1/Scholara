import { BookOpen, FileText, Highlighter, Plus } from "lucide-react";
import { useState } from "react";
import { authorsLine, sourceBadge } from "@/lib/sources";
import type { NavItemId, Project, Source } from "@/lib/types";

interface Props {
  section: Exclude<NavItemId, "writing">;
  projects: Project[];
  sources: Source[];
  wordCounts: Record<string, number>;
  citationCount: number;
  onOpenSource: (id: string) => void;
  onAddSource: () => void;
  onOpenDoc: (projectId: string, docId: string) => void;
}

const LIBRARY_PAGE = 100;

export default function SectionView({ section, projects, sources, wordCounts, citationCount, onOpenDoc, onOpenSource, onAddSource }: Props) {
  const [libraryLimit, setLibraryLimit] = useState(LIBRARY_PAGE);
  const docs = projects.flatMap((p) => p.documents.map((d) => ({ ...d, projectId: p.id, projectName: p.name })));
  const totalWords = Object.values(wordCounts).reduce((a, b) => a + b, 0);
  const title = { home: "Home", library: "Library", highlights: "Highlights", insights: "Insights" }[section];

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-2xl px-6 py-12">
        <h1 className="font-serif text-3xl font-semibold">{title}</h1>

        {section === "home" && (
          <>
            <p className="mt-2 text-sm text-muted">Pick up where you left off.</p>
            <ul className="mt-8 divide-y divide-line rounded-lg border border-line bg-surface">
              {docs.map((d) => (
                <li key={`${d.projectId}-${d.id}`}>
                  <button type="button" onClick={() => onOpenDoc(d.projectId, d.id)} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-elevated">
                    <FileText size={16} className="text-muted" />
                    <span className="flex-1 text-sm">{d.title}</span>
                    <span className="text-xs text-muted">{d.projectName}</span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}

        {section === "library" && (
          <>
            <div className="mt-2 flex items-center justify-between gap-4">
              <p className="text-sm text-muted">{sources.length} {sources.length === 1 ? "paper" : "papers"} available to cite.</p>
              <button type="button" onClick={onAddSource} className="flex h-8 items-center gap-1.5 rounded-md border border-line px-3 text-xs font-medium text-fg hover:bg-elevated">
                <Plus size={14} /> Add source
              </button>
            </div>
            <ul className="mt-8 space-y-2.5">
              {sources.slice(0, libraryLimit).map((s) => (
                <li key={s.id}>
                  <button
                    type="button"
                    onClick={() => onOpenSource(s.id)}
                    className="block w-full rounded-lg border border-line bg-surface p-4 text-left transition-colors hover:border-accent/50"
                  >
                    <span className="flex items-center gap-2.5">
                      <span className="rounded bg-accent-soft px-1.5 py-0.5 text-[11px] font-medium text-accent">{sourceBadge(s.id)}</span>
                      <span className="text-sm font-medium">{s.title}</span>
                    </span>
                    <span className="mt-1.5 block text-xs text-muted">{[authorsLine(s), s.year, s.containerTitle].filter(Boolean).join(" · ")}</span>
                  </button>
                </li>
              ))}
            </ul>
            {sources.length > libraryLimit && (
              <button type="button" onClick={() => setLibraryLimit((n) => n + LIBRARY_PAGE)} className="mt-4 h-8 w-full rounded-md border border-line text-xs font-medium text-fg hover:bg-elevated">
                Show {Math.min(LIBRARY_PAGE, sources.length - libraryLimit)} more ({sources.length - libraryLimit} remaining)
              </button>
            )}
          </>
        )}

        {section === "highlights" && (
          <div className="mt-10 flex flex-col items-center gap-3 rounded-lg border border-dashed border-line px-6 py-16 text-center">
            <Highlighter size={22} className="text-muted" />
            <p className="text-sm text-fg">No highlights yet</p>
            <p className="max-w-sm text-xs text-muted">Passages you highlight in your sources will be collected here. Source reading arrives in a later milestone.</p>
          </div>
        )}

        {section === "insights" && (
          <dl className="mt-8 grid grid-cols-2 gap-3">
            {[
              ["Documents", docs.length],
              ["Words written", totalWords.toLocaleString()],
              ["Sources", sources.length],
              ["Citations in current draft", citationCount],
            ].map(([k, v]) => (
              <div key={k} className="rounded-lg border border-line bg-surface p-4">
                <dt className="flex items-center gap-1.5 text-xs text-muted"><BookOpen size={13} />{k}</dt>
                <dd className="mt-2 font-serif text-2xl font-semibold">{v}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    </div>
  );
}
