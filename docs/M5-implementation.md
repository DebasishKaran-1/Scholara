# M5 implementation record: retrieval

## What was built
- `lib/ai/rag/types.ts`: `Chunk`, `Embedder`, `VectorStore` interfaces. The AI engine depends on these only.
- `memory-store.ts` (reference, exact cosine, project-filtered) and `idb-store.ts` (IndexedDB database `scholara-vectors`, separate from the library payload and from `scholara-files`; deleting it only means passages are embedded again).
- `semantic.ts`: content-addressed index (id = project | embedder | text hash), embeds each passage once, similarity floor 0.33, result restricted to the candidates the caller passed in (already inside the project boundary), returns `undefined` on any failure so callers fall back.
- `hybrid.ts` / `rank-hybrid.ts`: weighted reciprocal rank fusion of the M4 keyword ranking and semantic ranking (keyword 1, semantic 3). Pinned selection stays first; relationship boosts still apply. Without a semantic ranker the result is exactly the M4 ranking.
- `transformers-embedder.ts`: all-MiniLM-L6-v2 (384 dimensions, 8-bit, about 23 MB) through transformers.js, imported only when switched on.
- UI: **Semantic search (beta)** switch at the top of the AI Chat tab. Off by default; discloses the one-time download; shows progress; keyword search is used until the model is ready and whenever it fails.
- Wiring: chat context (`buildResearchContext`), the claim finder. Citation validation is unchanged and still checks markers against the passages actually sent.

## Dependency (R14)
`@huggingface/transformers` ^4.3.2 (adds `onnxruntime-web`/`-node`). Justified by measurement below; loaded lazily and only after opt-in; no paid service; the model and runtime WebAssembly files are static downloads (Hugging Face Hub, public CDN) and no user data is sent. Alternative considered: a dependency-free hashed embedding (not built: it cannot match paraphrases, the failure that the keyword ranker already has).

## Evaluation (tests/rag-eval.test.ts, tests/fixtures/retrieval-eval.json)
42 queries over 36 passages (12 topics with a near-topic distractor each, plus 12 unrelated passages) in four kinds: overlap, paraphrase, specific (distractor on the same topic), exact (numbers). Vectors recorded by `qa/rag-embed-spike.mjs`, so CI needs no model.

| ranker | recall@3 | MRR | paraphrase recall@3 |
|---|---|---|---|
| keyword (M4) | 0.833 | 0.810 | 0.42 |
| dense only | 0.976 | 0.968 | 0.92 |
| equal-weight fusion | 0.952 | 0.921 | 0.83 |
| shipped fusion (1:3) | 0.976 | 0.944 | 0.92 |

The shipped ranker never falls below keyword on any kind. Dense alone has a slightly better MRR on this set; fusion was chosen to keep exact words, names and numbers in play on real data the set does not cover. Similarity floor: lowest relevant hit 0.402, highest unrelated query 0.275, floor 0.33. Unrelated questions return nothing.

## Browser verification
`qa/e2e22-ai-semantic.mjs` (needs internet): off by default, nothing external before opt-in, model loads, paraphrase retrieves the evidence, other project's evidence never sent, provenance kept, finder by meaning, vectors in their own database, switching off returns to keyword search.

## Limitations
- The evaluation set is small and written by the project; numbers are indicative, not a benchmark. The floor margin (0.275 to 0.402) is narrow.
- Embedding runs on the main thread in batches of 16 (a Web Worker would avoid brief stalls on first indexing of a large library).
- Whole-library first indexing time was not measured beyond the fixture (36 passages in about 60 ms in Node).
- Synthesis source selection and the PDF page ranking inside a single source still use keyword ranking.
- WebAssembly runtime files come from a public CDN, so the first switch-on needs internet.
