import type { SourceId } from "./types";

/**
 * Citation identity and citation-specific data. Pure: no React, no DOM, no storage.
 *
 * A citation is an inline marker that points at one or more sources by stable id. It records only
 * what belongs to the citation itself: which sources, a locator per source (such as a page number)
 * and whether it is narrative or parenthetical. Author names and years are never stored here; they
 * are read from the source record each time the citation is rendered (see citation-style.ts).
 */

export type CitationMode = "parenthetical" | "narrative";

export interface CitationData {
  /** Cited sources in the order the user added them. Never empty for a valid citation. */
  ids: SourceId[];
  /** Raw locator text per source id, as typed (for example "5", "12-14" or "Chapter 3"). */
  locators: Record<SourceId, string>;
  mode: CitationMode;
  /**
   * Display text cached by older versions (for example "Turing 1950"). Never used to find a source.
   * It is kept only while the id cannot be resolved, so the reader can see what the citation said.
   */
  label: string | null;
}

export const DEFAULT_MODE: CitationMode = "parenthetical";

/* ---------- attribute (de)serialisation ---------- */

/** `data-citation` holds the ids separated by spaces. A single id is exactly the legacy format. */
export function parseCitationIds(raw: string | null | undefined): SourceId[] {
  if (!raw) return [];
  return [...new Set(raw.split(/\s+/).filter(Boolean))];
}

export const serializeCitationIds = (ids: readonly SourceId[]): string => ids.join(" ");

export function parseLocators(raw: string | null | undefined): Record<SourceId, string> {
  if (!raw) return {};
  try {
    const v: unknown = JSON.parse(raw);
    if (typeof v !== "object" || v === null || Array.isArray(v)) return {};
    const out: Record<string, string> = {};
    for (const [k, val] of Object.entries(v)) if (typeof val === "string" && val.trim()) out[k] = val.trim();
    return out;
  } catch {
    return {};
  }
}

/** Null when there is nothing to store. Locators of sources that are not in `ids` are dropped. */
export function serializeLocators(locators: Record<SourceId, string>, ids: readonly SourceId[]): string | null {
  const kept: Record<string, string> = {};
  for (const id of ids) if (locators[id]?.trim()) kept[id] = locators[id].trim();
  return Object.keys(kept).length > 0 ? JSON.stringify(kept) : null;
}

export const normaliseMode = (v: unknown): CitationMode => (v === "narrative" ? "narrative" : DEFAULT_MODE);

export function newCitation(ids: readonly SourceId[], mode: CitationMode = DEFAULT_MODE): CitationData {
  return { ids: [...new Set(ids)], locators: {}, mode, label: null };
}

/* ---------- editing ---------- */

/** Adds sources that are not already part of the citation. Returns the same object when nothing is new. */
export function addCitationSources(data: CitationData, ids: readonly SourceId[]): CitationData {
  const fresh = [...new Set(ids)].filter((id) => !data.ids.includes(id));
  return fresh.length === 0 ? data : { ...data, ids: [...data.ids, ...fresh] };
}

export type EditResult = { ok: true; data: CitationData } | { ok: false; reason: "last-source" | "not-in-citation" | "already-cited" };

/**
 * Removes one source from the citation. The source itself is untouched. The last source cannot be
 * removed, because a citation with no source has nothing to point at.
 */
export function removeCitationSource(data: CitationData, id: SourceId): EditResult {
  if (!data.ids.includes(id)) return { ok: false, reason: "not-in-citation" };
  if (data.ids.length === 1) return { ok: false, reason: "last-source" };
  const { [id]: _gone, ...locators } = data.locators;
  void _gone;
  return { ok: true, data: { ...data, ids: data.ids.filter((x) => x !== id), locators } };
}

/** Sets or clears the locator of one source. Blank text clears it. */
export function setCitationLocator(data: CitationData, id: SourceId, locator: string): CitationData {
  if (!data.ids.includes(id)) return data;
  const text = locator.trim();
  if ((data.locators[id] ?? "") === text) return data;
  const { [id]: _old, ...rest } = data.locators;
  void _old;
  return { ...data, locators: text ? { ...rest, [id]: text } : rest };
}

/**
 * Points one entry of the citation at a different source, in the same position and with the same
 * locator. Refused when the target is already cited by this citation, so nothing is merged silently.
 */
export function relinkCitationSource(data: CitationData, fromId: SourceId, toId: SourceId): EditResult {
  const at = data.ids.indexOf(fromId);
  if (at === -1) return { ok: false, reason: "not-in-citation" };
  if (fromId === toId) return { ok: true, data };
  if (data.ids.includes(toId)) return { ok: false, reason: "already-cited" };
  const ids = data.ids.map((x, i) => (i === at ? toId : x));
  const { [fromId]: moved, ...rest } = data.locators;
  const locators = moved ? { ...rest, [toId]: moved } : rest;
  // The cached label described the old, unresolved target. It must not be shown for the new one.
  return { ok: true, data: { ...data, ids, locators, label: null } };
}

export const setCitationMode = (data: CitationData, mode: CitationMode): CitationData =>
  data.mode === mode ? data : { ...data, mode };

/* ---------- spacing around an inserted citation ---------- */

/** A parenthetical citation glued to the previous word, as in "field(Smith, 2020)", is never wanted. */
export const needsLeadingSpace = (prevChar: string): boolean => prevChar !== "" && !/[\s(\[“‘"'—–]/.test(prevChar);

/**
 * A narrative citation is followed by a word ("Smith (2020) argues"), so a space is added unless the
 * next character already is one, or is punctuation. A parenthetical citation is followed by the
 * writer's own punctuation, so nothing is added.
 */
export const needsTrailingSpace = (nextChar: string, mode: CitationMode): boolean =>
  mode === "narrative" && !/[\s.,;:!?)\]]/.test(nextChar);
