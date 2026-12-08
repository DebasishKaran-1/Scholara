import { afterEach, describe, expect, it, vi } from "vitest";
import {
  activeSources, sourceBadge, authorsLine, citationLabel, createSource, deletedSources, findDuplicates, fromLegacySource,
  normaliseDoi, normaliseTitle, normaliseUrl, parseAuthorName, parseSource, restoreSource, softDeleteSource, updateSource,
} from "../lib/sources";
import type { Source } from "../lib/types";
import { src, T0 } from "./helpers";

const must = (r: ReturnType<typeof createSource>) => {
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r;
};

afterEach(() => vi.restoreAllMocks());

describe("creating sources", () => {
  it("accepts a title alone and omits every other field", () => {
    const { source, sources } = must(createSource([], { title: "  A   lone  title " }, T0));
    expect(sources).toEqual([source]);
    expect(source.title).toBe("A lone title");
    expect(source.type).toBe("other");
    expect(source.authors).toEqual([]);
    expect(source.createdAt).toBe(T0);
    expect(source.updatedAt).toBe(T0);
    expect(Object.keys(source).sort()).toEqual(["authors", "createdAt", "id", "title", "type", "updatedAt"]);
    expect(source.id).toMatch(/^src-[0-9a-f]{8}$/);
  });

  it("stores every field, normalises the DOI and preserves author order", () => {
    const { source } = must(
      createSource(
        [],
        {
          type: "journal-article",
          title: "Deep learning",
          authors: [
            { given: "Yann", family: "LeCun" },
            { family: "OpenAI" },
            { given: "Geoffrey", family: "Hinton" },
          ],
          containerTitle: "Nature",
          year: 2015,
          doi: "https://doi.org/10.1038/NATURE14539",
          url: "https://www.nature.com/articles/nature14539",
          abstract: "An abstract.",
          volume: "521",
          issue: "7553",
          pages: "436-444",
          pageCount: 9,
          publisher: "Springer",
        },
        T0,
      ),
    );
    expect(source.doi).toBe("10.1038/nature14539");
    expect(source.authors.map((a) => a.family)).toEqual(["LeCun", "OpenAI", "Hinton"]);
    expect(source.authors[1]).toEqual({ family: "OpenAI" });
    expect(source).toMatchObject({ containerTitle: "Nature", year: 2015, volume: "521", issue: "7553", pages: "436-444", pageCount: 9, publisher: "Springer" });
  });

  it("drops untouched blank author rows but rejects an author with no family name", () => {
    const ok = must(createSource([], { title: "T", authors: [{ family: "" }, { given: "", family: "  " }, { family: "Solo" }] }, T0));
    expect(ok.source.authors).toEqual([{ family: "Solo" }]);
    const bad = createSource([], { title: "T", authors: [{ given: "Orphan", family: "" }] }, T0);
    expect(bad).toEqual({ ok: false, errors: { authors: expect.any(String) } });
  });

  it.each([
    ["empty title", { title: "   " }, "title"],
    ["over-long title", { title: "x".repeat(501) }, "title"],
    ["malformed DOI", { title: "T", doi: "not a doi" }, "doi"],
    ["non-http URL", { title: "T", url: "ftp://example.com/x" }, "url"],
    ["URL without scheme", { title: "T", url: "example.com" }, "url"],
    ["year too early", { title: "T", year: 999 }, "year"],
    ["year far in the future", { title: "T", year: 2100 }, "year"],
    ["fractional year", { title: "T", year: 2020.5 }, "year"],
    ["zero page count", { title: "T", pageCount: 0 }, "pageCount"],
    ["abstract over the storage guard", { title: "T", abstract: "a".repeat(20001) }, "abstract"],
  ] as const)("rejects %s", (_name, input, field) => {
    const r = createSource([], input, T0);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.keys(r.errors)).toContain(field);
  });

  it("accepts an abstract right at the limit", () => {
    expect(createSource([], { title: "T", abstract: "a".repeat(20000) }, T0).ok).toBe(true);
  });

  it("treats an empty year, DOI and URL as absent, not as errors", () => {
    const { source } = must(createSource([], { title: "T", year: null, doi: "  ", url: "" }, T0));
    expect(source.year).toBeUndefined();
    expect(source.doi).toBeUndefined();
    expect(source.url).toBeUndefined();
  });

  it("does not mutate the input array", () => {
    const before = [src("S1")];
    const snapshot = JSON.stringify(before);
    createSource(before, { title: "New" }, T0);
    expect(JSON.stringify(before)).toBe(snapshot);
  });

  it("never reissues an id, even one belonging to a soft-deleted source", () => {
    const deleted = { ...src("src-aaaaaaaa"), deletedAt: T0 };
    const uuid = vi.spyOn(crypto, "randomUUID");
    uuid.mockReturnValueOnce("aaaaaaaa-0000-0000-0000-000000000000").mockReturnValueOnce("bbbbbbbb-0000-0000-0000-000000000000");
    const { source } = must(createSource([deleted], { title: "Fresh" }, T0));
    expect(source.id).toBe("src-bbbbbbbb");
    expect(uuid).toHaveBeenCalledTimes(2);
  });

  it("does not reuse S-numbers: deleting the highest legacy source and adding another gives a new id", () => {
    const lib = softDeleteSource([src("S1"), src("S2"), src("S3"), src("S4")], "S4", T0);
    const { source } = must(createSource(lib, { title: "Next" }, T0));
    expect(["S1", "S2", "S3", "S4"]).not.toContain(source.id);
  });
});

