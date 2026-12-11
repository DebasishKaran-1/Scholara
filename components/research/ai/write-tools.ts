import type { AiPassage } from "@/components/editor/ai-assisted";

/** What the AI Chat tab may do to the open document (M4-E). Every call is a user click; each write is one undo step. */
export interface WriteTools {
  /** Inserts planned content after the block holding the cursor. False when no document is open. */
  insertContent: (content: object[]) => boolean;
  /** Inserts a citation of the source after the selection (or at the cursor), with the PDF page as locator when known. */
  insertCitation: (sourceId: string, page?: number) => boolean;
  aiPassages: () => AiPassage[];
  reveal: (from: number) => void;
  /** Removes the AI-assisted mark (the text stays). All passages when no ranges are given. */
  clearAiPassages: (ranges?: readonly { from: number; to: number }[]) => void;
}
