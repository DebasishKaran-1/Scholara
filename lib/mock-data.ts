import { reconcileAttachments } from "./attachments";
import type { ChatMessage, DocumentSource, Project, RetrievedPassage, Source, SourceId } from "./types";

const SEED_TIME = Date.UTC(2026, 0, 1);

export const INITIAL_SOURCES: Source[] = [
  {
    id: "S1",
    type: "journal-article",
    title: "Deep Learning",
    authors: [
      { given: "Yann", family: "LeCun" },
      { given: "Yoshua", family: "Bengio" },
      { given: "Geoffrey", family: "Hinton" },
    ],
    containerTitle: "Nature",
    year: 2015,
    volume: "521",
    issue: "7553",
    pages: "436-444",
    pageCount: 9,
    doi: "10.1038/nature14539",
    abstract:
      "Deep learning allows computational models composed of multiple processing layers to learn representations of data with multiple levels of abstraction. This review surveys backpropagation, convolutional networks and recurrent networks.",
    createdAt: SEED_TIME,
    updatedAt: SEED_TIME,
  },
  {
    id: "S2",
    type: "conference-paper",
    title: "Attention Is All You Need",
    authors: [
      { given: "Ashish", family: "Vaswani" },
      { given: "Noam", family: "Shazeer" },
      { given: "Niki", family: "Parmar" },
      { given: "Jakob", family: "Uszkoreit" },
    ],
    containerTitle: "Advances in Neural Information Processing Systems",
    year: 2017,
    volume: "30",
    pages: "5998-6008",
    pageCount: 11,
    abstract:
      "The authors propose the Transformer, a network architecture based solely on attention mechanisms, dispensing with recurrence and convolutions entirely, and report strong results on machine translation benchmarks.",
    createdAt: SEED_TIME,
    updatedAt: SEED_TIME,
  },
  {
    id: "S3",
    type: "conference-paper",
    title: "BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding",
    authors: [
      { given: "Jacob", family: "Devlin" },
      { given: "Ming-Wei", family: "Chang" },
      { given: "Kenton", family: "Lee" },
      { given: "Kristina", family: "Toutanova" },
    ],
    containerTitle: "NAACL-HLT",
    year: 2019,
    pages: "4171-4186",
    pageCount: 16,
    doi: "10.18653/v1/n19-1423",
    abstract:
      "BERT is designed to pre-train deep bidirectional representations from unlabeled text by jointly conditioning on both left and right context, and can be fine-tuned with a single additional output layer.",
    createdAt: SEED_TIME,
    updatedAt: SEED_TIME,
  },
  {
    id: "S4",
    type: "conference-paper",
    title: "Language Models are Few-Shot Learners",
    authors: [
      { given: "Tom B.", family: "Brown" },
      { given: "Benjamin", family: "Mann" },
      { given: "Nick", family: "Ryder" },
      { given: "Melanie", family: "Subbiah" },
    ],
    containerTitle: "Advances in Neural Information Processing Systems",
    year: 2020,
    volume: "33",
    pages: "1877-1901",
    pageCount: 75,
    abstract:
      "The paper examines whether scaling up autoregressive language models improves task-agnostic, few-shot performance, evaluating a 175-billion-parameter model without gradient updates or fine-tuning.",
    createdAt: SEED_TIME,
    updatedAt: SEED_TIME,
  },
];

const literatureReview = `
<h1>Literature Review</h1>
<h2>1. Foundations of Representation Learning</h2>
<p>Representation learning has reshaped how researchers approach perception and language tasks. Rather than relying on hand-engineered features, contemporary models learn hierarchical representations directly from data, a shift that LeCun, Bengio and Hinton describe as the defining characteristic of deep learning <span data-citation="S1">[S1]</span>. This review traces how that idea matured from layered convolutional and recurrent architectures into the attention-based models that now dominate the field.</p>
<p>Early progress depended on backpropagation to tune the internal parameters of many-layered networks. The resulting systems proved effective on image recognition and speech, yet they struggled with long-range dependencies in sequential data <span data-citation="S1">[S1]</span>. That limitation motivated a search for architectures that could relate distant elements of an input without processing it strictly in order.</p>
<h2>2. The Transformer Architecture</h2>
<p>The Transformer addressed sequential bottlenecks by replacing recurrence with self-attention, allowing every position in a sequence to attend to every other position in a single operation <span data-citation="S2">[S2]</span>. Because computation across positions can be parallelised, training becomes substantially more efficient on modern accelerators, which in turn made much larger models practical.</p>
<h3>2.1 Pre-training and Transfer</h3>
<p>Building on this architecture, bidirectional pre-training demonstrated that a single model could be adapted to many downstream tasks with minimal task-specific modification <span data-citation="S3">[S3]</span>. Pre-training on unlabelled text, followed by fine-tuning, became the dominant recipe for language understanding benchmarks.</p>
<blockquote><p>Scaling and pre-training shifted the central question from which architecture to use toward how much data and compute to apply.</p></blockquote>
<h2>3. Open Questions</h2>
<p>Despite these advances, important questions remain about interpretability, data efficiency and evaluation. Comparisons across studies are complicated by differing benchmarks and training budgets, and further work is needed to establish whether reported gains reflect genuine understanding <span data-citation="S2">[S2]</span><span data-citation="S3">[S3]</span>.</p>
`;

