import { describe, expect, it } from "vitest";
import type { LocalLibrary } from "../lib/store/cloud";
import { applyPull, applyPushResult, emptySyncState, fingerprint, planPush, type SyncState } from "../lib/store/sync";
import { emptyWire, type PullResult } from "../lib/sync/wire";

const T = 1_700_000_000_000;
const lib = (content = "<p>one</p>"): LocalLibrary => ({
  projects: [{ id: "p1", name: "P", documents: [{ id: "d1", projectId: "p1", title: "D", content, createdAt: T, updatedAt: T }] }],
  sources: [{ id: "S1", type: "book", title: "B", authors: [{ family: "A" }], createdAt: T, updatedAt: T }],
  attachments: [], evidence: [], evidenceLinks: [],
});
const pulled = (over: Partial<PullResult> = {}): PullResult => ({ ...emptyWire(), cursor: 5, ...over });

/** The state of a device that has just synced `l`. */
const agreed = (l: LocalLibrary): SyncState => {
  const plan = planPush(l, emptySyncState(), T);
  const st = emptySyncState();
  for (const chunk of plan.chunks) Object.assign(st, applyPushResult(l, st, plan.sent, chunk, [], T).state);
  return st;
};

describe("sync core", () => {
  it("sends everything on a first sync, parents before children, and nothing once agreed", () => {
    const plan = planPush(lib(), emptySyncState(), T);
    expect(plan.chunks.flatMap((c) => c.projects.map((p) => p.id))).toEqual(["p1"]);
    expect(plan.chunks[0].documents[0].baseRev).toBeUndefined();
    expect(planPush(lib(), agreed(lib()), T).chunks).toEqual([]);
  });
  it("sends only what changed, with the document's base revision", () => {
    const st = { ...agreed(lib()), revs: { "documents:d1": 7 } };
    const plan = planPush(lib("<p>two</p>"), st, T + 1);
    expect(plan.chunks).toHaveLength(1);
    expect(plan.chunks[0].documents).toEqual([expect.objectContaining({ id: "d1", baseRev: 7 })]);
    expect(plan.chunks[0].sources).toEqual([]);
  });
  it("sends a deletion for a record that was synced and is now gone", () => {
    const l = lib();
    const st = agreed(l);
    const gone = { ...l, sources: [] };
    const plan = planPush(gone, st, T + 9);
    expect(plan.chunks[0].sources).toEqual([expect.objectContaining({ id: "S1", deletedAt: T + 9 })]);
    expect(plan.sent.get("sources:S1")).toBeNull();
  });
  it("takes a remote edit when the local copy has not changed, and ignores an echo of its own push", () => {
    const l = lib();
    const st = agreed(l);
    const remote = { id: "d1", projectId: "p1", title: "D", content: "<p>remote</p>", createdAt: T, updatedAt: T + 5, rev: 3 };
    const r = applyPull(l, pulled({ documents: [remote] }), st, T + 10);
    expect(r.library.projects[0].documents[0].content).toBe("<p>remote</p>");
    expect(r.changedDocuments).toEqual(["d1"]);
    const echo = applyPull(lib("<p>typed since</p>"), pulled({ documents: [{ ...remote, content: "<p>one</p>" }] }), st, T + 10);
    expect(echo.conflictedCopies).toEqual([]);
    expect(echo.library.projects[0].documents[0].content).toBe("<p>typed since</p>");
  });
  it("keeps both texts when both sides edited, and records the server revision", () => {
    const st = agreed(lib());
    const remote = { id: "d1", projectId: "p1", title: "D", content: "<p>remote</p>", createdAt: T, updatedAt: T + 5, rev: 9 };
    const r = applyPull(lib("<p>local</p>"), pulled({ documents: [remote] }), st, T + 10);
    expect(r.conflictedCopies).toHaveLength(1);
    const docs = r.library.projects[0].documents;
    expect(docs.find((d) => d.id === "d1")?.content).toBe("<p>local</p>");
    expect(docs.find((d) => d.id === r.conflictedCopies[0].copyId)).toMatchObject({ content: "<p>remote</p>", title: "D (conflicted copy)" });
    expect(r.state.revs["documents:d1"]).toBe(9);
    // applying the same pull again adds no second copy
    expect(applyPull(r.library, pulled({ documents: [remote] }), r.state, T + 11).conflictedCopies).toEqual([]);
  });
  it("a remote deletion removes an unchanged record but never an edited one", () => {
    const st = agreed(lib());
    const tomb = { id: "S1", type: "book" as const, title: "B", authors: [], createdAt: T, updatedAt: T + 3, deletedAt: T + 3, rev: 2 };
    expect(applyPull(lib(), pulled({ sources: [tomb] }), st, T + 4).library.sources).toEqual([]);
    const edited = { ...lib(), sources: [{ ...lib().sources[0], title: "Edited here", updatedAt: T + 2 }] };
    const r = applyPull(edited, pulled({ sources: [tomb] }), st, T + 4);
    expect(r.library.sources[0].title).toBe("Edited here");
    expect(r.library.sources[0].updatedAt).toBeGreaterThanOrEqual(T + 4);
  });
  it("a local deletion is not undone by an older remote copy", () => {
    const l = lib();
    const st = agreed(l);
    const r = applyPull({ ...l, sources: [] }, pulled({ sources: [{ ...l.sources[0], updatedAt: T + 1, rev: 4 }] }), st, T + 5);
    expect(r.library.sources).toEqual([]);
  });
  it("fingerprints ignore ordering and timestamps but see content", () => {
    expect(fingerprint("sources", { id: "a", title: "x", updatedAt: 1 })).toBe(fingerprint("sources", { title: "x", id: "a", updatedAt: 2 }));
    expect(fingerprint("sources", { id: "a", title: "x" })).not.toBe(fingerprint("sources", { id: "a", title: "y" }));
  });
});
