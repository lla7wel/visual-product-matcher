/**
 * The staged matching pipeline. Signals run cheapest-first and identity-first;
 * a confident early signal short-circuits the expensive ones:
 *
 *   1. learned corrections   (a human already told us what this image is)
 *   2. near-duplicate dHash  (the query IS one of our reference photos)
 *   3. vision description → keyword retrieval  (build a candidate pool)
 *   4. similar-hash union    (visually close references join the pool)
 *   5. vision re-rank + multi-signal combine   (hash similarity ⊕ vision score)
 *
 * Every stage is optional-failure: a missing vision provider, an undecodable
 * image or an empty store narrows the result instead of throwing. The matcher
 * never invents a candidate — an empty pool returns outcome 'none' so the
 * caller can ask a clarifying question instead of guessing.
 */
import { dhashFromBytes, hammingHex, hammingSimilarity, NEAR_DUPLICATE_MAX, SIMILAR_MAX } from './hash.js';
import type { Candidate, MatcherOptions, MatchResult, Product } from './types.js';

const DEFAULTS = { searchLimit: 40, exactThreshold: 0.82, exactLead: 0.18 };

export class Matcher {
  private readonly opts: Required<Omit<MatcherOptions, 'vision'>> & Pick<MatcherOptions, 'vision'>;

  constructor(options: MatcherOptions) {
    this.opts = { ...DEFAULTS, ...options };
  }

  async match(image: Buffer): Promise<MatchResult> {
    const diagnostics: Record<string, unknown> = {};
    const { store, vision, searchLimit } = this.opts;

    const queryHash = await dhashFromBytes(image);
    diagnostics.query_hash = queryHash;

    if (queryHash) {
      // 1. Learned corrections — the strongest signal we have.
      const learned = await store.learnedMatch(queryHash, SIMILAR_MAX);
      if (learned) {
        diagnostics.learned_correction = true;
        return this.finish('exact', [this.candidate(learned, 0.99, ['learned_correction'], 'learned from a confirmed correction')], queryHash, diagnostics);
      }

      // 2. Near-duplicate of a reference photo.
      const nearDup = await store.byImageHash(queryHash, NEAR_DUPLICATE_MAX, 1);
      if (nearDup.length) {
        const d = bestDistance(nearDup[0], queryHash);
        diagnostics.hash_near_duplicate = d;
        return this.finish('exact', [this.candidate(nearDup[0], hammingSimilarity(d), ['hash_near_duplicate'], 'same reference photo')], queryHash, diagnostics);
      }
    }

    // 3. Vision description → keyword retrieval.
    let pool: Product[] = [];
    let visionKeywords: string[] = [];
    if (vision) {
      const described = await vision.describe(image).catch(() => null);
      if (described?.keywords.length) {
        visionKeywords = described.keywords;
        diagnostics.vision_keywords = visionKeywords;
        pool = await store.byKeywords(visionKeywords, searchLimit);
      }
    }

    // 4. Similar-hash union.
    if (queryHash) {
      const similar = await store.byImageHash(queryHash, SIMILAR_MAX, 10);
      const have = new Set(pool.map((p) => p.id));
      for (const p of similar) if (!have.has(p.id)) pool.push(p);
      diagnostics.similar_hash_candidates = similar.length;
    }
    diagnostics.pool_size = pool.length;
    if (!pool.length) {
      return this.finish('none', [], queryHash, diagnostics);
    }

    // 5. Vision re-rank + multi-signal combine.
    let visionScores: Map<string, number> | null = null;
    if (vision) {
      visionScores = await vision.rerank(image, pool).catch(() => null);
      diagnostics.vision_rerank = visionScores !== null;
    }

    const candidates = pool
      .map((p) => this.combine(p, queryHash, visionScores, visionKeywords))
      .filter((c): c is Candidate => c !== null)
      .sort((a, b) => b.confidence - a.confidence)
      .slice(0, 8);

    if (!candidates.length) return this.finish('none', [], queryHash, diagnostics);

    const [top, second] = candidates;
    const exact = top.confidence >= this.opts.exactThreshold &&
      (!second || top.confidence - second.confidence >= this.opts.exactLead);
    return this.finish(exact ? 'exact' : 'multiple', candidates, queryHash, diagnostics);
  }

  /** Feed a confirmed human decision back: future near-identical images match instantly. */
  async learn(queryHash: string, productId: string): Promise<void> {
    await this.opts.store.saveCorrection(queryHash, productId);
  }

  private combine(
    p: Product,
    queryHash: string | null,
    visionScores: Map<string, number> | null,
    visionKeywords: string[],
  ): Candidate | null {
    const signals: Candidate['signals'] = [];
    const visionScore = visionScores?.get(p.id) ?? 0;
    if (visionScore > 0) signals.push('vision_rerank');
    const dist = queryHash ? bestDistance(p, queryHash) : 999;
    const hashSim = hammingSimilarity(dist);
    if (dist <= SIMILAR_MAX) signals.push('hash_similar');
    if (visionKeywords.length) signals.push('keyword_retrieval');

    let confidence: number;
    if (queryHash && dist < 999) {
      // Weighted blend, with a floor when the hash alone is strong evidence.
      confidence = 0.55 * visionScore + 0.45 * hashSim;
      if (dist <= SIMILAR_MAX) confidence = Math.max(confidence, 0.6 + hashSim * 0.3);
    } else {
      confidence = visionScore;
    }
    // Vision unavailable: keep keyword/hash retrieval visible at low confidence
    // so the caller gets plausible options rather than an empty result.
    if (visionScores === null && confidence === 0 && signals.length) confidence = 0.3;

    if (confidence <= 0) return null;
    const reason = signals.includes('hash_similar') ? 'similar reference photo' : 'visual match';
    return this.candidate(p, Math.min(1, confidence), signals, reason);
  }

  private candidate(product: Product, confidence: number, signals: Candidate['signals'], reason: string): Candidate {
    return { product, confidence, signals, reason };
  }

  private finish(outcome: MatchResult['outcome'], candidates: Candidate[], queryHash: string | null, diagnostics: Record<string, unknown>): MatchResult {
    diagnostics.outcome = outcome;
    return { outcome, candidates, queryHash, diagnostics };
  }
}

function bestDistance(p: Product, hash: string): number {
  let best = 999;
  for (const h of p.imageHashes ?? []) {
    const d = hammingHex(hash, h);
    if (d < best) best = d;
  }
  return best;
}
