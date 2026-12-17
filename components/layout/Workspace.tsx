"use client";
import { useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import { FontSize, TextStyle } from "@tiptap/extension-text-style";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import DocumentEditor from "@/components/editor/DocumentEditor";
import EditorHeader from "@/components/editor/EditorHeader";
import EditorToolbar from "@/components/editor/EditorToolbar";
import AccountDialog from "@/components/layout/AccountDialog";
import GuestClaimPrompt from "@/components/layout/GuestClaimPrompt";
import { useAccount } from "@/components/layout/useAccount";
import { useSync } from "@/components/layout/useSync";
import type { LocalLibrary } from "@/lib/store/cloud";
import { AiAssisted, aiPassages, clearAiAssisted, insertAiContent } from "@/components/editor/ai-assisted";
import { insertCitation } from "@/components/editor/insert-citation";
import { Citation, citationData, citationPos, GhostAutocomplete, refreshCitations } from "@/components/editor/extensions";
import CitationCard from "@/components/research/CitationCard";
import ConfirmDialog from "@/components/ui/ConfirmDialog";
import SourceFormDialog from "@/components/research/SourceFormDialog";
import type { SourcesView } from "@/components/research/SourcesPanel";
import type { UsedIn } from "@/components/research/SourceDetail";
import { allIds, createDocument, deleteDocument, findDocument, generateId, nextDocumentAfterDelete, renameDocument, BLANK_CONTENT, DEFAULT_TITLE } from "@/lib/documents";
import { INITIAL_ATTACHMENTS, INITIAL_PROJECT, INITIAL_SOURCES } from "@/lib/mock-data";
import { loadState, saveState } from "@/lib/storage";
import { FilePlus } from "lucide-react";
import { attachCitedSources, attachSource, detachSource, documentsForSource, removeDocumentAttachments, sourcesForDocument } from "@/lib/attachments";
import { citationUsage, countCitations } from "@/lib/citations";
import type { CitationData } from "@/lib/citation-model";
import { activeSources, authorsLine, createSource, deletedSources, findDuplicates, restoreSource, softDeleteSource, updateSource, type DuplicateMatch, type SourceErrors, type SourceInput } from "@/lib/sources";
import type { DocumentEvidence, DocumentSource, Evidence, NavItemId, OutlineItem, Project, RightPanelTab, SaveStatus, Source } from "@/lib/types";
import RightPanel from "./RightPanel";
import type { AIChatPanelProps } from "@/components/research/AIChatPanel";
import type { ResearchSnapshot } from "@/lib/ai/retrieval/collect";
import EvidenceFormDialog from "@/components/research/EvidenceFormDialog";
import PdfImportDialog, { type ImportResult, type ImportTarget } from "@/components/research/PdfImportDialog";
import PdfReaderDialog, { type PdfCapture } from "@/components/research/PdfReaderDialog";
import { useResearchSearch } from "@/components/research/useResearchSearch";
import type { SourceState } from "@/lib/research-search";
import { usePdfLibrary } from "@/components/research/usePdfLibrary";
import { pdfRefState, pdfsForSource } from "@/lib/pdf-files";
import type { GlobalHit } from "@/lib/pdf-global-search";
import { deletionImpact, removalImpact, unattachedFiles } from "@/lib/pdf-lifecycle";
import type { EvidenceFormValues } from "@/lib/evidence-form";
import { insertEvidence } from "@/components/editor/insert-evidence";
import {
  createEvidence, deleteEvidence, evidenceSourceState, linkEvidence, relinkEvidence, removeDocumentEvidenceLinks, removeEvidenceLinks, unlinkEvidence, isEvidenceLinked,
  updateEvidence, type EvidenceErrors, type EvidenceInput,
} from "@/lib/evidence";
import SectionView from "./SectionView";
import Sidebar from "./Sidebar";

const countWords = (html: string) => (html.replace(/<[^>]+>/g, " ").match(/\S+/g) ?? []).length;

const subscribeResize = (cb: () => void) => {
  window.addEventListener("resize", cb);
  return () => window.removeEventListener("resize", cb);
};
/** 0: <1024px, 1: <1280px, 2: wider. Server renders the widest layout. */
const viewportBucket = () => (window.innerWidth < 1024 ? 0 : window.innerWidth < 1280 ? 1 : 2);

export default function Workspace() {
  // Restored once, synchronously: this component only renders in the browser.
  const [stored] = useState(loadState);
  const [projects, setProjects] = useState<Project[]>(stored?.projects ?? [INITIAL_PROJECT]);
  const [activeDocId, setActiveDocId] = useState<string | null>(stored ? stored.activeDocId : "literature-review");
  const [activeProjectId, setActiveProjectId] = useState<string>(stored?.activeProjectId ?? INITIAL_PROJECT.id);
  const [creatingIn, setCreatingIn] = useState<string | null>(null);
  const [nav, setNav] = useState<NavItemId>("writing");
  const [sources, setSources] = useState<Source[]>(stored?.sources ?? INITIAL_SOURCES);
  const [attachments, setAttachments] = useState<DocumentSource[]>(stored ? stored.attachments : INITIAL_ATTACHMENTS);
  /** Global evidence records and their document links. Stored apart from sources, documents and each other. */
  const [evidence, setEvidence] = useState<Evidence[]>(stored?.evidence ?? []);
  const [evidenceLinks, setEvidenceLinks] = useState<DocumentEvidence[]>(stored?.evidenceLinks ?? []);
  const [evidenceForm, setEvidenceForm] = useState<
    | { mode: "add"; /** Set when the text was captured from a PDF page. */ capture?: { fileId: string; page: number; sourceId: string; text: string } }
    | { mode: "edit"; id: string }
    | null
  >(null);
  /** Imported PDFs live in IndexedDB, apart from everything above; this holds their records and reads their bytes on demand. */
  const pdfChanged = useRef<() => void>(() => {});
  const pdfLib = usePdfLibrary(() => pdfChanged.current());
  const [accountOpen, setAccountOpen] = useState(false);
  const [emailAction, setEmailAction] = useState<{ kind: "verify" | "reset"; token: string; email?: string } | null>(null);
  const [googleResult, setGoogleResult] = useState<{ ok: boolean; reason?: string } | null>(null);
  const account = useAccount();
  const [reloadNonce, setReloadNonce] = useState(0);
  const [importDialog, setImportDialog] = useState<{ sourceId?: string } | null>(null);
  const [reader, setReader] = useState<{ fileId: string; page: number; excerpt?: string; query?: string; match?: { page: number; index: number } } | null>(null);
  const [readerNotice, setReaderNotice] = useState("");
  /** Every record, deleted ones included, by id. Citations resolve against this and nothing else. */
  const sourceMap = useMemo(() => new Map(sources.map((s) => [s.id, s])), [sources]);
  const lookup = useCallback((id: string) => sourceMap.get(id), [sourceMap]);
  const [tab, setTab] = useState<RightPanelTab>("outline");
  /** The Evidence or Sources tab was opened from an AI answer: offer a way back to the chat (M4-C). Cleared by any tab change. */
  const [returnToChat, setReturnToChat] = useState(false);
  const bucket = useSyncExternalStore(subscribeResize, viewportBucket, () => 2);
  // null = follow the viewport default; boolean = the user chose explicitly.
  const [leftOverride, setLeftCollapsed] = useState<boolean | null>(null);
  const [rightOverride, setRightCollapsed] = useState<boolean | null>(null);
  const leftCollapsed = leftOverride ?? bucket === 0;
  const rightCollapsed = rightOverride ?? bucket < 2;
  // The toggles flip the value actually shown. Flipping the raw override (null until first use) made the first click below the
  // auto-collapse breakpoint a no-op: !null is true, which is "collapsed", the state it was already in.
  const [autocomplete, setAutocomplete] = useState(true);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("saved");
  const [outline, setOutline] = useState<OutlineItem[]>([]);
  const [activeOutlineId, setActiveOutlineId] = useState<string | null>(null);
  const [selectionText, setSelectionText] = useState("");
  const [highlightedSource, setHighlightedSource] = useState<string | null>(null);
  const [sourcesView, setSourcesView] = useState<SourcesView>("document");
  const [detailId, setDetailId] = useState<string | null>(null);
  const [sourceForm, setSourceForm] = useState<{ mode: "add"; prefillTitle?: string } | { mode: "edit"; id: string } | null>(null);
  const [wordCount, setWordCount] = useState(0);
  /** An evidence record to show in the Evidence tab, requested from the research search. */
  const [evidenceFocus, setEvidenceFocus] = useState<{ id: string; nonce: number } | null>(null);
  /** Unified research search. Its state is kept here (in memory only) so it survives tab switches and detail views. */
  const research = useResearchSearch({
    files: pdfLib.files,
    sources,
    evidence,
    pdfStatus: pdfLib.status,
    readPages: pdfLib.readPages,
    active: tab === "sources" && detailId === null,
  });
  const closeResearch = research.setOpen;

  /** The citation in the text whose card is open. Its position is looked up when needed, never cached. */
  const [card, setCard] = useState<{ el: HTMLElement } | null>(null);
  /** A deleted source that looks like a duplicate of a live one; waiting for the user to decide. */
  const [restoreCheck, setRestoreCheck] = useState<{ id: string; matches: DuplicateMatch[] } | null>(null);
  const activateCitation = useRef<(el: HTMLElement) => void>(() => {});

  // Latest HTML for every document. The ref is the source of truth for loading and saving.
  const [htmlByDoc, setHtmlByDoc] = useState<Record<string, string>>(() =>
    Object.fromEntries((stored?.projects ?? [INITIAL_PROJECT]).flatMap((p) => p.documents.map((d) => [d.id, d.content]))),
  );
  const htmlRef = useRef(htmlByDoc);
  const loadedDoc = useRef<string | null>(null);
  const latest = useRef({ projects, sources, attachments, evidence, evidenceLinks, activeDocId, activeProjectId, sourceMap });
  const touched = useRef<Record<string, number>>({});
  const focusAfterLoad = useRef(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const settleTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const dirty = useRef(false);
  const spyLock = useRef(0);

  useEffect(() => {
    latest.current = { projects, sources, attachments, evidence, evidenceLinks, activeDocId, activeProjectId, sourceMap };
  });

  const persist = useCallback(() => {
    const l = latest.current;
    dirty.current = false;
    return saveState({
      activeDocId: l.activeDocId,
      activeProjectId: l.activeProjectId,
      sources: l.sources,
      attachments: l.attachments,
      evidence: l.evidence,
      evidenceLinks: l.evidenceLinks,
      projects: l.projects.map((p) => ({
        ...p,
        documents: p.documents.map((d) => ({
          ...d,
          content: htmlRef.current[d.id] ?? d.content,
          updatedAt: touched.current[d.id] ?? d.updatedAt,
        })),
      })),
    });
  }, []);

  /** Debounced autosave. Always reads the latest state when the timer fires, never a stale closure. */
  const notifySync = useRef<() => void>(() => {});
  const scheduleSave = useCallback(() => {
    dirty.current = true;
    notifySync.current();
    setSaveStatus("unsaved");
    clearTimeout(saveTimer.current);
    clearTimeout(settleTimer.current);
    saveTimer.current = setTimeout(() => {
      setSaveStatus("saving");
      const ok = persist();
      settleTimer.current = setTimeout(() => setSaveStatus(ok ? "saved" : "error"), 250);
    }, 700);
  }, [persist]);

  /** The library as it is right now, with unsaved editor text included (for backup files and the account dialog). */
  const currentLibrary = useCallback(() => {
    const l = latest.current;
    return {
      projects: l.projects.map((p) => ({ ...p, documents: p.documents.map((d) => ({ ...d, content: htmlRef.current[d.id] ?? d.content, updatedAt: touched.current[d.id] ?? d.updatedAt })) })),
      sources: l.sources,
      attachments: l.attachments,
      evidence: l.evidence,
      evidenceLinks: l.evidenceLinks,
    };
  }, []);
  /** Saves pending edits and cancels autosave, so nothing overwrites a restore that is about to be written. */
  const prepareRestore = useCallback(() => {
    clearTimeout(saveTimer.current);
    persist();
    dirty.current = false;
  }, [persist]);

  /**
   * Puts a merged library (from sync) into the workspace. Runs synchronously from the sync step that read the library, so edits typed
   * meanwhile are never overwritten: the merge keeps local text unless the server's differs and the local copy was unchanged.
   */
  const applyRemote = useCallback((next: LocalLibrary, info: { changedDocuments: string[] }) => {
    const docs = next.projects.flatMap((p) => p.documents);
    const ids = new Set(docs.map((d) => d.id));
    const html = { ...htmlRef.current };
    let reload = false;
    for (const d of docs) {
      if (info.changedDocuments.includes(d.id) || html[d.id] === undefined) {
        html[d.id] = d.content;
        touched.current[d.id] = d.updatedAt;
        if (d.id === loadedDoc.current) { loadedDoc.current = null; reload = true; }
      }
    }
    for (const id of Object.keys(html)) if (!ids.has(id)) { delete html[id]; delete touched.current[id]; if (id === loadedDoc.current) { loadedDoc.current = null; reload = true; } }
    htmlRef.current = html;
    setHtmlByDoc(html);
    latest.current = { ...latest.current, projects: next.projects, sources: next.sources, attachments: next.attachments, evidence: next.evidence, evidenceLinks: next.evidenceLinks };
    setProjects(next.projects);
    setSources(next.sources);
    setAttachments(next.attachments);
    setEvidence(next.evidence);
    setEvidenceLinks(next.evidenceLinks);
    const activeId = latest.current.activeDocId;
    if (activeId && !ids.has(activeId)) {
      const fallback = next.projects.find((p) => p.id === latest.current.activeProjectId)?.documents[0] ?? docs[0];
      setActiveDocId(fallback?.id ?? null);
      if (fallback) setActiveProjectId(fallback.projectId);
    }
    if (reload) setReloadNonce((n) => n + 1);
    dirty.current = true;
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => { persist(); setSaveStatus("saved"); }, 400);
  }, [persist]);
  // Links in emails carry their token in the URL fragment (#verify=… or #reset=…). Read it, remove it from the address bar, open the dialog.
  // The Google sign-in redirect lands the same way (#google=ok or #google=error&reason=…), with no token to carry.
  // Runs on load and whenever the fragment changes (a link opened in a tab where Scholara is already loaded).
  useEffect(() => {
    const read = () => {
      const email = /^#(verify|reset)=([A-Za-z0-9_-]{20,100})(?:&email=([^&]{3,320}))?$/.exec(window.location.hash);
      const google = /^#google=(ok|error)(?:&reason=([a-z_]{1,40}))?$/.exec(window.location.hash);
      if (!email && !google) return;
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
      if (email) setEmailAction({ kind: email[1] as "verify" | "reset", token: email[2], email: email[3] ? (() => { try { return decodeURIComponent(email[3]); } catch { return undefined; } })() : undefined });
      else {
        setGoogleResult({ ok: google![1] === "ok", reason: google![2] });
        void account.refresh();
      }
      setAccountOpen(true);
    };
    const t = window.setTimeout(read, 0);
    window.addEventListener("hashchange", read);
    return () => { window.clearTimeout(t); window.removeEventListener("hashchange", read); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- account.refresh is stable (useCallback with no deps); re-running this on every render would re-match a fragment that was already cleared.
  }, []);
  const sync = useSync({ getLibrary: currentLibrary, applyLibrary: applyRemote, pdf: pdfLib.syncLocal });
  useEffect(() => { notifySync.current = sync.notifyChange; pdfChanged.current = sync.notifyChange; }, [sync.notifyChange]);
  const { syncNow, enabledFor } = sync;
  const pdfReady = pdfLib.syncLocal !== null;
  useEffect(() => { if (pdfReady && enabledFor) void syncNow(); }, [pdfReady, enabledFor, syncNow]);

  // Flush pending changes when the tab is hidden or closed.
  useEffect(() => {
    const flush = () => {
      if (!dirty.current) return;
      clearTimeout(saveTimer.current);
      persist();
    };
    const onVisibility = () => document.visibilityState === "hidden" && flush();
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onVisibility);
      clearTimeout(saveTimer.current);
      clearTimeout(settleTimer.current);
    };
  }, [persist]);

  const activeProject = projects.find((p) => p.id === activeProjectId) ?? projects[0];
  const activeDoc = activeProject.documents.find((d) => d.id === activeDocId) ?? null;

  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      StarterKit.configure({ heading: { levels: [1, 2, 3] }, link: { openOnClick: false } }),
      Placeholder.configure({ placeholder: "Start writing…" }),
      TextStyle,
      FontSize,
      // Citations read the library through the ref, so they are always rendered from current metadata.
      Citation.configure({ lookup: (id) => latest.current.sourceMap.get(id), onActivate: (el) => activateCitation.current(el) }),
      AiAssisted,
      GhostAutocomplete,
    ],
    editorProps: { attributes: { class: "scholara-prose", "aria-label": "Document editor" } },
    onUpdate: ({ editor: e }) => {
      const html = e.getHTML();
      const id = loadedDoc.current;
      if (id) {
        touched.current[id] = Date.now();
        htmlRef.current = { ...htmlRef.current, [id]: html };
        setHtmlByDoc(htmlRef.current);
        // Every cited source that exists must be attached to this document. This covers inserting a
        // citation, pasting one from another document, and undo/redo, with one idempotent check.
        const l = latest.current;
        const attached = attachCitedSources(l.attachments, id, html, l.sources, Date.now());
        if (attached !== l.attachments) {
          l.attachments = attached;
          setAttachments(attached);
        }
      }
      setWordCount(countWords(html));
      refreshOutline(e);
      scheduleSave();
    },
    onSelectionUpdate: ({ editor: e }) => {
      const { from, to, empty } = e.state.selection;
      setSelectionText(empty ? "" : e.state.doc.textBetween(from, to, " ").slice(0, 280));
      updateActiveHeading(e);
    },
  });

  function refreshOutline(e: NonNullable<typeof editor>) {
    const items: OutlineItem[] = [];
    e.state.doc.descendants((node, pos) => {
      if (node.type.name === "heading") {
        items.push({ id: `h-${items.length}-${pos}`, level: node.attrs.level, text: node.textContent, pos });
      }
    });
    setOutline(items);
    updateActiveHeading(e, items);
  }

  function updateActiveHeading(e: NonNullable<typeof editor>, items = outlineRef.current) {
    const cursor = e.state.selection.from;
    const current = [...items].reverse().find((i) => i.pos < cursor);
    setActiveOutlineId(current?.id ?? null);
  }
  const outlineRef = useRef<OutlineItem[]>([]);
  useEffect(() => { outlineRef.current = outline; }, [outline]);

  // Load the active document into the editor whenever it changes.
  useEffect(() => {
    if (!editor || nav !== "writing" || !activeDoc || loadedDoc.current === activeDoc.id) return;
    const html = htmlRef.current[activeDoc.id] ?? activeDoc.content;
    loadedDoc.current = activeDoc.id;
    editor.commands.setContent(html, { emitUpdate: false });
    editor.commands.setTextSelection(0);
    setWordCount(countWords(html));
    refreshOutline(editor);
    setSelectionText("");
    setCard(null);
    if (focusAfterLoad.current) {
      focusAfterLoad.current = false;
      setTimeout(() => editor.commands.focus("start"), 0);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, activeDoc?.id, nav, reloadNonce]);

  // Editing a source repaints every citation of it. The document itself is not touched.
  useEffect(() => {
    if (editor) refreshCitations(editor);
  }, [editor, sourceMap]);

  useEffect(() => {
    (editor?.commands as unknown as { setAutocomplete?: (v: boolean) => void } | undefined)?.setAutocomplete?.(autocomplete);
  }, [editor, autocomplete]);

  const isNarrow = () => typeof window !== "undefined" && window.innerWidth < 1024;

  const openDoc = useCallback((projectId: string, docId: string) => {
    setActiveProjectId(projectId);
    setActiveDocId(docId);
    setNav("writing");
    if (isNarrow()) setLeftCollapsed(true);
    scheduleSave();
  }, [scheduleSave]);

  const navigate = (n: NavItemId) => {
    setNav(n);
    if (n !== "writing" && isNarrow()) setLeftCollapsed(true);
  };

  const newProject = () => {
    const taken = allIds(projects);
    const projectId = generateId("project", taken);
    const docId = generateId("doc", new Set([...taken, projectId]));
    const now = Date.now();
    const project: Project = {
      id: projectId,
      name: `Untitled Project ${projects.length + 1}`,
      documents: [{ id: docId, projectId, title: DEFAULT_TITLE, content: BLANK_CONTENT, createdAt: now, updatedAt: now }],
    };
    htmlRef.current = { ...htmlRef.current, [docId]: BLANK_CONTENT };
    setHtmlByDoc(htmlRef.current);
    setProjects((ps) => [...ps, project]);
    focusAfterLoad.current = true;
    openDoc(projectId, docId);
  };

  const openProject = (projectId: string) => {
    setActiveProjectId(projectId);
    setActiveDocId(null);
    setNav("writing");
    if (isNarrow()) setLeftCollapsed(true);
    scheduleSave();
  };

  /** Opens the inline "new document" field in a project (revealing the sidebar if needed). */
  const startCreate = (projectId: string) => {
    setLeftCollapsed(false);
    setActiveProjectId(projectId);
    setCreatingIn(projectId);
  };

  const createDoc = (projectId: string, title: string) => {
    setCreatingIn(null);
    const result = createDocument(projects, projectId, title);
    if (!result) return;
    htmlRef.current = { ...htmlRef.current, [result.doc.id]: result.doc.content };
    setHtmlByDoc(htmlRef.current);
    setProjects(result.projects);
    focusAfterLoad.current = true;
    openDoc(projectId, result.doc.id);
  };

  const renameDoc = (docId: string, title: string) => {
    const next = renameDocument(projects, docId, title);
    if (next === projects) return; // empty or unchanged title
    setProjects(next);
    scheduleSave();
  };

  const deleteDoc = (docId: string) => {
    const found = findDocument(projects, docId);
    if (!found) return;
    const wasActive = docId === activeDocId;
    const nextId = wasActive ? nextDocumentAfterDelete(found.project, docId) : activeDocId;
    if (wasActive) loadedDoc.current = null; // stop the editor from writing into the deleted document
    const { [docId]: _removed, ...rest } = htmlRef.current;
    void _removed;
    delete touched.current[docId];
    htmlRef.current = rest;
    setHtmlByDoc(rest);
    setProjects(deleteDocument(projects, docId));
    setAttachments((a) => removeDocumentAttachments(a, docId));
    // Only the links go with the document. The evidence itself is global and stays.
    setEvidenceLinks((l) => removeDocumentEvidenceLinks(l, docId));
    if (wasActive) {
      setActiveProjectId(found.project.id);
      setActiveDocId(nextId);
    }
    scheduleSave();
  };

  const goToOutlineItem = (item: OutlineItem) => {
    if (!editor) return;
    spyLock.current = Date.now() + 900;
    editor.chain().focus().setTextSelection(item.pos + 1).run();
    const dom = editor.view.nodeDOM(item.pos) as HTMLElement | null;
    dom?.scrollIntoView({ behavior: "smooth", block: "start" });
    setActiveOutlineId(item.id);
  };

  /** Marks the last heading that has scrolled past the top of the editor as active. */
  const handleEditorScroll = (el: HTMLElement) => {
    setCard(null);
    if (!editor || Date.now() < spyLock.current || outline.length === 0) return;
    const top = el.getBoundingClientRect().top + 96;
    const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 4;
    let current = atBottom ? outline[outline.length - 1] : outline[0];
    if (!atBottom) {
      for (const item of outline) {
        const dom = editor.view.nodeDOM(item.pos) as HTMLElement | null;
        if (dom && dom.getBoundingClientRect().top <= top) current = item;
      }
    }
    setActiveOutlineId(current.id);
  };

  const showCitation = (el: HTMLElement) => setCard((cur) => (cur?.el === el ? null : { el }));
  useEffect(() => {
    activateCitation.current = (el) => setCard({ el });
  });

  /** Writes edited citation data back into the document as one undoable change. */
  const updateCitation = (next: CitationData) => {
    if (!editor || !card) return;
    const pos = citationPos(editor, card.el);
    const node = pos === null ? null : editor.state.doc.nodeAt(pos);
    if (pos === null || !node) return;
    editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, ids: next.ids, locators: next.locators, mode: next.mode, label: next.label }));
  };

  const closeCard = (reason: "escape" | "outside") => {
    if (reason === "escape" && editor && card) {
      const pos = citationPos(editor, card.el);
      if (pos !== null) editor.chain().focus().setNodeSelection(pos).run();
    }
    setCard(null);
  };

  const showSource = (id: string) => {
    setCard(null);
    closeResearch(false); // the library list must be visible to show the row; the search keeps its query for later
    setTab("sources");
    setRightCollapsed(false);
    setHighlightedSource(id);
    setDetailId(null);
    setSourcesView(activeDoc && attachments.some((a) => a.documentId === activeDoc.id && a.sourceId === id) ? "document" : "library");
    setTimeout(() => {
      const row = document.getElementById(`source-${id}`);
      // Not on the visible page of a long list: open its detail instead.
      if (row) row.scrollIntoView({ behavior: "smooth", block: "center" });
      else setDetailId(id);
    }, 60);
    setTimeout(() => setHighlightedSource((cur) => (cur === id ? null : cur)), 2200);
  };

  /** Opens a source's detail view in the right panel, e.g. from the Library page. */
  const openSourceDetail = (id: string) => {
    closeResearch(false);
    setTab("sources");
    setRightCollapsed(false);
    setSourcesView("library");
    setDetailId(id);
  };

  const submitSource = (input: SourceInput): SourceErrors | null => {
    if (sourceForm?.mode === "edit") {
      const result = updateSource(sources, sourceForm.id, input, Date.now());
      if (!result.ok) return result.errors;
      if (result.sources !== sources) {
        setSources(result.sources);
        scheduleSave();
      }
      return null;
    }
    const result = createSource(sources, input, Date.now());
    if (!result.ok) return result.errors;
    setSources(result.sources);
    setTab("sources");
    setRightCollapsed(false);
    setSourcesView("library");
    setDetailId(result.source.id);
    scheduleSave();
    return null;
  };

  /** Soft delete: the record, its attachments and every citation of it are kept so it can be restored. */
  const removeSource = (id: string) => {
    setSources((s) => softDeleteSource(s, id, Date.now()));
    setDetailId((cur) => (cur === id ? null : cur));
    setCard(null);
    scheduleSave();
  };

  const finishRestore = (id: string) => {
    setSources((s) => restoreSource(s, id));
    scheduleSave();
  };

  /** Restoring can bring back a duplicate of a source added since. Show the match and let the user decide. */
  const restoreDeletedSource = (id: string) => {
    const gone = sourceMap.get(id);
    if (!gone) return;
    const matches = findDuplicates(sources, { title: gone.title, year: gone.year, doi: gone.doi }, { excludeId: id });
    if (matches.length > 0) setRestoreCheck({ id, matches });
    else finishRestore(id);
  };

  /* ---------- evidence ---------- */

  const isCitableSource = (id: string) => {
    const s = sourceMap.get(id);
    return !!s && s.deletedAt === undefined;
  };

  const submitEvidence = (input: EvidenceInput, opts: { addToDocument: boolean; relink: boolean }): EvidenceErrors | null => {
    const now = Date.now();
    if (evidenceForm?.mode === "edit") {
      const { sourceId, ...rest } = input;
      let result = updateEvidence(evidence, evidenceForm.id, rest, now);
      if (result.ok && opts.relink) result = relinkEvidence(result.evidence, evidenceForm.id, sourceId, isCitableSource, now);
      if (!result.ok) return result.errors;
      setEvidence(result.evidence);
    } else {
      const capture = evidenceForm?.mode === "add" ? evidenceForm.capture : undefined;
      const result = createEvidence(evidence, capture ? { ...input, pdf: { fileId: capture.fileId, page: capture.page } } : input, isCitableSource, now);
      if (!result.ok) return result.errors;
      if (capture) setReaderNotice(`Evidence saved from page ${capture.page}. It is in the Evidence tab${opts.addToDocument && activeDoc ? ` and linked to “${activeDoc.title}”` : ""}; nothing was added to your text.`);
      setEvidence(result.evidence);
      if (opts.addToDocument && activeDoc) setEvidenceLinks((l) => linkEvidence(l, activeDoc.id, result.record.id, now));
    }
    scheduleSave();
    return null;
  };

  const removeEvidence = (id: string) => {
    setEvidence((list) => deleteEvidence(list, id));
    setEvidenceLinks((l) => removeEvidenceLinks(l, id));
    scheduleSave();
  };

  const toggleEvidenceLink = (id: string) => {
    if (!activeDoc) return;
    const docId = activeDoc.id;
    setEvidenceLinks((l) => (isEvidenceLinked(l, docId, id) ? unlinkEvidence(l, docId, id) : linkEvidence(l, docId, id, Date.now())));
    scheduleSave();
  };

  /** Inserts evidence text, and a citation only when asked. Returns what happened, for the panel to announce. */
  const insertEvidenceText = (id: string, withCitation: boolean): string => {
    const e = evidence.find((x) => x.id === id);
    if (!e || !editor || !activeDoc) return "Open a document to insert evidence.";
    if (withCitation && evidenceSourceState(e, lookup) !== "ok") return "The source is deleted or missing, so no citation was inserted. Restore or relink it first.";
    insertEvidence(editor, e, { withCitation });
    setEvidenceLinks((l) => linkEvidence(l, activeDoc.id, e.id, Date.now()));
    scheduleSave();
    return withCitation ? `Inserted into “${activeDoc.title}” with a citation to its source.` : `Inserted into “${activeDoc.title}”. No citation was added.`;
  };

  /* ---------- PDFs ---------- */

  const evidenceCountForPdf = (fileId: string) => evidence.filter((e) => e.pdf?.fileId === fileId).length;
  const libraryReady = pdfLib.status === "ready";

  /** Imports a file for an existing source, or creates the source first. The new source is kept only if the PDF imported. */
  const importPdfFile = async (file: File, target: ImportTarget): Promise<ImportResult> => {
    let sourceId: string;
    let created: Source | null = null;
    if (target.kind === "new") {
      const made = createSource(sources, target.input, Date.now());
      if (!made.ok) return { ok: false, reason: "source", message: "Check the new source's details.", errors: made.errors };
      created = made.source;
      sourceId = made.source.id;
    } else {
      if (!isCitableSource(target.sourceId)) return { ok: false, reason: "source", message: "That source is not in your library.", errors: { general: "That source is not in your library." } };
      sourceId = target.sourceId;
    }
    const out = await pdfLib.importFile(file, sourceId);
    if (out.ok && created) {
      const keep = created;
      setSources((list) => (list.some((x) => x.id === keep.id) ? list : [...list, keep]));
      scheduleSave();
    }
    return out;
  };

  const openPdf = (fileId: string, page = 1, excerpt?: string) => {
    setReaderNotice("");
    setReader({ fileId, page, excerpt });
  };

  /** From a hit of the library-wide search: the page it is on, with the query applied and that match active. */
  const openSearchHit = (h: GlobalHit, query: string) => {
    if (!pdfLib.files.some((f) => f.id === h.fileId)) return; // removed since the search ran: nothing to open
    setReaderNotice("");
    setReader({ fileId: h.fileId, page: h.page, query, match: { page: h.page, index: h.index } });
  };

  /** From an evidence record to the page it was captured from. Never opens a different file than the one it names. */
  const openEvidencePdf = (e: Evidence) => {
    if (e.pdf && pdfLib.files.some((f) => f.id === e.pdf!.fileId)) openPdf(e.pdf.fileId, e.pdf.page, e.excerpt);
  };

  /* ---------- research search navigation ---------- */

  /** To the evidence record in the Evidence tab. The search stays open, so the Sources tab returns to it. */
  const openEvidenceFromSearch = (id: string) => {
    setTab("evidence");
    setRightCollapsed(false);
    setEvidenceFocus({ id, nonce: Date.now() });
  };

  const openEvidencePdfById = (id: string) => {
    const e = evidence.find((x) => x.id === id);
    if (e) openEvidencePdf(e);
  };

  /** A live source opens its detail (Back returns to the search). A deleted one is shown under Deleted sources, never restored. */
  const openSourceFromSearch = (id: string, state: SourceState) => {
    if (state === "active") {
      setRightCollapsed(false);
      setDetailId(id);
      return;
    }
    closeResearch(false);
    setRightCollapsed(false);
    setDetailId(null);
    setSourcesView("library");
    setHighlightedSource(id);
    setTimeout(() => document.getElementById(`source-${id}`)?.scrollIntoView({ behavior: "smooth", block: "center" }), 60);
    setTimeout(() => setHighlightedSource((cur) => (cur === id ? null : cur)), 2200);
  };

  const captureFromPdf = (c: PdfCapture) => {
    if (!reader) return;
    const file = pdfLib.files.find((f) => f.id === reader.fileId);
    if (!file) return;
    setReaderNotice("");
    setEvidenceForm({ mode: "add", capture: { fileId: file.id, page: c.page, sourceId: file.sourceId, text: c.text } });
  };

  const attachToActive = (id: string) => {
    if (!activeDoc) return;
    const docId = activeDoc.id;
    setAttachments((a) => attachSource(a, docId, id, Date.now()));
    scheduleSave();
  };

  /** Refused while the document still cites the source, so a citation is never left without its attachment. */
  const detachFromActive = (id: string): string | null => {
    if (!activeDoc) return null;
    const result = detachSource(attachments, activeDoc.id, id, htmlByDoc[activeDoc.id] ?? activeDoc.content);
    if (!result.ok) return `Still cited ${result.count} time${result.count === 1 ? "" : "s"} in this document. Remove those citations first.`;
    if (result.attachments !== attachments) {
      setAttachments(result.attachments);
      scheduleSave();
    }
    return null;
  };

  /** How many times, and in how many documents, a source is cited. Reads the latest HTML of every document. */
  const usageOf = (id: string) =>
    citationUsage(projects.flatMap((p) => p.documents.map((d) => ({ id: d.id, content: htmlRef.current[d.id] ?? d.content }))), id);

  const usedIn = (id: string): UsedIn[] =>
    documentsForSource(attachments, id).flatMap((docId) => {
      const found = findDocument(projects, docId);
      return found ? [{ documentId: docId, title: found.doc.title, project: found.project.name, citations: countCitations(htmlByDoc[docId] ?? found.doc.content, id) }] : [];
    });

  const liveSources = useMemo(() => activeSources(sources), [sources]);
  const removedSources = useMemo(() => deletedSources(sources), [sources]);
  const attachedHere = useMemo(
    () => (activeDoc ? sourcesForDocument(attachments, sources, activeDoc.id) : []),
    [attachments, sources, activeDoc],
  );
  const attachedIds = useMemo(() => new Set(attachedHere.map((s) => s.id)), [attachedHere]);

  const wordCounts = useMemo(() => {
    const out: Record<string, number> = {};
    for (const p of projects) for (const d of p.documents) out[d.id] = countWords(htmlByDoc[d.id] ?? d.content);
    return out;
  }, [projects, htmlByDoc]);

  const citationCount = countCitations(htmlByDoc[activeDoc?.id ?? ""] ?? "");

  /* ---------- AI Chat (M4-B) ---------- */

  /** The latest research, read when a question is sent (never cached). The project boundary is applied in lib/ai. */
  const getResearchSnapshot = (): ResearchSnapshot => {
    const l = latest.current;
    return {
      projects: l.projects,
      activeDocId: l.activeDocId,
      html: htmlRef.current,
      sources: l.sources,
      attachments: l.attachments,
      evidence: l.evidence,
      evidenceLinks: l.evidenceLinks,
      files: pdfLib.files,
      readPages: pdfLib.readPages,
    };
  };

  /** The full selected text (the panel shows a 280-character copy). */
  const getEditorSelection = () => {
    if (!editor) return "";
    const { from, to, empty } = editor.state.selection;
    return empty ? "" : editor.state.doc.textBetween(from, to, "\n");
  };

  /** Scrolls to the paragraph of the open document that starts like `quote`. False when it cannot be found. */
  const findInDocument = (documentId: string, quote: string) => {
    if (!editor || activeDoc?.id !== documentId) return false;
    // Citations are written out as text in the snapshot, but are nodes in the editor: match the words before the first one.
    const needle = quote.replace(/…$/, "").split("(")[0].replace(/\s+/g, " ").trim().slice(0, 80);
    if (needle.length < 8) return false;
    let found: number | null = null;
    editor.state.doc.descendants((node, pos) => {
      if (found !== null) return false;
      if (node.isTextblock && node.textContent.replace(/\s+/g, " ").includes(needle)) {
        found = pos;
        return false;
      }
    });
    if (found === null) return false;
    editor.chain().focus().setTextSelection((found as number) + 1).scrollIntoView().run();
    return true;
  };

  const chatPanel: AIChatPanelProps = {
    projectId: activeProject.id,
    documentId: activeDoc?.id ?? null,
    documentTitle: activeDoc?.title ?? null,
    documentIds: projects.flatMap((p) => p.documents.map((d) => d.id)),
    getSnapshot: getResearchSnapshot,
    getSelection: getEditorSelection,
    pdfLibrary: pdfLib.status,
    selectionText,
    library: {
      sources,
      evidence,
      files: pdfLib.files,
      filesReady: libraryReady,
      documentExists: (id) => projects.some((p) => p.documents.some((d) => d.id === id)),
    },
    write: {
      insertContent: (content) => {
        if (!editor || !activeDoc) return false;
        insertAiContent(editor, content);
        return true;
      },
      insertCitation: (sourceId, page) => {
        if (!editor || !activeDoc) return false;
        insertCitation(editor, [sourceId], "parenthetical", page !== undefined ? { [sourceId]: String(page) } : {});
        return true;
      },
      aiPassages: () => (editor ? aiPassages(editor) : []),
      reveal: (from) => editor?.chain().focus().setTextSelection(from + 1).scrollIntoView().run(),
      clearAiPassages: (ranges) => {
        if (editor) clearAiAssisted(editor, ranges);
      },
    },
    nav: {
      openPdf: (fileId, page, quote) => {
        if (pdfLib.files.some((f) => f.id === fileId)) openPdf(fileId, page, quote?.replace(/…$/, ""));
      },
      openEvidence: (id) => {
        openEvidenceFromSearch(id);
        setReturnToChat(true);
      },
      openSource: (id, state) => {
        if (state === "active") showSource(id);
        else openSourceFromSearch(id, "deleted");
        setReturnToChat(true);
      },
      findInDocument,
    },
  };

  const sidebarOpen = !leftCollapsed;
  const rightOpen = !rightCollapsed;

  return (
    <div className="flex h-dvh w-full overflow-hidden bg-bg text-fg">
      {/* Backdrop for overlay panels on small screens */}
      {(sidebarOpen || rightOpen) && (
        <button
          type="button"
          aria-label="Close panels"
          onClick={() => { setLeftCollapsed(true); setRightCollapsed(true); }}
          className="fixed inset-0 z-30 bg-black/50 lg:hidden"
        />
      )}

      <aside
        aria-label="Navigation and documents"
        aria-hidden={!sidebarOpen}
        inert={!sidebarOpen}
        className={`fixed inset-y-0 left-0 z-40 w-[264px] shrink-0 border-r border-line bg-surface transition-[margin,transform] duration-200 max-lg:top-12 lg:static lg:z-auto ${
          sidebarOpen ? "translate-x-0 lg:ml-0" : "-translate-x-full lg:ml-[-264px] lg:translate-x-0"
        }`}
      >
        <Sidebar
          projects={projects}
          activeDocId={activeDoc?.id ?? null}
          creatingIn={creatingIn}
          activeNav={nav}
          onNavigate={navigate}
          onSelectDoc={openDoc}
          onNewProject={newProject}
          onOpenProject={openProject}
          onStartCreate={startCreate}
          onCancelCreate={() => setCreatingIn(null)}
          onCreateDocument={createDoc}
          onRenameDocument={renameDoc}
          onDeleteDocument={deleteDoc}
          onOpenAccount={() => setAccountOpen(true)}
          account={account.me?.backend ? account.me.account : null}
        />
      </aside>

      <main className="flex min-w-0 flex-1 flex-col bg-bg">
        <EditorHeader
          projectName={nav === "writing" ? activeProject.name : "Scholara"}
          title={nav === "writing" ? (activeDoc?.title ?? "No document") : { home: "Home", library: "Library", highlights: "Highlights", insights: "Insights", writing: "" }[nav]}
          saveStatus={saveStatus}
          sync={{ status: sync.status, message: sync.message, onClick: () => (sync.status === "unauthorized" ? setAccountOpen(true) : void sync.syncNow()) }}
          autocomplete={autocomplete}
          onToggleAutocomplete={() => setAutocomplete((a) => !a)}
          leftCollapsed={leftCollapsed}
          rightCollapsed={rightCollapsed}
          onToggleLeft={() => setLeftCollapsed(!leftCollapsed)}
          onToggleRight={() => setRightCollapsed(!rightCollapsed)}
        />
        {nav === "writing" && !activeDoc ? (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
            <FilePlus size={24} className="text-muted" />
            <h1 className="font-serif text-xl font-semibold">No documents in {activeProject.name}</h1>
            <p className="max-w-xs text-sm text-muted">Create a document to start writing, or pick another project from the sidebar.</p>
            <button type="button" onClick={() => startCreate(activeProject.id)} className="mt-1 flex h-9 items-center gap-2 rounded-md border border-line px-4 text-[13px] font-medium text-fg transition-colors hover:bg-elevated">
              <FilePlus size={15} /> New Document
            </button>
          </div>
        ) : nav === "writing" ? (
          <>
            <EditorToolbar editor={editor} sources={liveSources} attachedIds={attachedIds} />
            <DocumentEditor editor={editor} onCitationClick={showCitation} onScroll={handleEditorScroll} />
            <footer className="flex h-7 shrink-0 items-center justify-between border-t border-line px-4 text-[11px] text-muted">
              <span>{wordCount.toLocaleString()} words</span>
              <span className="hidden sm:inline">{autocomplete ? "Tab to accept suggestion" : "Autocomplete off"}</span>
            </footer>
          </>
        ) : (
          <SectionView section={nav} projects={projects} sources={liveSources} wordCounts={wordCounts} citationCount={citationCount} onOpenDoc={openDoc} onOpenSource={openSourceDetail} onAddSource={() => setSourceForm({ mode: "add" })} />
        )}
      </main>

      <aside
        aria-label="Research assistant"
        aria-hidden={!rightOpen}
        inert={!rightOpen}
        // As an overlay (below xl) it starts under the 48px header, so the header's hide button stays reachable.
        className={`fixed inset-y-0 right-0 z-40 w-[360px] max-w-[92vw] shrink-0 border-l border-line bg-surface transition-[margin,transform] duration-200 max-xl:top-12 xl:static xl:z-auto ${
          rightOpen ? "translate-x-0 xl:mr-0" : "translate-x-full xl:mr-[-360px] xl:translate-x-0"
        }`}
      >
        <RightPanel
          tab={tab}
          onTabChange={(t) => {
            setReturnToChat(false);
            setTab(t);
          }}
          returnToChat={returnToChat}
          onBackToChat={() => {
            setReturnToChat(false);
            setTab("chat");
          }}
          outline={outline}
          activeOutlineId={activeOutlineId}
          onOutlineSelect={goToOutlineItem}
          sourcesPanel={{
            pdf: {
              status: pdfLib.status,
              filesFor: (id) => pdfsForSource(pdfLib.files, id),
              progress: pdfLib.progress,
              evidenceCount: evidenceCountForPdf,
              onImport: (sourceId) => setImportDialog({ sourceId }),
              onOpen: (id) => openPdf(id),
              onOpenHit: openSearchHit,
              onRemove: pdfLib.removeFile,
              onRetry: pdfLib.retryExtraction,
              impactOf: (id) => deletionImpact(id, pdfLib.files, evidence),
              removalOf: (f) => removalImpact(f, evidence, sources),
              allFiles: pdfLib.files,
              unattached: libraryReady ? unattachedFiles(pdfLib.files, sources) : [],
              leftovers: pdfLib.leftovers,
              onCleanLeftovers: pdfLib.cleanLeftovers,
            },
            sources: liveSources,
            deleted: removedSources,
            attachedHere,
            hasActiveDoc: !!activeDoc,
            citesHere: (id) => countCitations(htmlByDoc[activeDoc?.id ?? ""] ?? "", id),
            view: sourcesView,
            onViewChange: setSourcesView,
            detailId,
            onDetail: setDetailId,
            highlightedId: highlightedSource,
            onAdd: (prefillTitle) => setSourceForm({ mode: "add", prefillTitle }),
            onEdit: (id) => setSourceForm({ mode: "edit", id }),
            onDelete: removeSource,
            onRestore: restoreDeletedSource,
            onAttach: attachToActive,
            onDetach: detachFromActive,
            usageOf,
            usedIn,
            research: {
              search: research,
              evidence,
              onOpenEvidence: openEvidenceFromSearch,
              onOpenEvidencePdf: openEvidencePdfById,
              onOpenSource: openSourceFromSearch,
            },
          }}
          evidencePanel={{
            document: activeDoc ? { id: activeDoc.id, title: activeDoc.title } : null,
            evidence,
            links: evidenceLinks,
            lookup,
            canInsert: !!editor && !!activeDoc,
            onAdd: () => setEvidenceForm({ mode: "add" }),
            onEdit: (id) => setEvidenceForm({ mode: "edit", id }),
            onDelete: removeEvidence,
            onToggleLink: toggleEvidenceLink,
            onInsert: insertEvidenceText,
            onOpenSource: showSource,
            onRestoreSource: restoreDeletedSource,
            pdf: {
              stateOf: (e) => pdfRefState(e.pdf, pdfLib.files, libraryReady),
              fileOf: (e) => (e.pdf ? pdfLib.files.find((f) => f.id === e.pdf!.fileId) : undefined),
              onOpen: openEvidencePdf,
            },
            focus: evidenceFocus,
            onFocusHandled: () => setEvidenceFocus(null),
          }}
          referencesPanel={{
            hasActiveDoc: !!activeDoc,
            html: htmlByDoc[activeDoc?.id ?? ""] ?? "",
            lookup,
            onEdit: (id) => setSourceForm({ mode: "edit", id }),
            onRestore: restoreDeletedSource,
            onViewSource: showSource,
          }}
          chatPanel={chatPanel}
        />
      </aside>

      {sourceForm && (
        <SourceFormDialog
          mode={sourceForm.mode}
          initial={sourceForm.mode === "edit" ? sources.find((x) => x.id === sourceForm.id) : undefined}
          prefillTitle={sourceForm.mode === "add" ? sourceForm.prefillTitle : undefined}
          sources={sources}
          onSubmit={submitSource}
          onRestore={restoreDeletedSource}
          onOpenExisting={openSourceDetail}
          onClose={() => setSourceForm(null)}
        />
      )}

      {account.me?.backend && account.me.account && (
        <GuestClaimPrompt account={account.me.account} getLibrary={currentLibrary} prepareRestore={prepareRestore} />
      )}

      {accountOpen && (
        <AccountDialog
          onClose={() => { setAccountOpen(false); setGoogleResult(null); }}
          getLibrary={currentLibrary}
          prepareRestore={prepareRestore}
          sync={sync}
          action={emailAction}
          googleResult={googleResult}
          onAccountChange={account.refresh}
        />
      )}
      {importDialog && (
        <PdfImportDialog
          sources={liveSources}
          attachedIds={attachedIds}
          presetSourceId={importDialog.sourceId}
          libraryStatus={pdfLib.status}
          libraryProblem={pdfLib.problem}
          onImport={importPdfFile}
          onOpenPdf={(id) => openPdf(id)}
          onClose={() => setImportDialog(null)}
        />
      )}

      {reader && (() => {
        const file = pdfLib.files.find((f) => f.id === reader.fileId);
        if (!file) return null; // removed while open: the reader goes with it
        return (
          <PdfReaderDialog
            key={file.id}
            file={file}
            source={sourceMap.get(file.sourceId)}
            initialPage={reader.page}
            highlight={reader.excerpt}
            initialQuery={reader.query}
            initialMatch={reader.match}
            progress={pdfLib.progress[file.id]}
            readBytes={pdfLib.readBytes}
            readPages={pdfLib.readPages}
            externalNotice={readerNotice}
            onRetryExtraction={() => pdfLib.retryExtraction(file.id)}
            onCapture={captureFromPdf}
            onRestoreSource={() => restoreDeletedSource(file.sourceId)}
            onViewSource={() => { setReader(null); showSource(file.sourceId); }}
            onClose={() => setReader(null)}
          />
        );
      })()}

      {evidenceForm && (
        <EvidenceFormDialog
          mode={evidenceForm.mode}
          initial={evidenceForm.mode === "edit" ? evidence.find((x) => x.id === evidenceForm.id) : undefined}
          defaultSourceId={evidenceForm.mode === "add" ? evidenceForm.capture?.sourceId : undefined}
          prefill={evidenceForm.mode === "add" && evidenceForm.capture ? ({ excerpt: evidenceForm.capture.text, pages: String(evidenceForm.capture.page) } satisfies Partial<EvidenceFormValues>) : undefined}
          lockSource={evidenceForm.mode === "add" && !!evidenceForm.capture}
          pdfNote={(() => {
            const ref = evidenceForm.mode === "add" ? evidenceForm.capture : evidence.find((x) => x.id === evidenceForm.id)?.pdf;
            if (!ref) return undefined;
            const page = "page" in ref ? ref.page : 0;
            const file = pdfLib.files.find((f) => f.id === ref.fileId);
            return file ? `Captured from “${file.filename}”, PDF page ${page}.` : `Captured from a PDF that has been removed, PDF page ${page}.`;
          })()}
          sources={liveSources}
          lookup={lookup}
          attachedIds={attachedIds}
          documentTitle={activeDoc?.title ?? null}
          onSubmit={submitEvidence}
          onClose={() => setEvidenceForm(null)}
        />
      )}

      {card && editor && (() => {
        const pos = citationPos(editor, card.el);
        const node = pos === null ? null : editor.state.doc.nodeAt(pos);
        if (!node) return null;
        return (
          <CitationCard
            data={citationData(node.attrs)}
            lookup={lookup}
            sources={liveSources}
            attachedIds={attachedIds}
            anchorEl={card.el}
            onChange={updateCitation}
            onClose={closeCard}
            onViewSource={showSource}
            onRestore={restoreDeletedSource}
          />
        );
      })()}

      {restoreCheck && (
        <ConfirmDialog
          title={`Restore “${sourceMap.get(restoreCheck.id)?.title ?? "this source"}”?`}
          description={`A source in your library already matches this deleted one. Restoring it creates a second record. Cancel to keep things as they are, or restore it if it really is a separate source.`}
          confirmLabel="Restore anyway"
          variant="primary"
          onConfirm={() => { finishRestore(restoreCheck.id); setRestoreCheck(null); }}
          onCancel={() => setRestoreCheck(null)}
        >
          <ul aria-label="Matching sources" className="mt-3 space-y-1.5">
            {restoreCheck.matches.map(({ source, reason }) => (
              <li key={source.id} className="rounded-md border border-line bg-surface p-2">
                <p className="text-xs font-medium text-fg">{source.title}</p>
                <p className="text-[11px] text-muted">
                  {[authorsLine(source), source.year].filter(Boolean).join(" · ")}
                  {source.doi ? ` · ${source.doi}` : ""}
                </p>
                <p className="mt-0.5 text-[11px] font-medium text-amber-200">{reason === "doi" ? "Same DOI" : "Same title and year"}</p>
              </li>
            ))}
          </ul>
        </ConfirmDialog>
      )}
    </div>
  );
}
