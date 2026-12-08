import type { SourceInput } from "./sources";
import type { Author, Source, SourceType } from "./types";

/** Form state for adding or editing a source. Everything is text, exactly as typed. */
export interface FormValues {
  type: SourceType;
  title: string;
  authors: { given: string; family: string }[];
  containerTitle: string;
  year: string;
  doi: string;
  url: string;
  abstract: string;
  volume: string;
  issue: string;
  pages: string;
  pageCount: string;
  publisher: string;
}

export const TYPE_LABELS: Record<SourceType, string> = {
  "journal-article": "Journal article",
  "conference-paper": "Conference paper",
  book: "Book",
  "book-chapter": "Book chapter",
  thesis: "Thesis or dissertation",
  report: "Report",
  website: "Web page",
  preprint: "Preprint",
  other: "Other",
};

export const emptyForm = (): FormValues => ({
  type: "journal-article",
  title: "",
  authors: [{ given: "", family: "" }],
  containerTitle: "",
  year: "",
  doi: "",
  url: "",
  abstract: "",
  volume: "",
  issue: "",
  pages: "",
  pageCount: "",
  publisher: "",
});

export function formFromSource(s: Source): FormValues {
  return {
    type: s.type,
    title: s.title,
    authors: s.authors.length ? s.authors.map((a) => ({ given: a.given ?? "", family: a.family })) : [{ given: "", family: "" }],
    containerTitle: s.containerTitle ?? "",
    year: s.year !== undefined ? String(s.year) : "",
    doi: s.doi ?? "",
    url: s.url ?? "",
    abstract: s.abstract ?? "",
    volume: s.volume ?? "",
    issue: s.issue ?? "",
    pages: s.pages ?? "",
    pageCount: s.pageCount !== undefined ? String(s.pageCount) : "",
    publisher: s.publisher ?? "",
  };
}

/** A blank number box is "no value". Text that is not a number becomes NaN so validation reports it. */
const num = (v: string): number | null => (v.trim() === "" ? null : Number(v.trim()));

export function toInput(v: FormValues): SourceInput {
  const authors: Author[] = v.authors.map((a) => (a.given.trim() ? { given: a.given, family: a.family } : { family: a.family }));
  return {
    type: v.type,
    title: v.title,
    authors,
    containerTitle: v.containerTitle,
    year: num(v.year),
    doi: v.doi,
    url: v.url,
    abstract: v.abstract,
    volume: v.volume,
    issue: v.issue,
    pages: v.pages,
    pageCount: num(v.pageCount),
    publisher: v.publisher,
  };
}

export type OptionalField = "containerTitle" | "volume" | "issue" | "pages" | "publisher" | "doi" | "url";

/** Which optional fields matter for a source type, with type-appropriate labels. */
export function fieldsFor(type: SourceType): Partial<Record<OptionalField, string>> {
  switch (type) {
    case "journal-article":
      return { containerTitle: "Journal", volume: "Volume", issue: "Issue", pages: "Pages", doi: "DOI", url: "URL" };
    case "conference-paper":
      return { containerTitle: "Conference or proceedings", volume: "Volume", pages: "Pages", publisher: "Publisher", doi: "DOI", url: "URL" };
    case "book":
      return { publisher: "Publisher", doi: "DOI", url: "URL" };
    case "book-chapter":
      return { containerTitle: "Book title", pages: "Pages", publisher: "Publisher", doi: "DOI", url: "URL" };
    case "thesis":
      return { publisher: "Institution", url: "URL", doi: "DOI" };
    case "report":
      return { publisher: "Organisation", url: "URL", doi: "DOI" };
    case "website":
      return { containerTitle: "Website name", publisher: "Publisher", url: "URL" };
    case "preprint":
      return { containerTitle: "Repository", doi: "DOI", url: "URL" };
    default:
      return { containerTitle: "Publication", volume: "Volume", issue: "Issue", pages: "Pages", publisher: "Publisher", doi: "DOI", url: "URL" };
  }
}

/**
 * Optional fields to show: the ones relevant to the type, plus any other field that already holds a
 * value, so switching type never hides (or silently discards) something the user entered.
 */
export function visibleFields(v: FormValues): [OptionalField, string][] {
  const relevant = fieldsFor(v.type);
  const all = fieldsFor("other");
  const order: OptionalField[] = ["containerTitle", "volume", "issue", "pages", "publisher", "doi", "url"];
  return order.flatMap((k) => {
    if (relevant[k]) return [[k, relevant[k] as string] as [OptionalField, string]];
    if (v[k].trim() && all[k]) return [[k, all[k] as string] as [OptionalField, string]];
    return [];
  });
}

/** Moves one author up or down, preserving every other position. Out-of-range moves change nothing. */
export function moveAuthor<T>(list: T[], index: number, direction: -1 | 1): T[] {
  const to = index + direction;
  if (index < 0 || index >= list.length || to < 0 || to >= list.length) return list;
  const next = [...list];
  [next[index], next[to]] = [next[to], next[index]];
  return next;
}

export const isDirty = (a: FormValues, b: FormValues): boolean => JSON.stringify(a) !== JSON.stringify(b);
