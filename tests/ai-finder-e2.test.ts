import { describe, expect, it, vi } from "vitest";
import { findEvidenceForClaim } from "../lib/ai/finder/find";
import type { ResearchSnapshot } from "../lib/ai/retrieval/collect";
import type { Evidence } from "../lib/types";
import { att, project, src, T0 } from "./helpers";

/** M4-E E2: claim-to-evidence finder. Deterministic, local, project-bounded; E2-AC1 on a labelled fixture. */

const ev = (id: string, sourceId: string, excerpt: string, over: Partial<Evidence> = {}): Evidence => ({ id, sourceId, type: "finding", excerpt, notes: "", tags: [], origin: "manual", createdAt: T0, updatedAt: T0, ...over });

const TEXTS: Record<string, [string, string]> = {
  sleep: ["S1", "Participants who slept fewer than six hours scored 18 percent lower on delayed word recall than rested controls."],
  caffeine: ["S2", "Moderate caffeine intake before testing improved sustained attention but did not change long term memory consolidation."],
  exercise: ["S3", "Twelve weeks of aerobic exercise increased hippocampal volume in older adults and improved spatial memory."],
  spacing: ["S4", "Spaced repetition produced better retention after thirty days than massed practice of the same material."],
  multitask: ["S5", "Students who multitasked with social media during lectures obtained lower examination grades."],
  bilingual: ["S6", "Bilingual children showed an advantage in executive control tasks such as task switching and inhibition."],
  stress: ["S7", "Chronic stress elevated cortisol levels and was associated with reduced prefrontal cortex activity."],
  feedback: ["S8", "Immediate corrective feedback improved learning of mathematics procedures more than delayed feedback in secondary school classes."],
  mindful: ["S9", "An eight week mindfulness programme reduced self reported anxiety symptoms in university students."],
  reading: ["S10", "Reading on paper led to better comprehension of long expository texts than reading on screens."],
  music: ["S11", "Background music with lyrics impaired reading comprehension, whereas instrumental music had no measurable effect."],
  nap: ["S12", "A ninety minute afternoon nap boosted perceptual learning performance compared with staying awake."],
};
const EXPECTED: [string, string][] = [
  ["lack of sleep lowers recall of words", "sleep"],
  ["sleeping under six hours hurts memory recall", "sleep"],
  ["sleep deprived people remember fewer words", "sleep"],
  ["caffeine helps attention during tests", "caffeine"],
  ["coffee before an exam improves sustained attention but not memory consolidation", "caffeine"],
  ["aerobic exercise grows the hippocampus in older adults", "exercise"],
  ["physical exercise improves spatial memory in the elderly", "exercise"],
  ["spaced repetition beats massed practice for retention", "spacing"],
  ["spreading practice over time improves long term retention", "spacing"],
  ["multitasking with social media in lectures lowers grades", "multitask"],
  ["students who use social media during class get lower exam results", "multitask"],
  ["bilingual children have better executive control", "bilingual"],
  ["speaking two languages improves task switching and inhibition", "bilingual"],
  ["long term stress raises cortisol and lowers prefrontal activity", "stress"],
  ["chronic stress affects the prefrontal cortex", "stress"],
  ["immediate feedback improves mathematics learning", "feedback"],
  ["corrective feedback given right away helps secondary school maths", "feedback"],
  ["mindfulness training lowers anxiety in university students", "mindful"],
  ["an eight week mindfulness course reduced anxiety symptoms", "mindful"],
  ["reading on paper improves comprehension compared with screens", "reading"],
  ["people understand long texts better on paper than on screens", "reading"],
  ["music with lyrics harms reading comprehension", "music"],
  ["instrumental background music does not affect reading", "music"],
  ["a short afternoon nap improves perceptual learning", "nap"],
  ["napping for ninety minutes boosts learning performance", "nap"],
  ["delayed word recall is worse after little sleep", "sleep"],
  ["attention improves with caffeine but memory consolidation does not", "caffeine"],
  ["older adults benefit from aerobic exercise", "exercise"],
  ["students perform worse when multitasking in lectures", "multitask"],
  ["anxiety symptoms fell after a mindfulness programme", "mindful"],
];

