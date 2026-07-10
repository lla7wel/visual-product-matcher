/**
 * In-memory reference implementation of CandidateStore. Fine for demos, tests
 * and small catalogs; production deployments implement the same four methods
 * against their database or search index.
 */
import { hammingHex } from './hash.js';
import type { CandidateStore, Product } from './types.js';

export class MemoryStore implements CandidateStore {
  private products = new Map<string, Product>();
  private corrections: { hash: string; productId: string }[] = [];

  add(...products: Product[]): void {
    for (const p of products) this.products.set(p.id, p);
  }

  async byImageHash(hash: string, maxDistance: number, limit: number): Promise<Product[]> {
    const scored: { p: Product; d: number }[] = [];
    for (const p of this.products.values()) {
      let best = 999;
      for (const h of p.imageHashes ?? []) {
        const d = hammingHex(hash, h);
        if (d < best) best = d;
      }
      if (best <= maxDistance) scored.push({ p, d: best });
    }
    return scored.sort((a, b) => a.d - b.d).slice(0, limit).map((x) => x.p);
  }

  async byKeywords(terms: string[], limit: number): Promise<Product[]> {
    const needles = terms.map((t) => t.toLowerCase()).filter(Boolean);
    if (!needles.length) return [];
    const scored: { p: Product; s: number }[] = [];
    for (const p of this.products.values()) {
      const hay = [p.name, ...(p.keywords ?? [])].join(' ').toLowerCase();
      const s = needles.filter((n) => hay.includes(n)).length;
      if (s > 0) scored.push({ p, s });
    }
    return scored.sort((a, b) => b.s - a.s).slice(0, limit).map((x) => x.p);
  }

  async learnedMatch(hash: string, maxDistance: number): Promise<Product | null> {
    let best: { productId: string; d: number } | null = null;
    for (const c of this.corrections) {
      const d = hammingHex(hash, c.hash);
      if (d <= maxDistance && (!best || d < best.d)) best = { productId: c.productId, d };
    }
    return best ? this.products.get(best.productId) ?? null : null;
  }

  async saveCorrection(hash: string, productId: string): Promise<void> {
    this.corrections.push({ hash, productId });
  }
}
