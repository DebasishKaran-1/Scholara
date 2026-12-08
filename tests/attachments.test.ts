import { describe, expect, it } from "vitest";
import {
  attachCitedSources, attachSource, detachSource, documentsForSource, isAttached,
  reconcileAttachments, removeDocumentAttachments, sourcesForDocument,
} from "../lib/attachments";
import { INITIAL_ATTACHMENTS, INITIAL_PROJECT, INITIAL_SOURCES } from "../lib/mock-data";
import { softDeleteSource } from "../lib/sources";
import { att, cite, project, src, T0 } from "./helpers";

describe("attaching", () => {
  it("attaches once; repeating changes nothing and keeps the same array", () => {
    const one = attachSource([], "d1", "S1", T0);
    expect(one).toEqual([att("d1", "S1")]);
    expect(attachSource(one, "d1", "S1", T0 + 99)).toBe(one);
  });

  it("lets one source be attached to many documents, and one document to many sources", () => {
    let a = attachSource([], "d1", "S1", T0);
    a = attachSource(a, "d2", "S1", T0);
    a = attachSource(a, "d1", "S2", T0);
    expect(documentsForSource(a, "S1")).toEqual(["d1", "d2"]);
    expect(isAttached(a, "d1", "S2")).toBe(true);
    expect(isAttached(a, "d2", "S2")).toBe(false);
  });

  it("does not mutate its input", () => {
    const before = [att("d1", "S1")];
    attachSource(before, "d2", "S1", T0);
    expect(before).toEqual([att("d1", "S1")]);
  });
});

describe("detaching", () => {
  const a = [att("d1", "S1"), att("d2", "S1"), att("d1", "S2")];

  it("removes only that relationship when the document does not cite the source", () => {
    const r = detachSource(a, "d1", "S1", "<p>no citations</p>");
    expect(r).toEqual({ ok: true, attachments: [att("d2", "S1"), att("d1", "S2")] });
  });

  it("refuses while the document still cites the source, reporting how many citations", () => {
    expect(detachSource(a, "d1", "S1", `<p>${cite("S1")}${cite("S1")}</p>`)).toEqual({ ok: false, reason: "cited", count: 2 });
  });

  it("a citation of a different source does not block detaching", () => {
    expect(detachSource(a, "d1", "S1", `<p>${cite("S2")}</p>`).ok).toBe(true);
  });

  it("is idempotent when already detached", () => {
    const r = detachSource(a, "d2", "S2", "");
    expect(r.ok && r.attachments).toBe(a);
  });
});

describe("document deletion", () => {
  it("removes only that document's attachments", () => {
    const a = [att("d1", "S1"), att("d2", "S1"), att("d1", "S2")];
    expect(removeDocumentAttachments(a, "d1")).toEqual([att("d2", "S1")]);
    expect(removeDocumentAttachments(a, "nope")).toBe(a);
  });
});

describe("sources for a document", () => {
  const lib = [src("S1"), src("S2"), src("S3")];
  const a = [att("d1", "S3", 30), att("d1", "S1", 10), att("d2", "S2", 20)];

  it("lists attached sources in attachment order", () => {
    expect(sourcesForDocument(a, lib, "d1").map((s) => s.id)).toEqual(["S1", "S3"]);
  });

  it("hides deleted sources from the normal list but can include them", () => {
    const del = softDeleteSource(lib, "S1", T0);
    expect(sourcesForDocument(a, del, "d1").map((s) => s.id)).toEqual(["S3"]);
    expect(sourcesForDocument(a, del, "d1", { includeDeleted: true }).map((s) => s.id)).toEqual(["S1", "S3"]);
  });

  it("skips rows whose source no longer exists", () => {
    expect(sourcesForDocument([att("d1", "gone")], lib, "d1")).toEqual([]);
  });
});

