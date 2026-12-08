import type { DocumentSource, Project, Source, SourceType } from "../lib/types";

/** Small deterministic PRNG so every run builds the identical dataset. */
export function rng(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const GIVEN = ["Ada", "Alan", "Grace", "Yann", "Yoshua", "Geoffrey", "Fei-Fei", "Andrew", "Demis", "Jürgen", "Noam", "Ilya", "Kyunghyun", "Ruslan", "Daphne", "Sepp", "Judea", "Michael", "Zoubin", "Pieter"];
const FAMILY = ["Lovelace", "Turing", "Hopper", "LeCun", "Bengio", "Hinton", "Li", "Ng", "Hassabis", "Schmidhuber", "Shazeer", "Sutskever", "Cho", "Salakhutdinov", "Koller", "Hochreiter", "Pearl", "Jordan", "Ghahramani", "Abbeel"];
const TOPIC = ["attention", "convolutional", "recurrent", "graph", "generative", "reinforcement", "self-supervised", "bayesian", "optimisation", "regularisation", "transformer", "diffusion", "embedding", "retrieval", "calibration"];
const TASK = ["image classification", "machine translation", "speech recognition", "protein folding", "language modelling", "question answering", "summarisation", "object detection", "recommendation", "robotic control"];
const VENUE = ["Nature", "Science", "NeurIPS", "ICML", "ICLR", "CVPR", "ACL", "Journal of Machine Learning Research", "IEEE Transactions on Pattern Analysis and Machine Intelligence", "Artificial Intelligence"];
const TYPES: SourceType[] = ["journal-article", "conference-paper", "preprint", "book", "report"];
const SENTENCE = "The study examines how the proposed method behaves under distribution shift, comparing against strong baselines on standard benchmarks and reporting ablations that isolate each component. ";

/** A realistic library: 1-6 authors, ~70% with DOIs, 500-1,200 character abstracts. */
export function makeLibrary(n: number, seed = 1): Source[] {
  const r = rng(seed);
  const pick = <T,>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)];
  return Array.from({ length: n }, (_, i) => {
    const authors = Array.from({ length: 1 + Math.floor(r() * 6) }, () => ({ given: pick(GIVEN), family: pick(FAMILY) }));
    const year = 1990 + Math.floor(r() * 36);
    return {
      id: i < 4 ? `S${i + 1}` : `src-${i.toString(16).padStart(8, "0")}`,
      type: pick(TYPES),
      title: `${pick(TOPIC)[0].toUpperCase()}${pick(TOPIC).slice(1)} methods for ${pick(TASK)} (${i})`,
      authors,
      containerTitle: pick(VENUE),
      year,
      ...(r() < 0.7 ? { doi: `10.${1000 + Math.floor(r() * 8999)}/ref.${i}` } : {}),
      abstract: SENTENCE.repeat(3 + Math.floor(r() * 4)).trim(),
      volume: String(1 + Math.floor(r() * 60)),
      pages: `${100 + i}-${110 + i}`,
      createdAt: 1_700_000_000_000 + i,
      updatedAt: 1_700_000_000_000 + i,
    } satisfies Source;
  });
}

const citeSpan = (id: string) => `<span data-citation="${id}" role="button" title="View source ${id}">[${id}]</span>`;

/** `docs` documents of ~6 paragraphs, each citing `perDoc` distinct sources (some repeatedly). */
export function makeProjects(sources: Source[], docs: number, perDoc: number, seed = 2): Project[] {
  const r = rng(seed);
  const documents = Array.from({ length: docs }, (_, d) => {
    const cited = Array.from({ length: perDoc }, () => sources[Math.floor(r() * sources.length)].id);
    const paras = Array.from({ length: 6 }, (_, p) => `<p>${SENTENCE}${cited.slice(p * 3, p * 3 + 3).map(citeSpan).join(" and ")} ${SENTENCE}</p>`);
    return { id: `doc-${d}`, projectId: "big", title: `Document ${d}`, content: `<h1>Document ${d}</h1>${paras.join("")}`, createdAt: 1_700_000_000_000, updatedAt: 1_700_000_000_000 };
  });
  return [{ id: "big", name: "Large project", documents }];
}

export function makeAttachments(projects: Project[], sources: Source[]): DocumentSource[] {
  const out: DocumentSource[] = [];
  const have = new Set(sources.map((s) => s.id));
  for (const p of projects) for (const d of p.documents) for (const m of d.content.matchAll(/data-citation="([^"]+)"/g)) if (have.has(m[1]) && !out.some((a) => a.documentId === d.id && a.sourceId === m[1])) out.push({ documentId: d.id, sourceId: m[1], addedAt: 1 });
  return out;
}
