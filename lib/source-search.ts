import { normaliseTitle } from "./sources";
import type { Source } from "./types";

/** Search text per source record. Records are immutable, so a WeakMap keeps this valid and cheap on large libraries. */
const haystacks = new WeakMap<Source, string>();

function haystack(s: Source): string {
  let h = haystacks.get(s);
  if (h === undefined) {
    h = normaliseTitle([s.title, ...s.authors.map((a) => `${a.given ?? ""} ${a.family}`), s.year ?? "", s.doi ?? "", s.containerTitle ?? ""].join(" "));
    haystacks.set(s, h);
  }
  return h;
}

/** Every word of the query must appear somewhere in the title, authors, year, DOI or publication. Case, accents and punctuation are ignored. */
export function matchesQuery(s: Source, query: string): boolean {
  const terms = normaliseTitle(query).split(" ").filter(Boolean);
  if (terms.length === 0) return true;
  const h = haystack(s);
  return terms.every((t) => h.includes(t));
}