const PROJECT_ID = "ml-research";

const DOC_META = { projectId: PROJECT_ID, createdAt: SEED_TIME, updatedAt: SEED_TIME };

const stub = (title: string, hint: string) => `
<h1>${title}</h1>
<p>${hint}</p>
<h2>Overview</h2>
<p></p>
`;

export const INITIAL_PROJECT: Project = {
  id: PROJECT_ID,
  name: "Machine Learning Research",
  documents: [
    {
      id: "introduction",
      ...DOC_META,
      title: "Introduction",
      content: stub("Introduction", "Introduce the research problem, its significance and the scope of this study."),
    },
    { id: "literature-review", ...DOC_META, title: "Literature Review", content: literatureReview },
    {
      id: "methodology",
      ...DOC_META,
      title: "Methodology",
      content: stub("Methodology", "Describe the research design, data sources and evaluation procedure."),
    },
    {
      id: "results",
      ...DOC_META,
      title: "Results & Discussion",
      content: stub("Results & Discussion", "Report findings and interpret them in light of the literature."),
    },
    {
      id: "references",
      ...DOC_META,
      title: "References",
      content: stub("References", "Sources cited in this project are listed here."),
    },
  ],
};

export const SUGGESTED_QUESTIONS = [
  "Summarise the main argument of this document",
  "Which sources discuss the Transformer architecture?",
  "What gaps does the literature review identify?",
];

/** The seed documents cite S1 to S3, so those are attached to the seed document that cites them. */
export const INITIAL_ATTACHMENTS: DocumentSource[] = reconcileAttachments([], [INITIAL_PROJECT], INITIAL_SOURCES, SEED_TIME);

const passage = (sourceId: SourceId, section: string, excerpt: string, score: number): RetrievedPassage => ({
  sourceId,
  section,
  excerpt,
  score,
});

export interface MockReply {
  keywords: string[];
  content: string;
  cited: SourceId[];
  retrieved: RetrievedPassage[];
}

/** Placeholder replies that point at the sources without asserting new findings. */
export const MOCK_REPLIES: MockReply[] = [
  {
    keywords: ["transformer", "attention"],
    content:
      "In this document, the Transformer is introduced as the architecture that replaced recurrence with self-attention [S2], and it is later connected to pre-training approaches [S3]. This is a mock response; full retrieval will be added in a later milestone.",
    cited: ["S2", "S3"],
    retrieved: [
      passage("S2", "Section 2", "Self-attention lets every position attend to every other position.", 0.82),
      passage("S1", "Section 1", "Long-range dependencies in sequential data remained difficult.", 0.61),
    ],
  },
  {
    keywords: ["gap", "open", "limitation", "missing"],
    content:
      "Section 3 lists interpretability, data efficiency and evaluation as open questions [S2][S3]. This is a placeholder reply, not an analysis of the papers.",
    cited: ["S2", "S3"],
    retrieved: [passage("S3", "Section 3", "Comparisons across studies are complicated by differing benchmarks.", 0.74)],
  },
  {
    keywords: ["summar", "argument", "main"],
    content:
      "The document outlines a progression from representation learning [S1], to attention-based architectures [S2], to pre-training and transfer [S3]. This is a mock summary generated without a language model.",
    cited: ["S1", "S2", "S3"],
    retrieved: [
      passage("S1", "Section 1", "Models learn hierarchical representations directly from data.", 0.79),
      passage("S3", "Section 2.1", "Pre-training followed by fine-tuning became the dominant recipe.", 0.66),
    ],
  },
];

export const FALLBACK_REPLY: MockReply = {
  keywords: [],
  content:
    "I found related passages in your sources [S1][S2]. This is a mock assistant, so it does not generate real answers yet.",
  cited: ["S1", "S2"],
  retrieved: [passage("S1", "Section 1", "Deep learning discovers structure in large data sets.", 0.52)],
};

export const WELCOME_MESSAGE: ChatMessage = {
  id: "welcome",
  role: "assistant",
  content:
    "Hello. I can help you explore this document and its sources. Ask a question, or choose one of the suggestions below.",
};
