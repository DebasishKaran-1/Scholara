import { describe, expect, it } from "vitest";
import { contentHash, localCounts, localToWire, mergeCloudIntoLocal, type LocalLibrary } from "../lib/store/cloud";
import { emptyWire } from "../lib/sync/wire";
import { att, project, src, T0 } from "./helpers";

const local = (): LocalLibrary => ({
  projects: [project("p1", { d1: '<p>Text <span data-citation="S1" role="button">[S1]</span></p>' })],
  sources: [src("S1")],
  attachments: [att("d1", "S1")],
  evidence: [{ id: "ev-1", sourceId: "S1", type: "finding", excerpt: "x", notes: "", tags: [], origin: "manual", createdAt: T0, updatedAt: T0 }],
  evidenceLinks: [{ documentId: "d1", evidenceId: "ev-1", addedAt: T0 }],
});

describe("local to wire", () => {
  it("preserves every id, relationship and document text unchanged", () => {
    const w = localToWire(local());
    expect(w.projects.map((p) => p.id)).toEqual(["p1"]);
    expect(w.documents[0]).toMatchObject({ id: "d1", projectId: "p1", content: local().projects[0].documents[0].content });
    expect(w.sources[0].id).toBe("S1");
    expect(w.attachments[0]).toMatchObject({ documentId: "d1", sourceId: "S1" });
    expect(w.evidence[0].id).toBe("ev-1");
    expect(w.evidenceLinks[0]).toMatchObject({ documentId: "d1", evidenceId: "ev-1" });
    expect(w.pdfFiles).toEqual([]);
  });
  it("counts live sources only", () => {
    const l = local();
    l.sources.push(src("S2", { deletedAt: 5 }));
    expect(localCounts(l)).toEqual({ projects: 1, documents: 1, sources: 1, evidence: 1 });
  });
  it("hashes equal text equally and different text differently", () => {
    expect(contentHash("a")).toBe(contentHash("a"));
    expect(contentHash("a")).not.toBe(contentHash("b"));
  });
});

describe("merge cloud into local", () => {
  it("adds what only the cloud has and keeps what only the device has", () => {
    const cloud = { ...emptyWire(), sources: [{ ...src("S9"), rev: 4 }], evidence: [{ id: "ev-9", sourceId: "S9", type: "note" as const, excerpt: "c", notes: "", tags: [], origin: "manual" as const, createdAt: T0, updatedAt: T0, rev: 5 }] };
    const r = mergeCloudIntoLocal(local(), cloud);
    expect(r.library.sources.map((s) => s.id).sort()).toEqual(["S1", "S9"]);
    expect(r.library.evidence.map((e) => e.id).sort()).toEqual(["ev-1", "ev-9"]);
    expect(r.added).toMatchObject({ sources: 1, evidence: 1 });
    expect(JSON.stringify(r.library)).not.toContain('"rev"');
  });
  it("a record on both sides takes the newer one", () => {
    const cloud = { ...emptyWire(), sources: [{ ...src("S1", { title: "Renamed in cloud", updatedAt: T0 + 100 }), rev: 1 }] };
    expect(mergeCloudIntoLocal(local(), cloud).library.sources[0].title).toBe("Renamed in cloud");
    const older = { ...emptyWire(), sources: [{ ...src("S1", { title: "Old", updatedAt: T0 - 100 }), rev: 1 }] };
    expect(mergeCloudIntoLocal(local(), older).library.sources[0].title).not.toBe("Old");
  });
  it("a document that differs on both sides keeps both; the older becomes a conflicted copy, and merging again adds nothing", () => {
    const cloud = { ...emptyWire(), projects: [{ id: "p1", name: "p1", createdAt: T0, updatedAt: T0 }], documents: [{ id: "d1", projectId: "p1", title: "d1", content: "<p>cloud text</p>", createdAt: T0, updatedAt: T0 + 500 }] };
    const r = mergeCloudIntoLocal(local(), cloud);
    const docs = r.library.projects[0].documents;
    expect(docs.find((d) => d.id === "d1")!.content).toBe("<p>cloud text</p>");
    const copy = docs.find((d) => d.id === r.conflictedCopies[0].copyId)!;
    expect(copy.title).toContain("(conflicted copy)");
    expect(copy.content).toContain("data-citation");
    const again = mergeCloudIntoLocal(r.library, cloud);
    expect(again.conflictedCopies).toEqual([]);
    expect(again.library.projects[0].documents).toHaveLength(2);
  });
  it("a cloud tombstone removes a record the device has not edited since, and spares one it has", () => {
    const cloud = { ...emptyWire(), evidence: [{ ...local().evidence[0], deletedAt: T0 + 10, updatedAt: T0 + 10, rev: 1 }], attachments: [{ documentId: "d1", sourceId: "S1", addedAt: T0, deletedAt: T0 + 10, rev: 1 }] };
    const r = mergeCloudIntoLocal(local(), cloud);
    expect(r.library.evidence).toHaveLength(0);
    expect(r.library.attachments).toHaveLength(0);
    const edited = local();
    edited.evidence[0].updatedAt = T0 + 50;
    expect(mergeCloudIntoLocal(edited, cloud).library.evidence).toHaveLength(1);
  });
  it("does not change the input", () => {
    const l = local();
    const before = JSON.stringify(l);
    mergeCloudIntoLocal(l, { ...emptyWire(), sources: [{ ...src("S5"), rev: 1 }] });
    expect(JSON.stringify(l)).toBe(before);
  });
});
