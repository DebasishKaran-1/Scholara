import { Extension, Node, mergeAttributes, type Editor } from "@tiptap/core";
import { NodeSelection, Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { normaliseMode, parseCitationIds, parseLocators, serializeCitationIds, serializeLocators, type CitationData } from "@/lib/citation-model";
import { renderCitation, type CitationState, type SourceLookup } from "@/lib/citation-style";

/** Shape of a citation node's attributes. See lib/citation-model.ts. */
type CitationAttrs = { ids: string[]; locators: Record<string, string>; mode: string; label: string | null };

export const citationData = (attrs: Record<string, unknown>): CitationData => {
  const a = attrs as CitationAttrs;
  return { ids: a.ids ?? [], locators: a.locators ?? {}, mode: normaliseMode(a.mode), label: a.label ?? null };
};

export interface CitationOptions {
  /** Finds a source record by id (deleted ones included). Read on every paint, so it is always current. */
  lookup: SourceLookup;
  /** Called when Enter is pressed on a selected citation, so keyboard users can open it. */
  onActivate: (el: HTMLElement) => void;
}

const FALLBACK_STATE_TEXT: Record<CitationState, string> = {
  ok: "",
  deleted: " (deleted source)",
  missing: " (source missing)",
};

/**
 * Inline, atomic citation. It stores identity only: `ids` (the stable source ids, one or more),
 * a `locators` map, and `mode` (parenthetical or narrative). The text the reader sees, such as
 * "(LeCun et al., 2015)", is rendered from the current source records each time, so editing a
 * source updates every citation of it. `label` is a cache written by older versions; it is only
 * shown while the id cannot be resolved and never decides which source is cited.
 */
export const Citation = Node.create<CitationOptions, { views: Set<() => void> }>({
  name: "citation",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  addOptions() {
    return { lookup: () => undefined, onActivate: () => {} };
  },
  addStorage() {
    return { views: new Set<() => void>() };
  },
  addAttributes() {
    return {
      ids: {
        default: [] as string[],
        parseHTML: (el) => parseCitationIds(el.getAttribute("data-citation")),
        renderHTML: (attrs) => ({ "data-citation": serializeCitationIds(attrs.ids ?? []) }),
      },
      locators: {
        default: {} as Record<string, string>,
        parseHTML: (el) => parseLocators(el.getAttribute("data-locators")),
        renderHTML: (attrs) => {
          const json = serializeLocators(attrs.locators ?? {}, attrs.ids ?? []);
          return json ? { "data-locators": json } : {};
        },
      },
      mode: {
        default: "parenthetical",
        parseHTML: (el) => normaliseMode(el.getAttribute("data-mode")),
        renderHTML: (attrs) => (attrs.mode === "narrative" ? { "data-mode": "narrative" } : {}),
      },
      label: {
        default: null,
        parseHTML: (el) => el.getAttribute("data-label"),
        renderHTML: (attrs) => (attrs.label ? { "data-label": attrs.label } : {}),
      },
    };
  },
  parseHTML() {
    return [{ tag: "span[data-citation]" }];
  },
  // The saved HTML carries the identity attributes plus the text as it reads right now, so a copy
  // pasted into another application still reads correctly. The text is never read back.
  renderHTML({ node, HTMLAttributes }) {
    return ["span", mergeAttributes(HTMLAttributes, { role: "button" }), renderCitation(citationData(node.attrs), this.options.lookup).text];
  },
  renderText({ node }) {
    return renderCitation(citationData(node.attrs), this.options.lookup).text;
  },
  addNodeView() {
    const { views } = this.storage;
    return ({ node }) => {
      let current = node;
      const dom = document.createElement("span");
      dom.contentEditable = "false";
      dom.setAttribute("role", "button");
      dom.setAttribute("tabindex", "-1");

      const paint = () => {
        const data = citationData(current.attrs);
        const r = renderCitation(data, this.options.lookup);
        dom.setAttribute("data-citation", serializeCitationIds(data.ids));
        dom.setAttribute("data-state", r.state);
        if (data.mode === "narrative") dom.setAttribute("data-mode", "narrative");
        else dom.removeAttribute("data-mode");
        dom.replaceChildren(
          ...r.segments.map((seg) => {
            if (!seg.italic) return document.createTextNode(seg.text);
            const em = document.createElement("em");
            em.textContent = seg.text;
            return em;
          }),
        );
        const label = `Citation: ${r.text}${FALLBACK_STATE_TEXT[r.state]}`;
        dom.setAttribute("aria-label", label);
        dom.title = r.state === "ok" ? "Click to view or edit this citation" : label.replace("Citation: ", "");
      };
      paint();
      views.add(paint);
      return {
        dom,
        update(next) {
          if (next.type !== current.type) return false;
          current = next;
          paint();
          return true;
        },
        // The view repaints its own text; ProseMirror must not treat that as a document edit.
        ignoreMutation: () => true,
        destroy: () => void views.delete(paint),
      };
    };
  },
  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          // Keyboard access: arrow onto a citation (it becomes the selected node), then Enter opens it.
          handleKeyDown: (view, event) => {
            if (event.key !== "Enter" || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return false;
            const sel = view.state.selection;
            if (!(sel instanceof NodeSelection) || sel.node.type.name !== "citation") return false;
            const el = view.nodeDOM(sel.from);
            if (!(el instanceof HTMLElement)) return false;
            event.preventDefault();
            this.options.onActivate(el);
            return true;
          },
        },
      }),
    ];
  },
});

