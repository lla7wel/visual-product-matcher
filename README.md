# visual-product-matcher

[![tests](https://github.com/lla7wel/visual-product-matcher/actions/workflows/ci.yml/badge.svg)](https://github.com/lla7wel/visual-product-matcher/actions/workflows/ci.yml)

**Portfolio case study:** [production context, architecture, and evidence](https://www.mohamedelbahlool.com/en/work/english-home-platform/)

Match a customer photo to a product catalog with **layered signals** instead
of a single similarity score — perceptual hashing, human-confirmed
corrections, keyword retrieval and an optional vision model, combined into an
explainable confidence with a **learning loop** that makes repeated mistakes
progressively less likely.

Derived from the image-recognition pipeline of
[Customer-Service-Agent](https://github.com/lla7wel/Customer-Service-Agent),
where it identifies home-goods products from photos customers send over
Messenger. Published here as a standalone, provider-agnostic library: storage
and vision sit behind two small interfaces, and the whole pipeline runs and
tests offline.

## The pipeline

```mermaid
flowchart TD
    Q[customer photo] --> H[dHash fingerprint]
    H --> L{learned correction<br/>within distance?}
    L -- yes --> E1[exact · 0.99<br/>a human confirmed this image before]
    L -- no --> N{near-duplicate of a<br/>reference photo?}
    N -- yes --> E2[exact<br/>same source image]
    N -- no --> V[vision describe → keywords]
    V --> R[keyword retrieval]
    H --> S[similar-hash union]
    R --> P[candidate pool]
    S --> P
    P --> RR[vision re-rank]
    RR --> C["combine: 0.55·vision ⊕ 0.45·hash<br/>(hash floor when strong)"]
    C --> O{top ≥ 0.82 and<br/>leads by ≥ 0.18?}
    O -- yes --> E3[exact]
    O -- no --> M[multiple / none —<br/>ask, never guess]
```

Two properties matter more than any single stage:

- **Never guess.** An empty pool returns `none`, not the least-bad product.
  In production this is the difference between "which color did you mean?"
  and confidently quoting the wrong item's price.
- **Get better with use.** When a human links a missed photo to the right
  product (`matcher.learn(hash, productId)`), the fingerprint is stored — a
  near-identical photo next week short-circuits the whole pipeline at
  confidence 0.99.

## Why dHash as the backbone

When your reference images are the *source photos* customers screenshot and
send back (product pages, story posts, ads), a 64-bit difference hash is
deterministic, offline, API-free — and robust to exactly the transformations
messaging apps apply: resize, recompress, recolor. The test suite proves this
property with generated images, not fixtures: a resized JPEG-60 copy lands
within 8/64 bits of its original; an unrelated image doesn't.

Vision models and embeddings still earn their place — for photos of the
*physical product* rather than of a reference image — which is why they're
first-class (optional) stages, not the foundation.

## Use

```ts
import { Matcher, MemoryStore, dhashFromBytes } from 'visual-product-matcher';

const store = new MemoryStore();
store.add({
  id: 'p1',
  name: 'Aura fiber-bead pillow, grey',
  keywords: ['pillow', 'grey', '50x70'],
  imageHashes: [await dhashFromBytes(referencePhoto)],
});

const matcher = new Matcher({
  store,
  vision: myVisionProvider,   // optional — hash + keywords work without it
});

const result = await matcher.match(customerPhotoBytes);
// { outcome: 'exact' | 'multiple' | 'none',
//   candidates: [{ product, confidence, signals, reason }],
//   queryHash, diagnostics }

// Human-in-the-loop: confirm a correction and the matcher remembers.
await matcher.learn(result.queryHash!, 'p1');
```

Production deployments implement `CandidateStore` (four methods) against
their own database or search index, and `VisionProvider` (two methods)
against any vision-capable model. `MemoryStore` is the reference
implementation used by the demos and tests.

## Verification

```bash
npm install
npm test
```

Six tests, zero fixtures, zero network: reference photos are generated
programmatically, degraded the way messaging apps degrade them, and pushed
through the full pipeline — near-duplicate detection, the never-guess
property, vision pooling/re-ranking, the learning loop round-trip, and
graceful degradation when the vision provider throws.

## Structure

```
src/
├── hash.ts          dHash fingerprinting + Hamming distance (jimp decode)
├── matcher.ts       the staged pipeline + multi-signal combine
├── memory-store.ts  reference CandidateStore (demos/tests)
└── types.ts         Product, Candidate, CandidateStore, VisionProvider
tests/               generated-image test suite (runs in CI)
```

MIT © lla7wel