describe("updating sources", () => {
  const lib = [src("a", { title: "Old" }), src("b")];

  it("replaces fields, bumps updatedAt, keeps id and createdAt, touches nothing else", () => {
    const r = updateSource(lib, "a", { title: "New", authors: [{ family: "Turing" }], year: 1950 }, T0 + 5000);
    if (!r.ok) throw new Error("expected ok");
    expect(r.source).toMatchObject({ id: "a", title: "New", year: 1950, createdAt: T0, updatedAt: T0 + 5000 });
    expect(r.source.authors).toEqual([{ family: "Turing" }]);
    expect(r.sources[1]).toBe(lib[1]);
  });

  it("clears a field that is submitted blank", () => {
    const r = updateSource([src("a", { doi: "10.1000/x" })], "a", { title: "T", doi: "" }, T0 + 1);
    if (!r.ok) throw new Error("expected ok");
    expect(r.source.doi).toBeUndefined();
  });

  it("is a no-op, with no timestamp change, when nothing differs", () => {
    const r = updateSource(lib, "a", { type: "journal-article", title: "Old", authors: [{ given: "Ada", family: "Lovelace" }], year: 2020 }, T0 + 9999);
    if (!r.ok) throw new Error("expected ok");
    expect(r.sources).toBe(lib);
    expect(r.source.updatedAt).toBe(T0);
  });

  it("reports validation errors and leaves the library alone", () => {
    expect(updateSource(lib, "a", { title: "" }, T0)).toEqual({ ok: false, errors: { title: expect.any(String) } });
  });

  it("refuses unknown and deleted sources", () => {
    expect(updateSource(lib, "zzz", { title: "x" }, T0).ok).toBe(false);
    const del = softDeleteSource(lib, "a", T0);
    const r = updateSource(del, "a", { title: "x" }, T0);
    expect(r).toEqual({ ok: false, errors: { general: expect.stringContaining("Restore") } });
  });
});

describe("soft deletion and restoration", () => {
  const lib = [src("a", { doi: "10.1000/a" }), src("b")];

  it("hides a deleted source from the active list but keeps its full record", () => {
    const after = softDeleteSource(lib, "a", T0 + 10);
    expect(activeSources(after).map((s) => s.id)).toEqual(["b"]);
    expect(after).toHaveLength(2);
    expect(after.find((s) => s.id === "a")).toEqual({ ...lib[0], deletedAt: T0 + 10 });
    expect(deletedSources(after).map((s) => s.id)).toEqual(["a"]);
  });

  it("restores the exact original record", () => {
    const restored = restoreSource(softDeleteSource(lib, "a", T0 + 10), "a");
    expect(restored).toEqual(lib);
    expect("deletedAt" in restored[0]).toBe(false);
  });

  it("lists the most recently deleted first", () => {
    const after = softDeleteSource(softDeleteSource(lib, "a", T0 + 1), "b", T0 + 2);
    expect(deletedSources(after).map((s) => s.id)).toEqual(["b", "a"]);
  });

  it("is idempotent and ignores unknown ids", () => {
    const once = softDeleteSource(lib, "a", T0 + 1);
    expect(softDeleteSource(once, "a", T0 + 99)).toBe(once);
    expect(restoreSource(lib, "a")).toBe(lib);
    expect(softDeleteSource(lib, "zzz", T0)).toBe(lib);
    expect(restoreSource(lib, "zzz")).toBe(lib);
  });

  it("does not mutate its input", () => {
    const snapshot = JSON.stringify(lib);
    softDeleteSource(lib, "a", T0);
    restoreSource(softDeleteSource(lib, "a", T0), "a");
    expect(JSON.stringify(lib)).toBe(snapshot);
  });
});

