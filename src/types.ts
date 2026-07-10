/** A catalog product as the matcher sees it. */
export interface Product {
  id: string;
  name: string;
  /** Extra text the retrieval layer may search (keywords, category, aliases). */
  keywords?: string[];
  /** dHash fingerprints of this product's reference images (16 hex chars each). */
  imageHashes?: string[];
}

export interface Candidate {
  product: Product;
  /** 0..1 — combined confidence across all contributing signals. */
  confidence: number;
  /** Which signals produced/supported this candidate. */
  signals: MatchSignal[];
  reason: string;
}

export type MatchSignal =
  | 'learned_correction'
  | 'hash_near_duplicate'
  | 'hash_similar'
  | 'vision_description'
  | 'keyword_retrieval'
  | 'vision_rerank';

export interface MatchResult {
  outcome: 'exact' | 'multiple' | 'none';
  candidates: Candidate[];
  /** Fingerprint of the query image (reusable for the learning loop). */
  queryHash: string | null;
  /** Per-stage diagnostics for observability/debug UIs. */
  diagnostics: Record<string, unknown>;
}

/**
 * Retrieval + learning storage. Implement this against your catalog
 * (SQL, search index, in-memory…). `MemoryStore` is the reference
 * implementation.
 */
export interface CandidateStore {
  /** Products whose reference images are within `maxDistance` of `hash`, nearest first. */
  byImageHash(hash: string, maxDistance: number, limit: number): Promise<Product[]>;
  /** Keyword search over names/keywords. */
  byKeywords(terms: string[], limit: number): Promise<Product[]>;
  /** Nearest learned correction within `maxDistance`, if any. */
  learnedMatch(hash: string, maxDistance: number): Promise<Product | null>;
  /** Persist a confirmed human correction: `hash` belongs to `productId`. */
  saveCorrection(hash: string, productId: string): Promise<void>;
}

/**
 * Optional vision provider (an LLM with vision, a captioning model, …).
 * The matcher degrades gracefully when absent or failing: hash + keyword
 * signals still produce candidates.
 */
export interface VisionProvider {
  /** Describe the query image → search keywords. */
  describe(image: Buffer): Promise<{ keywords: string[] } | null>;
  /**
   * Rank candidate products against the query image → productId → 0..1
   * confidence. Missing ids are treated as 0.
   */
  rerank(image: Buffer, candidates: Product[]): Promise<Map<string, number> | null>;
}

export interface MatcherOptions {
  store: CandidateStore;
  vision?: VisionProvider;
  /** Candidate pool ceiling per retrieval track. */
  searchLimit?: number;
  /** Confidence needed to call a single top result "exact". */
  exactThreshold?: number;
  /** Minimum lead over the runner-up to call it "exact". */
  exactLead?: number;
}