const snapshot = (over: Partial<ResearchSnapshot> = {}): ResearchSnapshot => {
  const ids = Object.keys(TEXTS);
  return {
    projects: [project("p1", { d1: "<p>Draft about learning.</p>" }), project("p2", { o: "<p>x</p>" })],
    activeDocId: "d1",
    sources: [...ids.map((k) => src(TEXTS[k][0], { title: k, authors: [{ given: "A", family: `Author${k}` }] })), src("SX", { title: "other", authors: [{ given: "A", family: "Outsider" }] })],
    attachments: [...ids.map((k) => att("d1", TEXTS[k][0])), att("o", "SX")],
    evidence: [...ids.map((k) => ev(`ev-${k}`, TEXTS[k][0], TEXTS[k][1])), ev("ev-x", "SX", "Participants who slept fewer than six hours scored lower on delayed word recall, outsider copy.")],
    evidenceLinks: [],
    files: [],
    readPages: async () => undefined,
    ...over,
  };
};

describe("E2-AC1 labelled fixture", () => {
  it("the right passage is in the top 3 for at least 70% of 30 queries (keyword baseline)", async () => {
    expect(EXPECTED).toHaveLength(30);
    let hit = 0;
    const misses: string[] = [];
    for (const [q, key] of EXPECTED) {
      const r = await findEvidenceForClaim(snapshot(), q);
      if (r.matches.slice(0, 3).some((m) => m.ref.evidenceId === `ev-${key}`)) hit++;
      else misses.push(q);
    }
    // Recorded as the keyword baseline for M5 (hybrid retrieval must not fall below it).
    expect(hit / EXPECTED.length, `misses: ${misses.join(" | ")}`).toBeGreaterThanOrEqual(0.7);
  });
});

describe("finder behaviour", () => {
  it("is bounded to the active project and never returns another project's research", async () => {
    const r = await findEvidenceForClaim(snapshot(), "slept fewer than six hours delayed word recall");
    expect(r.matches.every((m) => m.ref.sourceId !== "SX")).toBe(true);
    expect(r.outsideProject.sources).toBe(1);
  });
  it("never offers the user's own draft or notes as evidence", async () => {
    const snap = snapshot({ projects: [project("p1", { d1: "<p>Sleep deprivation lowers recall of words in my draft.</p>" })], evidence: [ev("n1", "S1", "my own note about sleep", { type: "note" })] });
    const r = await findEvidenceForClaim(snap, "sleep deprivation lowers recall of words");
    expect(r.matches.every((m) => m.kind !== "draft" && m.kind !== "note")).toBe(true);
  });
  it("lists matched words, never claims support, and limits the list", async () => {
    const r = await findEvidenceForClaim(snapshot(), "sleep recall memory attention exercise stress", 5);
    expect(r.matches.length).toBeLessThanOrEqual(5);
    expect(r.matches[0].matched.length).toBeGreaterThan(0);
    expect(JSON.stringify(r)).not.toMatch(/supports|verified|proves|confirmed/i);
  });
  it("a sentence of only common words has nothing to search", async () => {
    const r = await findEvidenceForClaim(snapshot(), "it is what it is");
    expect(r).toMatchObject({ noTerms: true, matches: [] });
  });
  it("keeps page references of PDF-backed evidence", async () => {
    const r = await findEvidenceForClaim(snapshot({ evidence: [ev("p", "S1", "Participants who slept fewer than six hours scored lower on recall.", { origin: "pdf", pdf: { fileId: "f1", page: 4 } })] }), "slept fewer than six hours recall");
    expect(r.matches[0].ref).toMatchObject({ evidenceId: "p", fileId: "f1", page: 4 });
  });
  it("E2-AC2 makes no network request", async () => {
    const f = vi.fn(() => { throw new Error("network"); });
    vi.stubGlobal("fetch", f);
    await findEvidenceForClaim(snapshot(), "sleep and recall");
    expect(f).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
  it("is deterministic", async () => {
    const a = await findEvidenceForClaim(snapshot(), "exercise and memory");
    expect(await findEvidenceForClaim(snapshot(), "exercise and memory")).toEqual(a);
  });
});
