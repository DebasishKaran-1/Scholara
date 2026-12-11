# M4-E implementation record (E1 and E2)

Approved scope: E1 and E2 only (roadmap R8). E3 and E4 are not implemented and need separate approval.

## E1: insert an answer or synthesis into the document
- A button **Insert into document** appears on every finished AI answer and synthesis. One click, one undo step, after the paragraph holding the cursor.
- `lib/ai/insert/plan.ts` (pure) builds editor content from the stored message:
  - a citation whose `ref.sourceId` resolves to a live source becomes a real `citation` node for that source id, with the PDF page as locator; citations at one position merge into one node;
  - a citation without a source (the user's own draft) or whose source is gone is plain text with a visible note ("not linked to a source"), never a node that points nowhere;
  - synthesis sections become level-3 headings;
  - all inserted text, headings and citations carry the `aiAssisted` mark.
- `components/editor/ai-assisted.ts`: the mark (saved as `<span data-ai-assisted>`, does not extend when typing), `aiPassages`, `clearAiAssisted`, `insertAiContent`. The list **AI-assisted text in this document** in the AI Chat tab shows each passage, scrolls to it, and removes the mark per passage or for all (the text stays).
- Acceptance: E1-AC1 (property test over 300 random messages: every produced citation id resolves; output validates against the real schema), E1-AC2 (e2e: the rest of the document is byte-identical, one undo removes it, redo restores it), E1-AC3 (e2e: the mark survives save and reload; list and remove work).

## E2: claim-to-evidence finder
- Mode **Find evidence** in the AI Chat tab. Select a sentence, **Use my selection**, **Find evidence**. Each match shows its source label, class, the passage, the words it shares (or "Similar in meaning" with semantic search on), **Insert citation** (a real citation node after the selection, with the PDF page as locator) and **Open**.
- `lib/ai/finder/find.ts`: project boundary (`applyProjectBoundary`), the M4 passage collector, research classes only (the user's draft and notes are never offered as evidence), the keyword ranker (or the M5 hybrid ranker when switched on). No network request; works with AI off.
- E2-AC1: on the labelled fixture of 30 paraphrased queries over 12 passages, the right passage is in the top 3 for **30/30** (threshold 70%). The fixture is easy; the harder M5 set is the better benchmark.
- E2-AC2: asserted by a unit test (fetch is never called) and the e2e (no request recorded).

## Not done / limitations
- Inserted AI text is later treated as the user's own draft when it is retrieved as context.
- Insertion goes after the block holding the cursor; a position inside a list or table inserts after the whole top-level block.
- The finder reports word and meaning similarity only; it never says a passage supports the sentence.
- E3 (assisted capture) and E4 (rewrite): not started.