/** Repaints every citation in the editor from the current library, without touching the document. */
export function refreshCitations(editor: Editor): void {
  const views = (editor.storage as unknown as { citation?: { views: Set<() => void> } }).citation?.views;
  views?.forEach((paint) => paint());
}

/** Document position of the citation whose rendered element is `el`, or null when it is gone. */
export function citationPos(editor: Editor, el: HTMLElement): number | null {
  let found: number | null = null;
  editor.state.doc.descendants((node, pos) => {
    if (found !== null) return false;
    if (node.type.name === "citation" && editor.view.nodeDOM(pos) === el) found = pos;
    return found === null;
  });
  return found;
}

const ghostKey = new PluginKey<{ text: string | null }>("ghost");

const SUGGESTIONS = [
  " Further empirical work is needed to confirm whether these findings generalise across domains.",
  " This distinction is central to understanding how the approaches differ in practice.",
  " Taken together, these studies suggest a gradual convergence on shared architectural principles.",
];

/**
 * Mock inline autocomplete: after a pause at the end of a paragraph, shows
 * ghost text. Tab accepts, Escape dismisses. No model is involved.
 */
export const GhostAutocomplete = Extension.create<unknown, { enabled: boolean }>({
  name: "ghostAutocomplete",
  addStorage() {
    return { enabled: true };
  },
  addCommands() {
    return {
      setAutocomplete:
        (enabled: boolean) =>
        () => {
          this.storage.enabled = enabled;
          return true;
        },
    } as never;
  },
  addProseMirrorPlugins() {
    const options = this.storage;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cursor = 0;
    return [
      new Plugin({
        key: ghostKey,
        state: {
          init: () => ({ text: null }),
          apply(tr, prev) {
            const meta = tr.getMeta(ghostKey);
            if (meta !== undefined) return meta;
            return tr.docChanged || tr.selectionSet ? { text: null } : prev;
          },
        },
        props: {
          decorations(state) {
            const s = ghostKey.getState(state);
            if (!options.enabled || !s?.text) return null;
            const widget = document.createElement("span");
            widget.className = "ghost-suggestion";
            widget.textContent = s.text;
            return DecorationSet.create(state.doc, [Decoration.widget(state.selection.from, widget, { side: 1 })]);
          },
          handleKeyDown(view, event) {
            const s = ghostKey.getState(view.state);
            if (!options.enabled || !s?.text) return false;
            if (event.key === "Tab") {
              view.dispatch(view.state.tr.insertText(s.text).setMeta(ghostKey, { text: null }));
              return true;
            }
            if (event.key === "Escape") {
              view.dispatch(view.state.tr.setMeta(ghostKey, { text: null }));
              return true;
            }
            return false;
          },
        },
        view() {
          return {
            update(view, prevState) {
              if (!options.enabled) return;
              if (view.state.doc.eq(prevState.doc)) return;
              clearTimeout(timer);
              const { $from, empty } = view.state.selection;
              if (!empty || !$from.parent.isTextblock || $from.parent.type.name !== "paragraph") return;
              const atEnd = $from.parentOffset === $from.parent.content.size;
              if (!atEnd || $from.parent.textContent.trim().length < 40) return;
              cursor = view.state.selection.from;
              timer = setTimeout(() => {
                if (view.isDestroyed || view.state.selection.from !== cursor) return;
                const text = SUGGESTIONS[$from.parent.textContent.length % SUGGESTIONS.length];
                view.dispatch(view.state.tr.setMeta(ghostKey, { text }));
              }, 1200);
            },
            destroy() {
              clearTimeout(timer);
            },
          };
        },
      }),
    ];
  },
});

// Stepping bounds for the toolbar's text-size +/- buttons. Base matches .scholara-prose's own font-size (1.0625rem),
// so the first click away from the stylesheet default feels continuous rather than jumping to an unrelated value.
export const FONT_SIZE_BASE = 17;
export const FONT_SIZE_STEP = 2;
export const FONT_SIZE_MIN = 12;
export const FONT_SIZE_MAX = 48;