describe("duplicate detection", () => {
  const lib: Source[] = [
    src("doi1", { title: "Deep Learning", doi: "10.1038/nature14539", year: 2015 }),
    src("ty1", { title: "Attention Is All You Need!", year: 2017 }),
    src("noyear", { title: "Untimed paper", year: undefined }),
  ];

  it("matches by DOI regardless of case, prefix or whitespace", () => {
    for (const doi of ["10.1038/NATURE14539", "https://doi.org/10.1038/nature14539", "doi: 10.1038/nature14539", " http://dx.doi.org/10.1038/Nature14539 "]) {
      expect(findDuplicates(lib, { title: "Something else", year: 1999, doi })).toEqual([{ source: lib[0], reason: "doi" }]);
    }
  });

  it("falls back to normalised title plus year", () => {
    expect(findDuplicates(lib, { title: "attention is   all you need", year: 2017 })).toEqual([{ source: lib[1], reason: "title-year" }]);
    expect(findDuplicates(lib, { title: "Attentión is all you need", year: 2017 })).toHaveLength(1);
  });

  it("does not match the same title in a different year", () => {
    expect(findDuplicates(lib, { title: "Attention Is All You Need", year: 2018 })).toEqual([]);
  });

  it("never matches on title alone when either side has no year", () => {
    expect(findDuplicates(lib, { title: "Untimed paper" })).toEqual([]);
    expect(findDuplicates(lib, { title: "Untimed paper", year: 2020 })).toEqual([]);
    expect(findDuplicates(lib, { title: "Attention Is All You Need" })).toEqual([]);
  });

  it("reports DOI and title matches without listing the same source twice", () => {
    const r = findDuplicates(lib, { title: "Deep Learning", year: 2015, doi: "10.1038/nature14539" });
    expect(r).toEqual([{ source: lib[0], reason: "doi" }]);
  });

  it("excludes the record being edited", () => {
    expect(findDuplicates(lib, { title: "Deep Learning", year: 2015 }, { excludeId: "doi1" })).toEqual([]);
  });

  it("ignores deleted sources unless asked", () => {
    const del = softDeleteSource(lib, "doi1", T0);
    expect(findDuplicates(del, { doi: "10.1038/nature14539" })).toEqual([]);
    expect(findDuplicates(del, { doi: "10.1038/nature14539" }, { includeDeleted: true })).toHaveLength(1);
  });

  it("only reports: creating an intentional duplicate still succeeds", () => {
    const input = { title: "Deep Learning", year: 2015, doi: "10.1038/nature14539" };
    expect(findDuplicates(lib, input)).toHaveLength(1);
    const r = createSource(lib, input, T0);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.sources).toHaveLength(4);
  });

  it("normalises titles", () => {
    expect(normaliseTitle("  Héllo,   WORLD: a-b! ")).toBe("hello world a b");
  });
});

