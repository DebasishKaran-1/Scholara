"use client";
import { BookOpen, ChevronRight, FileText, Folder, FolderOpen, Highlighter, Home, Lightbulb, Library, MoreHorizontal, PenLine, Pencil, Plus, Settings, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import ConfirmDialog from "@/components/ui/ConfirmDialog";
import ContextMenu from "@/components/ui/ContextMenu";
import { DEFAULT_TITLE, MAX_TITLE_LENGTH } from "@/lib/documents";
import type { NavItemId, Project, ProjectDocument } from "@/lib/types";
import type { CloudAccount } from "@/lib/store/cloud-client";

interface Props {
  projects: Project[];
  activeDocId: string | null;
  /** Project currently showing an inline "new document" input, if any. */
  creatingIn: string | null;
  activeNav: NavItemId;
  onNavigate: (n: NavItemId) => void;
  onSelectDoc: (projectId: string, docId: string) => void;
  onNewProject: () => void;
  /** Called when a project without documents is clicked, so its empty state can be shown. */
  onOpenProject: (projectId: string) => void;
  onStartCreate: (projectId: string) => void;
  onCancelCreate: () => void;
  onCreateDocument: (projectId: string, title: string) => void;
  onRenameDocument: (docId: string, title: string) => void;
  onDeleteDocument: (docId: string) => void;
  onOpenAccount: () => void;
  /** The signed-in account, or null when working locally without one. */
  account: CloudAccount | null;
}

/** Inline text field used for both naming a new document and renaming an existing one. */
function InlineTitleInput({ initial, placeholder, onCommit, onCancel }: { initial: string; placeholder?: string; onCommit: (v: string) => void; onCancel: () => void }) {
  const done = useRef(false);
  const finish = (commit: boolean, value: string) => {
    if (done.current) return;
    done.current = true;
    if (commit) onCommit(value);
    else onCancel();
  };
  return (
    <div className="flex h-8 items-center gap-2 rounded-md bg-elevated px-2 ring-1 ring-inset ring-accent/50">
      <FileText size={13} className="shrink-0 text-accent" />
      <input
        autoFocus
        defaultValue={initial}
        placeholder={placeholder}
        maxLength={MAX_TITLE_LENGTH}
        aria-label="Document title"
        onFocus={(e) => e.currentTarget.select()}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); finish(true, e.currentTarget.value); }
          if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); finish(false, ""); }
        }}
        // Clicking away keeps typed text but never creates or renames from an empty field.
        onBlur={(e) => (e.currentTarget.value.trim() ? finish(true, e.currentTarget.value) : finish(false, ""))}
        style={{ outline: "none" }} // the wrapper draws the focus ring
        className="min-w-0 flex-1 bg-transparent text-[13px] text-fg placeholder:text-muted/70"
      />
    </div>
  );
}

/** Two letters from a display name, one from an email, or the local "DK" placeholder when nobody is signed in. */
function profileInitials(account: CloudAccount | null): string {
  if (!account) return "DK";
  const name = account.displayName.trim();
  if (name) return name.split(/\s+/).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("");
  return account.email[0]!.toUpperCase();
}

const NAV = [
  { id: "home", label: "Home", icon: Home },
  { id: "writing", label: "Writing", icon: PenLine },
  { id: "library", label: "Library", icon: Library },
  { id: "highlights", label: "Highlights", icon: Highlighter },
  { id: "insights", label: "Insights", icon: Lightbulb },
] as const;

