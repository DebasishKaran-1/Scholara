"use client";
import type { Editor } from "@tiptap/react";
import { useEditorState } from "@tiptap/react";
import { Bold, Italic, Link2, List, ListOrdered, Quote, Redo2, Underline, Undo2, BookMarked, ChevronDown } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import CitationPicker from "@/components/editor/CitationPicker";
import { insertCitation } from "@/components/editor/insert-citation";
import IconButton from "@/components/ui/IconButton";
import type { Source } from "@/lib/types";

const HEADINGS = [
  { value: "p", label: "Paragraph" },
  { value: "1", label: "Heading 1" },
  { value: "2", label: "Heading 2" },
  { value: "3", label: "Heading 3" },
] as const;

function useOutsideClose(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && close();
    const k = (e: KeyboardEvent) => e.key === "Escape" && close();
    document.addEventListener("mousedown", h);
    document.addEventListener("keydown", k);
    return () => {
      document.removeEventListener("mousedown", h);
      document.removeEventListener("keydown", k);
    };
  }, [open, close]);
  return ref;
}

export default function EditorToolbar({ editor, sources, attachedIds }: { editor: Editor | null; sources: Source[]; attachedIds: ReadonlySet<string> }) {
  const [menu, setMenu] = useState<"heading" | "link" | null>(null);
  // The Cite button while the picker is open. Held in state so the popover can anchor to it.
  const [citeAnchor, setCiteAnchor] = useState<HTMLElement | null>(null);
  const [url, setUrl] = useState("");
  const close = () => setMenu(null);
  const ref = useOutsideClose(menu !== null, close);

  const s = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e?.isActive("bold") ?? false,
      italic: e?.isActive("italic") ?? false,
      underline: e?.isActive("underline") ?? false,
      bullet: e?.isActive("bulletList") ?? false,
      ordered: e?.isActive("orderedList") ?? false,
      quote: e?.isActive("blockquote") ?? false,
      link: e?.isActive("link") ?? false,
      level: e?.isActive("heading", { level: 1 }) ? "1" : e?.isActive("heading", { level: 2 }) ? "2" : e?.isActive("heading", { level: 3 }) ? "3" : "p",
      canUndo: e?.can().undo() ?? false,
      canRedo: e?.can().redo() ?? false,
    }),
  });

  if (!editor || !s) return <div className="h-11 shrink-0 border-b border-line" />;
  const chain = () => editor.chain().focus();
  const currentHeading = HEADINGS.find((h) => h.value === s.level)!;

  const setHeading = (v: string) => {
    if (v === "p") chain().setParagraph().run();
    else chain().toggleHeading({ level: Number(v) as 1 | 2 | 3 }).run();
    close();
  };

  const applyLink = () => {
    const href = url.trim();
    if (!href) chain().unsetLink().run();
    else chain().extendMarkRange("link").setLink({ href: /^https?:\/\//.test(href) ? href : `https://${href}` }).run();
    close();
  };

  const divider = <span className="mx-1 h-5 w-px bg-line" aria-hidden />;

  return (
    <div ref={ref} role="toolbar" aria-label="Formatting" className="relative flex h-11 shrink-0 items-center gap-0.5 overflow-x-auto border-b border-line px-3">
      <IconButton label="Undo" hint="Undo (⌘Z)" disabled={!s.canUndo} onClick={() => chain().undo().run()}><Undo2 size={16} /></IconButton>
      <IconButton label="Redo" hint="Redo (⇧⌘Z)" disabled={!s.canRedo} onClick={() => chain().redo().run()}><Redo2 size={16} /></IconButton>
      {divider}
      <div className="relative">
        <button
          type="button"
          aria-haspopup="listbox"
          title="Text style"
          aria-expanded={menu === "heading"}
          onClick={() => setMenu(menu === "heading" ? null : "heading")}
          className="flex h-8 w-32 items-center justify-between rounded-md px-2.5 text-xs font-medium text-fg hover:bg-elevated"
        >
          {currentHeading.label}
          <ChevronDown size={14} className="text-muted" />
        </button>
        {menu === "heading" && (
          <ul role="listbox" className="absolute left-0 top-9 z-30 w-40 rounded-md border border-line bg-elevated p-1 shadow-lg">
            {HEADINGS.map((h) => (
              <li key={h.value} role="option" aria-selected={h.value === s.level}>
                <button type="button" onClick={() => setHeading(h.value)} className={`w-full rounded px-2.5 py-1.5 text-left text-xs hover:bg-surface ${h.value === s.level ? "text-accent" : "text-fg"}`}>
                  {h.label}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {divider}
      <IconButton label="Bold" hint="Bold (⌘B)" active={s.bold} onClick={() => chain().toggleBold().run()}><Bold size={16} /></IconButton>
      <IconButton label="Italic" hint="Italic (⌘I)" active={s.italic} onClick={() => chain().toggleItalic().run()}><Italic size={16} /></IconButton>
      <IconButton label="Underline" hint="Underline (⌘U)" active={s.underline} onClick={() => chain().toggleUnderline().run()}><Underline size={16} /></IconButton>
      {divider}
      <IconButton label="Bullet list" hint="Bullet list (⇧⌘8)" active={s.bullet} onClick={() => chain().toggleBulletList().run()}><List size={16} /></IconButton>
      <IconButton label="Numbered list" hint="Numbered list (⇧⌘7)" active={s.ordered} onClick={() => chain().toggleOrderedList().run()}><ListOrdered size={16} /></IconButton>
      <IconButton label="Blockquote" hint="Blockquote (⇧⌘B)" active={s.quote} onClick={() => chain().toggleBlockquote().run()}><Quote size={16} /></IconButton>
      {divider}
      <div className="relative">
        <IconButton
          label="Link"
          active={s.link || menu === "link"}
          onClick={() => {
            setUrl(editor.getAttributes("link").href ?? "");
            setMenu(menu === "link" ? null : "link");
          }}
        >
          <Link2 size={16} />
        </IconButton>
        {menu === "link" && (
          <form
            onSubmit={(e) => { e.preventDefault(); applyLink(); }}
            className="absolute left-0 top-9 z-30 flex w-72 gap-2 rounded-md border border-line bg-elevated p-2 shadow-lg"
          >
            <input
              autoFocus
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="Paste a URL, or leave empty to remove"
              className="min-w-0 flex-1 rounded border border-line bg-surface px-2 py-1 text-xs text-fg placeholder:text-muted/70"
            />
            <button type="submit" className="rounded bg-accent-strong px-2.5 text-xs font-medium text-white hover:bg-accent-strong/90">Apply</button>
          </form>
        )}
      </div>
      <button
        type="button"
        aria-haspopup="dialog"
        title="Insert a citation from your sources"
        aria-expanded={citeAnchor !== null}
        onClick={(e) => { setMenu(null); setCiteAnchor(citeAnchor ? null : e.currentTarget); }}
        className={`flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors ${citeAnchor ? "bg-accent-soft text-accent" : "text-muted hover:bg-elevated hover:text-fg"}`}
      >
        <BookMarked size={15} /> Cite
      </button>
      {citeAnchor && (
        <CitationPicker
          anchor={citeAnchor}
          sources={sources}
          attachedIds={attachedIds}
          onClose={() => { setCiteAnchor(null); editor.commands.focus(); }}
          onInsert={(ids, mode) => { setCiteAnchor(null); insertCitation(editor, ids, mode); }}
        />
      )}
    </div>
  );
}
