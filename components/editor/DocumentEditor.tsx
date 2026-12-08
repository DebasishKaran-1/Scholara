"use client";
import { EditorContent, type Editor } from "@tiptap/react";

interface Props {
  editor: Editor | null;
  onCitationClick: (el: HTMLElement) => void;
  onScroll: (el: HTMLElement) => void;
}

export default function DocumentEditor({ editor, onCitationClick, onScroll }: Props) {
  return (
    <div
      data-editor-scroll
      className="min-h-0 flex-1 overflow-y-auto border-t border-transparent transition-colors focus-within:border-accent/40"
      onScroll={(e) => onScroll(e.currentTarget)}
      onClick={(e) => {
        const el = (e.target as HTMLElement).closest<HTMLElement>("[data-citation]");
        if (el) onCitationClick(el);
      }}
    >
      {editor ? (
        <div className="mx-auto w-full max-w-[44rem] px-6 pb-40 pt-12 sm:px-10">
          <EditorContent editor={editor} />
        </div>
      ) : (
        <div className="mx-auto max-w-[44rem] space-y-4 px-10 pt-12" aria-busy="true">
          <div className="h-9 w-2/3 animate-pulse rounded bg-surface" />
          <div className="h-4 w-full animate-pulse rounded bg-surface" />
          <div className="h-4 w-5/6 animate-pulse rounded bg-surface" />
        </div>
      )}
    </div>
  );
}