export default function Sidebar({
  projects, activeDocId, creatingIn, activeNav, onNavigate, onSelectDoc, onNewProject, onOpenProject,
  onStartCreate, onCancelCreate, onCreateDocument, onRenameDocument, onDeleteDocument, onOpenAccount, account,
}: Props) {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ doc: ProjectDocument; x: number; y: number } | null>(null);
  const [pendingDelete, setPendingDelete] = useState<ProjectDocument | null>(null);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-12 shrink-0 items-center gap-2.5 px-4">
        <span className="flex h-7 w-7 items-center justify-center rounded-md bg-accent-soft text-accent"><BookOpen size={16} /></span>
        <span className="font-serif text-lg font-semibold tracking-tight">Scholara</span>
      </div>

      <div className="px-3 pb-2 pt-1">
        <button type="button" onClick={onNewProject} className="flex h-9 w-full items-center justify-center gap-2 rounded-md border border-line text-[13px] font-medium text-fg transition-colors hover:bg-elevated">
          <Plus size={15} /> New Project
        </button>
      </div>

      <nav aria-label="Primary" className="space-y-0.5 px-3 py-2">
        {NAV.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            aria-current={activeNav === id ? "page" : undefined}
            onClick={() => onNavigate(id)}
            className={`flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-[13px] transition-colors ${activeNav === id ? "bg-elevated text-fg" : "text-muted hover:bg-elevated/60 hover:text-fg"}`}
          >
            <Icon size={16} /> {label}
          </button>
        ))}
      </nav>

      <div className="mx-3 my-2 border-t border-line" />

      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
        <h2 className="px-2.5 pb-1.5 pt-1 text-[11px] font-medium uppercase tracking-wider text-muted">Projects</h2>
        {projects.map((project) => {
          const open = !collapsed[project.id] || creatingIn === project.id;
          const FolderIcon = open ? FolderOpen : Folder;
          return (
            <div key={project.id} className="group/project mb-1.5">
              <div className="group/folder relative">
                <button
                  type="button"
                  aria-expanded={open}
                  onClick={() => {
                    setCollapsed((c) => ({ ...c, [project.id]: open }));
                    if (project.documents.length === 0) onOpenProject(project.id);
                  }}
                  className="flex h-9 w-full items-center gap-2 rounded-md px-2 text-[13px] font-semibold text-fg transition-colors hover:bg-elevated/60 group-hover/folder:pr-9 group-focus-within/folder:pr-9"
                >
                  <ChevronRight size={14} className={`shrink-0 text-muted transition-transform ${open ? "rotate-90" : ""}`} />
                  <FolderIcon size={16} className="shrink-0 text-accent/80" />
                  <span className="truncate">{project.name}</span>
                </button>
                <button
                  type="button"
                  aria-label={`New document in ${project.name}`}
                  title="New document"
                  onClick={() => onStartCreate(project.id)}
                  className="absolute right-1 top-1 flex h-7 w-7 items-center justify-center rounded-md text-muted opacity-0 transition-colors hover:bg-elevated hover:text-fg focus-visible:opacity-100 group-hover/folder:opacity-100"
                >
                  <Plus size={15} />
                </button>
              </div>
              {open && (
                <ul className="ml-[17px] mt-0.5 space-y-0.5 border-l border-line pl-3">
                  {project.documents.map((d) => {
                    const active = d.id === activeDocId && activeNav === "writing";
                    return (
                      <li key={d.id} className="group/doc relative" onContextMenu={(e) => { e.preventDefault(); setMenu({ doc: d, x: e.clientX, y: e.clientY }); }}>
                        {renamingId === d.id ? (
                          <InlineTitleInput
                            initial={d.title}
                            onCommit={(v) => { setRenamingId(null); onRenameDocument(d.id, v); }}
                            onCancel={() => setRenamingId(null)}
                          />
                        ) : (
                          <>
                            <button
                              type="button"
                              aria-current={active ? "true" : undefined}
                              onClick={() => onSelectDoc(project.id, d.id)}
                              onDoubleClick={() => setRenamingId(d.id)}
                              onKeyDown={(e) => e.key === "F2" && setRenamingId(d.id)}
                              className={`flex h-8 w-full items-center gap-2 rounded-md px-2 pr-8 text-left text-[13px] font-normal transition-colors ${active ? "bg-accent-soft text-accent ring-1 ring-inset ring-accent/25" : "text-muted hover:bg-elevated/60 hover:text-fg"}`}
                            >
                              <FileText size={13} className="shrink-0 opacity-80" />
                              <span className="truncate">{d.title}</span>
                            </button>
                            <button
                              type="button"
                              aria-label={`Actions for ${d.title}`}
                              aria-haspopup="menu"
                              onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ doc: d, x: r.left, y: r.bottom + 4 }); }}
                              className="absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded text-muted opacity-0 transition-colors hover:bg-elevated hover:text-fg focus-visible:opacity-100 group-hover/doc:opacity-100"
                            >
                              <MoreHorizontal size={14} />
                            </button>
                          </>
                        )}
                      </li>
                    );
                  })}
                  {project.documents.length === 0 && creatingIn !== project.id && (
                    <li className="px-2 py-1.5 text-xs text-muted/80">No documents yet</li>
                  )}
                  <li>
                    {creatingIn === project.id ? (
                      <InlineTitleInput
                        initial=""
                        placeholder={DEFAULT_TITLE}
                        onCommit={(v) => onCreateDocument(project.id, v)}
                        onCancel={onCancelCreate}
                      />
                    ) : (
                      <button
                        type="button"
                        onClick={() => onStartCreate(project.id)}
                        className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] text-muted transition-colors hover:bg-elevated/60 hover:text-fg"
                      >
                        <Plus size={13} className="shrink-0" />
                        New Document
                      </button>
                    )}
                  </li>
                </ul>
              )}
            </div>
          );
        })}
      </div>

      <div className="relative flex shrink-0 items-center gap-2.5 border-t border-line p-3">
        {settingsOpen && (
          <div className="absolute inset-x-3 bottom-full mb-1 rounded-md border border-line bg-elevated p-3 text-xs shadow-lg">
            <p className="font-medium text-fg">Preferences</p>
            <dl className="mt-2 space-y-1.5 text-muted">
              <div className="flex justify-between"><dt>Appearance</dt><dd className="text-fg">Dark (fixed)</dd></div>
              <div className="flex justify-between"><dt>Autosave</dt><dd className="text-fg">On</dd></div>
              <div className="flex justify-between"><dt>Account</dt><dd className="text-fg">Local by default</dd></div>
            </dl>
            <button type="button" data-open-account onClick={() => { setSettingsOpen(false); onOpenAccount(); }} className="mt-2 w-full rounded-md border border-line px-2 py-1.5 text-left font-medium text-fg hover:border-accent/50">Account and backup…</button>
          </div>
        )}
        <button type="button" onClick={onOpenAccount} className="flex min-w-0 flex-1 items-center gap-2.5 rounded-md text-left hover:bg-elevated/60" title="Account and backup…">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-elevated text-xs font-medium">{profileInitials(account)}</span>
          <div className="min-w-0 flex-1 leading-tight">
            <p className="truncate text-[13px] font-medium">{account ? account.displayName || account.email : "Researcher"}</p>
            <p className="truncate text-[11px] text-muted">{account ? (account.displayName ? account.email : "Signed in") : "Free plan"}</p>
          </div>
        </button>
        <button type="button" aria-label="Settings" title="Settings" aria-expanded={settingsOpen} onClick={() => setSettingsOpen((o) => !o)} className="flex h-8 w-8 items-center justify-center rounded-md text-muted hover:bg-elevated hover:text-fg">
          <Settings size={16} />
        </button>
      </div>

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            { label: "Rename", icon: <Pencil size={13} />, onSelect: () => setRenamingId(menu.doc.id) },
            { label: "Delete", icon: <Trash2 size={13} />, danger: true, onSelect: () => setPendingDelete(menu.doc) },
          ]}
        />
      )}
      {pendingDelete && (
        <ConfirmDialog
          title={`Delete “${pendingDelete.title}”?`}
          description="This permanently removes the document and all of its content. The rest of the project is not affected. This cannot be undone."
          confirmLabel="Delete document"
          onCancel={() => setPendingDelete(null)}
          onConfirm={() => { onDeleteDocument(pendingDelete.id); setPendingDelete(null); }}
        />
      )}
    </div>
  );
}
