import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { buildValidDAG } from "../src/lib/graph";
import { StoredDocumentSchema, type ConceptEdge, type ConceptNode, type DocumentChunk, type StoredDocument } from "../src/types/graph";

type RawNode = Omit<ConceptNode, "depth">;

function buildSample40(): StoredDocument {
  const chunks: DocumentChunk[] = [
    { id: "chunk-0", index: 0, sectionTitle: "Vectors & Inner Products", pageNumber: 1, content: "A vector represents magnitude and direction in $\\mathbb{R}^d$. The dot product $\\mathbf{a} \\cdot \\mathbf{b} = \\sum_i a_i b_i$ quantifies directional alignment." },
    { id: "chunk-1", index: 1, sectionTitle: "Matrix Operations", pageNumber: 2, content: "Linear layers multiply input vectors by learned weight matrices $W \\in \\mathbb{R}^{m \\times n}$ to project features into new subspaces." },
    { id: "chunk-2", index: 2, sectionTitle: "Probability & Distributions", pageNumber: 3, content: "A categorical distribution assigns probabilities $p_i \\ge 0$ summing to $1$. Softmax maps arbitrary logits to a valid probability distribution." },
    { id: "chunk-3", index: 3, sectionTitle: "Entropy & Cross-Entropy", pageNumber: 4, content: "Cross-entropy loss $L = -\\sum_i y_i \\log \\hat{p}_i$ measures how well predicted token probabilities match the true distribution." },
    { id: "chunk-4", index: 4, sectionTitle: "Calculus & Gradients", pageNumber: 5, content: "Backpropagation applies the chain rule across computation graphs to compute $\\nabla_\\theta L$ for every trainable parameter." },
    { id: "chunk-5", index: 5, sectionTitle: "Tokenization & Subwords", pageNumber: 6, content: "Byte-Pair Encoding (BPE) splits raw text into frequent subword tokens so rare words remain representable without exploding vocabulary size." },
    { id: "chunk-6", index: 6, sectionTitle: "Token Embeddings", pageNumber: 7, content: "An embedding table maps each token ID to a dense vector $e_t \\in \\mathbb{R}^{d_{\\text{model}}}$, trained end-to-end with the language model." },
    { id: "chunk-7", index: 7, sectionTitle: "Positional Encoding", pageNumber: 8, content: "Sinusoidal positional encodings add wavelength signals to embeddings so parallel attention layers know token order." },
    { id: "chunk-8", index: 8, sectionTitle: "Queries, Keys & Values", pageNumber: 9, content: "Each token representation is linearly projected into Query ($Q$), Key ($K$), and Value ($V$) vectors using separate weight matrices." },
    { id: "chunk-9", index: 9, sectionTitle: "Scaled Dot-Product Attention", pageNumber: 10, content: "Attention scores are computed as $\\text{Attention}(Q,K,V)=\\text{softmax}\\left(\\frac{QK^\\top}{\\sqrt{d_k}}\\right)V$. Scaling by $1/\\sqrt{d_k}$ keeps softmax gradients healthy." },
    { id: "chunk-10", index: 10, sectionTitle: "Causal Masking", pageNumber: 11, content: "Autoregressive decoders add $-\\infty$ to upper-triangular attention logits so position $t$ can only attend to tokens $\\le t$." },
    { id: "chunk-11", index: 11, sectionTitle: "Multi-Head Attention", pageNumber: 12, content: "Multiple attention heads run in parallel subspaces, letting the model track syntax, coreference, and locality simultaneously." },
    { id: "chunk-12", index: 12, sectionTitle: "Residual Connections & Layer Norm", pageNumber: 13, content: "Skip connections $x + F(x)$ prevent vanishing gradients, while Layer Normalization stabilizes feature variance across hidden dimensions." },
    { id: "chunk-13", index: 13, sectionTitle: "Feed-Forward Networks", pageNumber: 14, content: "Each Transformer block applies a position-wise two-layer MLP with GELU or ReLU activation after attention." },
    { id: "chunk-14", index: 14, sectionTitle: "Encoder & Decoder Stacks", pageNumber: 15, content: "Encoders use bidirectional self-attention; decoders add masked self-attention and cross-attention over encoder states." },
    { id: "chunk-15", index: 15, sectionTitle: "Optimization & AdamW", pageNumber: 16, content: "AdamW combines momentum and adaptive learning rates with decoupled weight decay, stabilized by warmup and cosine decay schedules." },
    { id: "chunk-16", index: 16, sectionTitle: "Regularization & Dropout", pageNumber: 17, content: "Dropout randomly zeroes activations during training to prevent co-adaptation and reduce overfitting on finite corpora." },
    { id: "chunk-17", index: 17, sectionTitle: "Inference & KV Caching", pageNumber: 18, content: "KV caching stores past Key and Value tensors during decoding so each new token avoids recomputing the entire prefix." },
  ];

  const rawNodes: RawNode[] = [
    // Depth 0: External & foundational roots
    { id: "dot-product", label: "Dot Product", shortSummary: "Multiplies matching vector components and sums them to measure similarity.", difficulty: "beginner", origin: "external", wikiQuery: "Dot product", sourceChunkIds: ["chunk-0", "chunk-9"] },
    { id: "matrix-multiplication", label: "Matrix Multiplication", shortSummary: "Combines linear transformations by taking row-column inner products.", difficulty: "beginner", origin: "external", wikiQuery: "Matrix multiplication", sourceChunkIds: ["chunk-1"] },
    { id: "chain-rule", label: "Chain Rule", shortSummary: "Calculus rule for differentiating compositions of functions.", difficulty: "beginner", origin: "external", wikiQuery: "Chain rule", sourceChunkIds: ["chunk-4"] },
    { id: "probability-distribution", label: "Probability Distribution", shortSummary: "Assigns non-negative likelihoods summing to one over outcomes.", difficulty: "beginner", origin: "external", wikiQuery: "Probability distribution", sourceChunkIds: ["chunk-2"] },
    { id: "logarithm", label: "Natural Logarithm", shortSummary: "Inverse of the exponential function, used in information-theoretic losses.", difficulty: "beginner", origin: "external", wikiQuery: "Natural logarithm", sourceChunkIds: ["chunk-3"] },
    { id: "sinusoid", label: "Sinusoidal Functions", shortSummary: "Periodic sine and cosine waves encoding continuous phase offsets.", difficulty: "beginner", origin: "external", wikiQuery: "Sine wave", sourceChunkIds: ["chunk-7"] },
    { id: "vector-space", label: "Vector Space", shortSummary: "Collection of vectors closed under addition and scalar multiplication.", difficulty: "beginner", origin: "in_document", sourceChunkIds: ["chunk-0"] },
    { id: "subword-tokenization", label: "Subword Tokenization", shortSummary: "Breaks text into reusable word pieces for compact vocabularies.", difficulty: "beginner", origin: "in_document", sourceChunkIds: ["chunk-5"] },

    // Depth 1
    { id: "linear-projection", label: "Linear Projection", shortSummary: "Maps vectors into a new coordinate space via $Wx + b$.", difficulty: "beginner", origin: "in_document", sourceChunkIds: ["chunk-1", "chunk-8"] },
    { id: "cosine-similarity", label: "Cosine Similarity", shortSummary: "Normalized dot product measuring the angle between two vectors.", difficulty: "beginner", origin: "in_document", sourceChunkIds: ["chunk-0"] },
    { id: "softmax", label: "Softmax Function", shortSummary: "Exponentiates and normalizes logits into probabilities summing to 1.", difficulty: "beginner", origin: "in_document", sourceChunkIds: ["chunk-2", "chunk-9"] },
    { id: "cross-entropy-loss", label: "Cross-Entropy Loss", shortSummary: "Measures divergence between predicted probabilities and target labels.", difficulty: "intermediate", origin: "in_document", sourceChunkIds: ["chunk-3"] },
    { id: "gradient-descent", label: "Gradient Descent", shortSummary: "Updates parameters opposite the loss gradient to minimize error.", difficulty: "beginner", origin: "in_document", sourceChunkIds: ["chunk-4"] },
    { id: "byte-pair-encoding", label: "Byte-Pair Encoding", shortSummary: "Iteratively merges the most frequent character pairs into tokens.", difficulty: "intermediate", origin: "in_document", sourceChunkIds: ["chunk-5"] },
    { id: "variance-normalization", label: "Variance Normalization", shortSummary: "Rescales activations to zero mean and unit variance.", difficulty: "intermediate", origin: "external", wikiQuery: "Feature scaling", sourceChunkIds: ["chunk-12"] },

    // Depth 2
    { id: "token-embeddings", label: "Token Embeddings", shortSummary: "Learned dense vectors representing vocabulary tokens.", difficulty: "beginner", origin: "in_document", sourceChunkIds: ["chunk-6"] },
    { id: "backpropagation", label: "Backpropagation", shortSummary: "Reverse-mode differentiation computing gradients across layers.", difficulty: "intermediate", origin: "in_document", sourceChunkIds: ["chunk-4"] },
    { id: "layer-normalization", label: "Layer Normalization", shortSummary: "Normalizes feature vectors independently for each token.", difficulty: "intermediate", origin: "in_document", sourceChunkIds: ["chunk-12"] },
    { id: "gelu-activation", label: "GELU Activation", shortSummary: "Smooth Gaussian-weighted nonlinearity used in modern FFNs.", difficulty: "intermediate", origin: "in_document", sourceChunkIds: ["chunk-13"] },
    { id: "temperature-scaling", label: "Temperature Scaling", shortSummary: "Divides logits by temperature $\\tau$ to sharpen or soften softmax.", difficulty: "intermediate", origin: "in_document", sourceChunkIds: ["chunk-2"] },
    { id: "dropout", label: "Dropout", shortSummary: "Randomly masks activations during training for regularization.", difficulty: "beginner", origin: "in_document", sourceChunkIds: ["chunk-16"] },

    // Depth 3
    { id: "positional-encoding", label: "Positional Encoding", shortSummary: "Adds sinusoidal position vectors to token embeddings.", difficulty: "intermediate", origin: "in_document", sourceChunkIds: ["chunk-7"] },
    { id: "qkv-projections", label: "Q, K, V Projections", shortSummary: "Projects token states into Query, Key, and Value subspaces.", difficulty: "intermediate", origin: "in_document", sourceChunkIds: ["chunk-8"] },
    { id: "feed-forward-network", label: "Position-Wise FFN", shortSummary: "Two-layer MLP applied independently to every token position.", difficulty: "intermediate", origin: "in_document", sourceChunkIds: ["chunk-13"] },
    { id: "residual-connection", label: "Residual Connection", shortSummary: "Identity skip path $x + F(x)$ aiding gradient flow.", difficulty: "intermediate", origin: "in_document", sourceChunkIds: ["chunk-12"] },
    { id: "adamw-optimizer", label: "AdamW Optimizer", shortSummary: "Adaptive gradient optimizer with decoupled weight decay.", difficulty: "intermediate", origin: "in_document", sourceChunkIds: ["chunk-15"] },
    { id: "label-smoothing", label: "Label Smoothing", shortSummary: "Mixes uniform mass into hard targets to curb overconfidence.", difficulty: "intermediate", origin: "in_document", sourceChunkIds: ["chunk-3", "chunk-16"] },

    // Depth 4
    { id: "scaled-dot-product-attention", label: "Scaled Dot-Product Attention", shortSummary: "Computes $\\text{softmax}(QK^\\top / \\sqrt{d_k})V$ across token pairs.", difficulty: "intermediate", origin: "in_document", sourceChunkIds: ["chunk-9"] },
    { id: "learning-rate-warmup", label: "Learning Rate Warmup", shortSummary: "Ramps learning rate linearly before cosine decay.", difficulty: "intermediate", origin: "in_document", sourceChunkIds: ["chunk-15"] },

    // Depth 5
    { id: "causal-masking", label: "Causal Masking", shortSummary: "Blocks attention to future tokens in autoregressive decoding.", difficulty: "intermediate", origin: "in_document", sourceChunkIds: ["chunk-10"] },
    { id: "self-attention", label: "Self-Attention", shortSummary: "Attention where Q, K, and V derive from the same sequence.", difficulty: "intermediate", origin: "in_document", sourceChunkIds: ["chunk-9", "chunk-11"] },
    { id: "cross-attention", label: "Cross-Attention", shortSummary: "Decoder attends to Key/Value memories produced by the encoder.", difficulty: "advanced", origin: "in_document", sourceChunkIds: ["chunk-14"] },

    // Depth 6
    { id: "multi-head-attention", label: "Multi-Head Attention", shortSummary: "Runs parallel attention heads and concatenates their outputs.", difficulty: "advanced", origin: "in_document", sourceChunkIds: ["chunk-11"] },
    { id: "attention-weights-interp", label: "Attention Weight Interpretability", shortSummary: "Inspects head distributions to see token-to-token focus.", difficulty: "advanced", origin: "in_document", sourceChunkIds: ["chunk-11"] },

    // Depth 7
    { id: "transformer-encoder-block", label: "Encoder Block", shortSummary: "Bidirectional self-attention paired with FFN and residuals.", difficulty: "advanced", origin: "in_document", sourceChunkIds: ["chunk-14"] },
    { id: "transformer-decoder-block", label: "Decoder Block", shortSummary: "Masked self-attention, cross-attention, and FFN sublayers.", difficulty: "advanced", origin: "in_document", sourceChunkIds: ["chunk-14"] },

    // Depth 8
    { id: "kv-caching", label: "KV Caching", shortSummary: "Reuses past Key and Value tensors for fast autoregressive decoding.", difficulty: "advanced", origin: "in_document", sourceChunkIds: ["chunk-17"] },
    { id: "autoregressive-decoding", label: "Autoregressive Decoding", shortSummary: "Generates sequences one token at a time using sampled probabilities.", difficulty: "advanced", origin: "in_document", sourceChunkIds: ["chunk-10", "chunk-17"] },
    { id: "transformer-architecture", label: "Transformer Architecture", shortSummary: "Full encoder-decoder sequence model built solely on attention.", difficulty: "advanced", origin: "in_document", sourceChunkIds: ["chunk-14"] },
    { id: "perplexity", label: "Perplexity", shortSummary: "Exponential of average cross-entropy evaluating language models.", difficulty: "advanced", origin: "in_document", sourceChunkIds: ["chunk-3", "chunk-17"] },
  ];

  const edgePairs: Array<[string, string, number, string]> = [
    ["vector-space", "linear-projection", 0.8, "Linear projections map vectors between spaces."],
    ["matrix-multiplication", "linear-projection", 0.95, "Linear projection is computed via matrix multiplication."],
    ["dot-product", "cosine-similarity", 0.9, "Cosine similarity normalizes the dot product."],
    ["vector-space", "cosine-similarity", 0.65, "Vectors provide the geometric norm."],
    ["probability-distribution", "softmax", 0.95, "Softmax produces a categorical probability distribution."],
    ["probability-distribution", "cross-entropy-loss", 0.85, "Cross-entropy compares two probability distributions."],
    ["logarithm", "cross-entropy-loss", 0.9, "Loss sums negative log-likelihoods."],
    ["chain-rule", "gradient-descent", 0.75, "Gradients are obtained via differentiation rules."],
    ["subword-tokenization", "byte-pair-encoding", 0.95, "BPE is the primary subword tokenization algorithm."],
    ["byte-pair-encoding", "token-embeddings", 0.85, "Embedding table indexes BPE token IDs."],
    ["vector-space", "token-embeddings", 0.7, "Embeddings live in a continuous vector space."],
    ["chain-rule", "backpropagation", 0.95, "Backpropagation repeatedly applies the chain rule."],
    ["gradient-descent", "backpropagation", 0.85, "Backprop supplies gradients to gradient descent."],
    ["variance-normalization", "layer-normalization", 0.95, "LayerNorm applies variance normalization across features."],
    ["linear-projection", "gelu-activation", 0.6, "Activation follows a linear projection."],
    ["softmax", "temperature-scaling", 0.85, "Temperature scales logits before softmax."],
    ["probability-distribution", "dropout", 0.55, "Dropout samples Bernoulli masks over activations."],
    ["token-embeddings", "positional-encoding", 0.9, "Positional waves are added to token embeddings."],
    ["sinusoid", "positional-encoding", 0.9, "Sinusoidal encodings use sine and cosine waves."],
    ["linear-projection", "qkv-projections", 0.95, "Q, K, and V are linear projections of input states."],
    ["token-embeddings", "qkv-projections", 0.8, "Initial Q, K, V derive from embeddings."],
    ["linear-projection", "feed-forward-network", 0.85, "Position-wise FFN stacks two linear projections."],
    ["gelu-activation", "feed-forward-network", 0.85, "GELU provides the nonlinearity inside the FFN."],
    ["backpropagation", "residual-connection", 0.8, "Residuals preserve gradient magnitudes during backprop."],
    ["layer-normalization", "residual-connection", 0.7, "Residuals pair with LayerNorm in Pre-LN blocks."],
    ["backpropagation", "adamw-optimizer", 0.85, "AdamW consumes gradients computed by backprop."],
    ["cross-entropy-loss", "label-smoothing", 0.8, "Label smoothing modifies cross-entropy targets."],
    ["qkv-projections", "scaled-dot-product-attention", 0.95, "Attention operates directly on Q, K, and V."],
    ["dot-product", "scaled-dot-product-attention", 0.95, "Similarity scores use scaled dot products."],
    ["softmax", "scaled-dot-product-attention", 0.95, "Softmax turns scores into attention weights."],
    ["positional-encoding", "scaled-dot-product-attention", 0.75, "Order information flows into attention."],
    ["adamw-optimizer", "learning-rate-warmup", 0.85, "Warmup stabilizes AdamW second-moment estimates."],
    ["scaled-dot-product-attention", "causal-masking", 0.9, "Causal masking modifies attention logits before softmax."],
    ["scaled-dot-product-attention", "self-attention", 0.95, "Self-attention applies scaled dot-product attention."],
    ["scaled-dot-product-attention", "cross-attention", 0.9, "Cross-attention applies attention across sequences."],
    ["self-attention", "multi-head-attention", 0.95, "Multi-head attention runs parallel self-attention heads."],
    ["causal-masking", "multi-head-attention", 0.65, "Decoder heads apply causal masking."],
    ["multi-head-attention", "attention-weights-interp", 0.8, "Interpretability inspects per-head attention weights."],
    ["multi-head-attention", "transformer-encoder-block", 0.95, "Encoder block wraps bidirectional multi-head attention."],
    ["feed-forward-network", "transformer-encoder-block", 0.9, "Encoder block includes a position-wise FFN."],
    ["residual-connection", "transformer-encoder-block", 0.85, "Sublayers use residual connections."],
    ["multi-head-attention", "transformer-decoder-block", 0.95, "Decoder block uses masked multi-head attention."],
    ["cross-attention", "transformer-decoder-block", 0.9, "Decoder block adds cross-attention over encoder output."],
    ["feed-forward-network", "transformer-decoder-block", 0.85, "Decoder block ends with a position-wise FFN."],
    ["causal-masking", "kv-caching", 0.85, "Past Keys/Values remain unchanged under causal masking."],
    ["qkv-projections", "kv-caching", 0.8, "Caches computed Key and Value tensors."],
    ["transformer-decoder-block", "autoregressive-decoding", 0.9, "Decoder blocks emit logits one token at a time."],
    ["temperature-scaling", "autoregressive-decoding", 0.7, "Temperature controls sampling diversity."],
    ["kv-caching", "autoregressive-decoding", 0.85, "KV caching accelerates decoding steps."],
    ["transformer-encoder-block", "transformer-architecture", 0.95, "Stacking encoder blocks forms the encoder."],
    ["transformer-decoder-block", "transformer-architecture", 0.95, "Stacking decoder blocks forms the decoder."],
    ["cross-entropy-loss", "perplexity", 0.95, "Perplexity equals exp(cross-entropy)."],
    ["autoregressive-decoding", "perplexity", 0.7, "Perplexity evaluates next-token prediction quality."],
    ["dropout", "transformer-architecture", 0.6, "Dropout regularizes attention and FFN weights."],
    ["learning-rate-warmup", "transformer-architecture", 0.65, "Transformers rely on warmup during training."],
  ];

  const rawEdges: ConceptEdge[] = edgePairs.map(([source, target, weight, reason], idx) => ({
    id: `e-${idx}`,
    source,
    target,
    weight,
    reason,
  }));

  const graph = buildValidDAG(rawNodes, rawEdges);

  const doc: StoredDocument = {
    id: "sample-40",
    title: "Transformers & Deep Learning Foundations (40 Concepts)",
    contentHash: "sample-40-fixture-v1",
    pageRange: { startPage: 1, endPage: 18, totalDocumentPages: 18 },
    isDemo: true,
    createdAt: "2026-12-21T00:00:00.000Z",
    chunks,
    graph,
    explanationCache: {
      "scaled-dot-product-attention::dot-product,softmax": {
        targetNodeId: "scaled-dot-product-attention",
        targetLabel: "Scaled Dot-Product Attention",
        origin: "in_document",
        explanation:
          "Given a Query vector $Q$ asking what to look for, Key vectors $K$ advertising what each token contains, and Value vectors $V$ holding the actual information, we score every token pair using the **dot product** $QK^\\top$. Dividing by $\\sqrt{d_k}$ prevents large dot products from pushing **softmax** into flat regions with tiny gradients:\n\n$$\\text{Attention}(Q, K, V) = \\text{softmax}\\left(\\frac{QK^\\top}{\\sqrt{d_k}}\\right) V$$\n\nThe resulting weights sum to $1$ and produce a context-aware blend of the Value vectors for every token in parallel.",
        analogy:
          "Think of searching a library catalog: your question is the Query, each book's spine tag is a Key, and the pages inside are the Value. You compare tags to your question, split 100% of your reading time proportionally across the best matches, and blend what you learn.",
        knownPrereqsUsed: ["Dot Product", "Softmax Function"],
        missingPrereqsFlagged: [
          {
            id: "qkv-projections",
            label: "Q, K, V Projections",
            reason: "Explains how input token vectors are split into separate Query, Key, and Value matrices.",
          },
          {
            id: "positional-encoding",
            label: "Positional Encoding",
            reason: "Shows how attention learns token order since the dot product itself is order-agnostic.",
          },
        ],
        sourceChunks: [chunks[9]],
        externalReference: null,
        cached: true,
      },
    },
  };

  return StoredDocumentSchema.parse(doc);
}