describe("normalisation helpers", () => {
  it("normalises DOIs and rejects non-DOIs", () => {
    expect(normaliseDoi("10.1000/ABC")).toBe("10.1000/abc");
    expect(normaliseDoi("nonsense")).toBeUndefined();
    expect(normaliseDoi("")).toBeUndefined();
    expect(normaliseDoi(undefined)).toBeUndefined();
  });
  it("accepts only http(s) URLs", () => {
    expect(normaliseUrl(" https://example.com/a ")).toBe("https://example.com/a");
    expect(normaliseUrl("javascript:alert(1)")).toBeUndefined();
    expect(normaliseUrl("example.com")).toBeUndefined();
  });
  it("splits a free-text name at the last space", () => {
    expect(parseAuthorName("Yann LeCun")).toEqual({ given: "Yann", family: "LeCun" });
    expect(parseAuthorName("Tom B. Brown")).toEqual({ given: "Tom B.", family: "Brown" });
    expect(parseAuthorName("Plato")).toEqual({ family: "Plato" });
    expect(parseAuthorName("   ")).toBeNull();
  });
  it("shows the old tag for migrated ids and a short code for new ones", () => {
    expect(sourceBadge("S3")).toBe("S3");
    expect(sourceBadge("src-3f9a1c2e")).toBe("3F9A");
  });
  it("builds display strings", () => {
    expect(authorsLine({ authors: [{ given: "A", family: "B" }, { family: "Org" }] })).toBe("A B, Org");
    expect(citationLabel(src("S2"))).toBe("S2");
    expect(citationLabel(src("src-1", { year: 2021 }))).toBe("Lovelace 2021");
    expect(citationLabel(src("src-1", { authors: [], year: undefined, title: "A very long title indeed here" }))).toBe("A very long title indeed");
  });
});

describe("reading stored records", () => {
  it("round-trips a created source through JSON and parseSource", () => {
    const { source } = must(createSource([], { title: "T", authors: [{ given: "A", family: "B" }], year: 2001, doi: "10.1000/x", pageCount: 3 }, T0));
    expect(parseSource(JSON.parse(JSON.stringify(source)), 0)).toEqual(source);
  });

  it("keeps the soft-delete marker", () => {
    const s = { ...src("a"), deletedAt: T0 + 3 };
    expect(parseSource(JSON.parse(JSON.stringify(s)), 0)?.deletedAt).toBe(T0 + 3);
  });

  it.each([null, 5, "x", {}, { id: "a" }, { id: "a", title: "T" }, { id: "", title: "T", authors: [] }, { id: "a", title: " ", authors: [] }, { id: "a", title: "T", authors: [{ given: "x" }] }])(
    "rejects an untrustworthy record: %j",
    (bad) => expect(parseSource(bad, T0)).toBeNull(),
  );

  it("falls back for missing timestamps and an unknown type", () => {
    const s = parseSource({ id: "a", title: "T", authors: [], type: "mystery" }, T0 + 7);
    expect(s).toMatchObject({ type: "other", createdAt: T0 + 7, updatedAt: T0 + 7 });
  });

  describe("upgrading a version 1 or 2 record", () => {
    const legacy = {
      id: "S1", title: "Deep Learning", authors: ["Yann LeCun", "Yoshua Bengio"], year: 2015,
      venue: "Nature", abstract: "Abstract.", pages: 9,
    };

    it("keeps the id and converts the fields", () => {
      expect(fromLegacySource(legacy, T0)).toEqual({
        id: "S1", type: "journal-article", title: "Deep Learning",
        authors: [{ given: "Yann", family: "LeCun" }, { given: "Yoshua", family: "Bengio" }],
        containerTitle: "Nature", year: 2015, abstract: "Abstract.", pageCount: 9, createdAt: T0, updatedAt: T0,
      });
    });

    it("infers a conference paper from the venue", () => {
      expect(fromLegacySource({ ...legacy, venue: "Advances in Neural Information Processing Systems" }, T0)?.type).toBe("conference-paper");
      expect(fromLegacySource({ ...legacy, venue: "NAACL-HLT" }, T0)?.type).toBe("conference-paper");
      expect(fromLegacySource({ ...legacy, venue: "Somewhere obscure" }, T0)?.type).toBe("other");
    });

    it("drops the placeholders the old form wrote, which are not real metadata", () => {
      const s = fromLegacySource({ ...legacy, venue: "Manually added", abstract: "No abstract provided." }, T0)!;
      expect(s.containerTitle).toBeUndefined();
      expect(s.abstract).toBeUndefined();
      expect(s.type).toBe("other");
    });

    it("rejects records with no usable id, title or authors list", () => {
      expect(fromLegacySource({ ...legacy, id: 3 }, T0)).toBeNull();
      expect(fromLegacySource({ ...legacy, title: "" }, T0)).toBeNull();
      expect(fromLegacySource({ ...legacy, authors: "Yann" }, T0)).toBeNull();
    });
  });
});
