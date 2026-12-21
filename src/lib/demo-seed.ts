import type { StoredDocument } from "@/types/graph";

export const DEMO_DOCUMENTS: StoredDocument[] = [
  {
    id: "demo-transformers",
    title: "Demo: Understanding Transformers & Self-Attention",
    contentHash: "demo-transformers-v1",
    isDemo: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    chunks: [
      {
        id: "chunk-0",
        index: 0,
        sectionTitle: "Token Embeddings",
        pageNumber: 1,
        content:
          "Before a neural network can process language, each word or subword token is mapped to a dense vector called a token embedding. Similar words live closer together in this vector space.",
      },
      {
        id: "chunk-1",
        index: 1,
        sectionTitle: "Positional Encoding",
        pageNumber: 1,
        content:
          "Unlike recurrent networks, Transformers read all tokens in parallel. Positional encoding adds a deterministic wave signal to each embedding so the model knows token order.",
      },
      {
        id: "chunk-2",
        index: 2,
        sectionTitle: "Self-Attention",
        pageNumber: 2,
        content:
          "Self-attention projects each token into Query (Q), Key (K), and Value (V) vectors. It measures similarity between Q and K using the dot product, scales by sqrt(d_k), applies softmax, and sums the weighted Value vectors.",
      },
      {
        id: "chunk-3",
        index: 3,
        sectionTitle: "Multi-Head Attention & Transformer Block",
        pageNumber: 2,
        content:
          "Multi-head attention runs several self-attention layers in parallel so each head can focus on different relationships. The outputs are concatenated and passed through a feed-forward network with residual connections.",
      },
    ],
    graph: {
      nodes: [
        {
          id: "dot-product",
          label: "Dot Product",
          shortSummary:
            "A foundational vector operation that multiplies matching components and sums them to measure similarity.",
          difficulty: "beginner",
          origin: "external",
          wikiQuery: "Dot product",
          depth: 0,
          sourceChunkIds: ["chunk-2"],
        },
        {
          id: "token-embeddings",
          label: "Token Embeddings",
          shortSummary:
            "Dense vector representations that encode the meaning of words or subwords in a continuous space.",
          difficulty: "beginner",
          origin: "in_document",
          depth: 0,
          sourceChunkIds: ["chunk-0"],
        },
        {
          id: "positional-encoding",
          label: "Positional Encoding",
          shortSummary:
            "Wave-based signals added to embeddings to inject word-order information into parallel processing.",
          difficulty: "intermediate",
          origin: "in_document",
          depth: 1,
          sourceChunkIds: ["chunk-1"],
        },
        {
          id: "self-attention",
          label: "Self-Attention",
          shortSummary:
            "Mechanism that weighs every token's relevance to every other token using Query, Key, and Value vectors.",
          difficulty: "intermediate",
          origin: "in_document",
          depth: 2,
          sourceChunkIds: ["chunk-2"],
        },
        {
          id: "multi-head-attention",
          label: "Multi-Head Attention",
          shortSummary:
            "Parallel attention heads that simultaneously capture syntactic, semantic, and positional relationships.",
          difficulty: "advanced",
          origin: "in_document",
          depth: 3,
          sourceChunkIds: ["chunk-3"],
        },
        {
          id: "transformer-block",
          label: "Transformer Block",
          shortSummary:
            "Core building block combining multi-head attention, residual connections, and a feed-forward layer.",
          difficulty: "advanced",
          origin: "in_document",
          depth: 4,
          sourceChunkIds: ["chunk-3"],
        },
      ],
      edges: [
        {
          id: "edge-embed-pos",
          source: "token-embeddings",
          target: "positional-encoding",
          weight: 0.9,
          reason: "Positional encoding is added directly onto token embeddings.",
        },
        {
          id: "edge-pos-attn",
          source: "positional-encoding",
          target: "self-attention",
          weight: 0.85,
          reason: "Self-attention operates on position-aware token representations.",
        },
        {
          id: "edge-dot-attn",
          source: "dot-product",
          target: "self-attention",
          weight: 0.95,
          reason: "Query-Key similarity scores in self-attention are computed via dot product.",
        },
        {
          id: "edge-attn-mha",
          source: "self-attention",
          target: "multi-head-attention",
          weight: 0.95,
          reason: "Multi-head attention runs multiple self-attention heads in parallel.",
        },
        {
          id: "edge-mha-block",
          source: "multi-head-attention",
          target: "transformer-block",
          weight: 0.9,
          reason: "A Transformer block wraps multi-head attention with a feed-forward network.",
        },
      ],
    },
    explanationCache: {
      "token-embeddings::": {
        targetNodeId: "token-embeddings",
        targetLabel: "Token Embeddings",
        origin: "in_document",
        explanation:
          "Computers cannot understand raw words directly, so each word or subword (a token) is converted into a list of numbers called a vector. Words that appear in similar contexts end up with similar number lists, letting the model measure relationships mathematically.",
        analogy:
          "Think of placing every book in a library onto a 3D map where books about similar topics sit on nearby shelves—each book's coordinates are its embedding.",
        knownPrereqsUsed: [],
        missingPrereqsFlagged: [],
        sourceChunks: [
          {
            id: "chunk-0",
            index: 0,
            sectionTitle: "Token Embeddings",
            pageNumber: 1,
            content:
              "Before a neural network can process language, each word or subword token is mapped to a dense vector called a token embedding. Similar words live closer together in this vector space.",
          },
        ],
        externalReference: null,
        cached: true,
      },
    },
  },
];