function buildSample300(): StoredDocument {
  const domains = [
    "Linear Algebra",
    "Probability",
    "Calculus",
    "Tokenization",
    "Embeddings",
    "Attention",
    "Architectures",
    "Optimization",
    "Regularization",
    "Inference",
    "Evaluation",
    "Systems",
  ];

  const chunks: DocumentChunk[] = [];
  for (let i = 0; i < 60; i++) {
    const domain = domains[i % domains.length];
    chunks.push({
      id: `chunk-${i}`,
      index: i,
      sectionTitle: `${domain} — Unit ${Math.floor(i / domains.length) + 1}`,
      pageNumber: i + 1,
      content: `Course notes covering ${domain} concepts, equations such as $f(x) = Wx + b$, and prerequisite links for unit ${Math.floor(i / domains.length) + 1}.`,
    });
  }

  const rawNodes: RawNode[] = [];
  const rawEdges: ConceptEdge[] = [];
  let edgeIdx = 0;

  const nodesPerDomain = 25; // 12 * 25 = 300 nodes
  for (let d = 0; d < domains.length; d++) {
    const domain = domains[d];
    const domainSlug = domain.toLowerCase().replace(/\s+/g, "-");

    for (let k = 0; k < nodesPerDomain; k++) {
      const id = `${domainSlug}-${k + 1}`;
      const isExternal = k < 2; // 24 external background roots total
      const chunkId = `chunk-${(d + k * 12) % chunks.length}`;
      const secondaryChunkId = `chunk-${(d + (k + 1) * 12) % chunks.length}`;

      rawNodes.push({
        id,
        label: `${domain} ${isExternal ? "Axiom" : "Concept"} ${k + 1}`,
        shortSummary: `${domain} concept #${k + 1} building upon foundational ${domain.toLowerCase()} theory.`,
        difficulty: k < 8 ? "beginner" : k < 17 ? "intermediate" : "advanced",
        origin: isExternal ? "external" : "in_document",
        ...(isExternal ? { wikiQuery: domain } : {}),
        sourceChunkIds: k % 3 === 0 ? [chunkId, secondaryChunkId] : [chunkId],
      });

      // Chain inside domain for clean layered DAG depth
      if (k > 0) {
        const prev = `${domainSlug}-${k}`;
        rawEdges.push({
          id: `e-${edgeIdx++}`,
          source: prev,
          target: id,
          weight: 0.85,
          reason: `${domain} ${k + 1} builds directly on ${domain} ${k}.`,
        });
      }
      if (k >= 3 && k % 4 === 0) {
        const earlier = `${domainSlug}-${k - 2}`;
        rawEdges.push({
          id: `e-${edgeIdx++}`,
          source: earlier,
          target: id,
          weight: 0.55,
          reason: `Cross-level dependency within ${domain}.`,
        });
      }
      // Sparse cross-domain bridges
      if (d > 0 && k > 2 && k % 7 === 0) {
        const prevDomainSlug = domains[d - 1].toLowerCase().replace(/\s+/g, "-");
        rawEdges.push({
          id: `e-${edgeIdx++}`,
          source: `${prevDomainSlug}-${Math.max(1, k - 2)}`,
          target: id,
          weight: 0.45,
          reason: `Applies ${domains[d - 1]} principles to ${domain}.`,
        });
      }
    }
  }

  const graph = buildValidDAG(rawNodes, rawEdges);

  const doc: StoredDocument = {
    id: "sample-300",
    title: "Complete Deep Learning Curriculum (300 Concepts)",
    contentHash: "sample-300-fixture-v1",
    pageRange: { startPage: 1, endPage: 60, totalDocumentPages: 60 },
    isDemo: false,
    createdAt: "2026-12-21T00:00:00.000Z",
    chunks,
    graph,
    explanationCache: {},
  };

  return StoredDocumentSchema.parse(doc);
}

const outDir = path.join(process.cwd(), "src", "fixtures");
mkdirSync(outDir, { recursive: true });

const sample40 = buildSample40();
const sample300 = buildSample300();

writeFileSync(path.join(outDir, "sample-40.json"), JSON.stringify(sample40, null, 2), "utf8");
writeFileSync(path.join(outDir, "sample-300.json"), JSON.stringify(sample300, null, 2), "utf8");

console.log(
  `Generated sample-40.json (${sample40.graph.nodes.length} nodes, ${sample40.graph.edges.length} edges) and sample-300.json (${sample300.graph.nodes.length} nodes, ${sample300.graph.edges.length} edges).`
);
