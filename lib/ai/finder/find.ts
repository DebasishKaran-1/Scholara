import { rankHybrid } from "../rag/rank-hybrid";
import type { SemanticRanker } from "../rag/semantic";
import { applyProjectBoundary } from "../research-context";
import { collectCandidates, type Candidate, type ResearchSnapshot } from "../retrieval/collect";
import { queryTerms, tokenize } from "../retrieval/tokenize";
import { SYNTHESIS_CLASSES } from "../synthesis/select";
import type { PassageClass, PassageKind, PassageRef } from "../types";

/**
 * Claim-to-evidence finder (M4-E, E2). Given a sentence the user wrote, lists the passages of the active project's research
 * that match it best. Deterministic and local: it reuses the keyword ranker of the chat, the project boundary and the passage
 * collector, makes no network request and works with AI off (E2-AC2). It reports similarity of words only; it never says a
 * passage supports the claim.
 */

export const MAX_CLAIM_CHARS = 600;
export const MAX_MATCHES = 5;
export const MAX_QUOTE_CHARS = 320;

export interface EvidenceMatch {
  kind: PassageKind;
  cls?: PassageClass;
  label: string;
  /** The passage as stored, shortened for display. */
  quote: string;
  ref: PassageRef;
  score: number;
  /** Words of the sentence that also occur in the passage (shown so the user can see why it matched). */
  matched: string[];
}

export interface FinderResult {
  claim: string;
  matches: EvidenceMatch[];
  /** The sentence had no searchable words (only common words, numbers of one digit, or nothing). */
  noTerms: boolean;
  /** Research of other projects that was not searched. */
  outsideProject: { sources: number; evidence: number; files: number };
}

const shorten = (t: string, max: number): string => (t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`);

export async function findEvidenceForClaim(snapshot: ResearchSnapshot, rawClaim: string, limit = MAX_MATCHES, semantic?: SemanticRanker): Promise<FinderResult> {
  const claim = rawClaim.replace(/\s+/g, " ").trim().slice(0, MAX_CLAIM_CHARS);
  const terms = queryTerms(claim);
  const bounded = applyProjectBoundary(snapshot);
  if (terms.length === 0) return { claim, matches: [], noTerms: true, outsideProject: bounded.outside };

  const { candidates } = await collectCandidates(bounded.snapshot, "project");
  const research = candidates.filter((c): c is Candidate & { cls: PassageClass } => !!c.cls && SYNTHESIS_CLASSES.has(c.cls));
  const seen = new Set<string>();
  const unique = research.filter((c) => {
    const k = `${c.ref.sourceId}|${c.text}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const ranked = await rankHybrid(claim, unique, bounded.project && semantic ? { semantic, projectId: bounded.project.id } : {});
  const matches = ranked
    .slice(0, limit)
    .map(({ item, score }): EvidenceMatch => {
      const words = new Set(tokenize(`${item.text} ${item.keywords ?? ""}`));
      return { kind: item.kind, cls: item.cls, label: item.label, quote: shorten(item.text, MAX_QUOTE_CHARS), ref: item.ref, score, matched: terms.filter((t) => words.has(t)) };
    });
  return { claim, matches, noTerms: false, outsideProject: bounded.outside };
}