describe("citation-driven attachment (insertion and pasting)", () => {
  const lib = [src("S1"), src("S2"), src("src-x")];

  it("attaches a cited source that was not attached", () => {
    expect(attachCitedSources([], "d1", `<p>${cite("S1")}</p>`, lib, T0)).toEqual([att("d1", "S1")]);
  });

  it("is idempotent: inserting the same citation many times never duplicates the relationship", () => {
    let a = attachCitedSources([], "d1", cite("S1"), lib, T0);
    const again = attachCitedSources(a, "d1", `${cite("S1")}${cite("S1")}${cite("S1")}`, lib, T0 + 50);
    expect(again).toBe(a);
    expect(a.filter((r) => r.sourceId === "S1")).toHaveLength(1);
    a = attachCitedSources(a, "d1", cite("S1"), lib, T0);
    expect(a).toHaveLength(1);
  });

  it("attaches to the destination when a fragment is pasted from another document, keeping the source identity", () => {
    const source = attachCitedSources([], "origin", cite("src-x", "Lovelace 2020"), lib, T0);
    const pasted = `<p>copied ${cite("src-x", "Lovelace 2020")} and ${cite("S2")}</p>`;
    const dest = attachCitedSources(source, "dest", pasted, lib, T0 + 1);
    expect(dest.filter((r) => r.documentId === "dest").map((r) => r.sourceId).sort()).toEqual(["S2", "src-x"]);
    expect(dest.filter((r) => r.documentId === "origin")).toEqual([att("origin", "src-x")]);
  });

  it("leaves a citation to an unresolvable id alone: no attachment, no substitution", () => {
    expect(attachCitedSources([], "d1", cite("ghost"), lib, T0)).toEqual([]);
  });

  it("still attaches a soft-deleted source so restoring brings the relationship back", () => {
    const del = softDeleteSource(lib, "S1", T0);
    expect(attachCitedSources([], "d1", cite("S1"), del, T0)).toEqual([att("d1", "S1")]);
  });

  it("detaching is blocked afterwards for as long as the citation stays", () => {
    const a = attachCitedSources([], "d1", cite("S1"), lib, T0);
    expect(detachSource(a, "d1", "S1", cite("S1")).ok).toBe(false);
    expect(detachSource(a, "d1", "S1", "<p></p>").ok).toBe(true);
  });
});

describe("reconciling the whole tree", () => {
  const lib = [src("S1"), src("S2")];
  const tree = [project("p", { d1: cite("S1"), d2: `${cite("S1")}${cite("S2")}`, d3: "<p></p>" })];

  it("adds every attachment a citation requires", () => {
    const r = reconcileAttachments([], tree, lib, T0);
    expect(r.map((x) => `${x.documentId}:${x.sourceId}`).sort()).toEqual(["d1:S1", "d2:S1", "d2:S2"]);
  });

  it("keeps attachments that are not cited, since attached does not mean cited", () => {
    const r = reconcileAttachments([att("d3", "S2")], tree, lib, T0);
    expect(isAttached(r, "d3", "S2")).toBe(true);
  });

  it("drops rows pointing at a missing document or source", () => {
    const r = reconcileAttachments([att("gone", "S1"), att("d3", "gone"), att("d3", "S1")], tree, lib, T0);
    expect(r.some((x) => x.documentId === "gone" || x.sourceId === "gone")).toBe(false);
    expect(isAttached(r, "d3", "S1")).toBe(true);
  });

  it("is stable: a second pass returns the same array", () => {
    const once = reconcileAttachments([], tree, lib, T0);
    expect(reconcileAttachments(once, tree, lib, T0 + 1)).toBe(once);
  });

  it("does not attach citations that match no record", () => {
    expect(reconcileAttachments([], [project("p", { d: cite("ghost") })], lib, T0)).toEqual([]);
  });

  it("gives the seed project the attachments its citations need", () => {
    const lit = INITIAL_ATTACHMENTS.filter((x) => x.documentId === "literature-review").map((x) => x.sourceId).sort();
    expect(lit).toEqual(["S1", "S2", "S3"]);
    expect(reconcileAttachments(INITIAL_ATTACHMENTS, [INITIAL_PROJECT], INITIAL_SOURCES, T0)).toBe(INITIAL_ATTACHMENTS);
  });
});
