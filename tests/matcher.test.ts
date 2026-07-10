import { test } from 'node:test';
import assert from 'node:assert/strict';
import Jimp from 'jimp';
import { Matcher, MemoryStore, dhashFromBytes, hammingHex, NEAR_DUPLICATE_MAX } from '../src/index.js';
import type { Product, VisionProvider } from '../src/index.js';

/** Deterministic synthetic "product photo": a colored gradient with a stripe. */
async function makeImage(seed: number, width = 200, height = 160): Promise<Buffer> {
  const img = new Jimp(width, height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const r = (x * (seed + 3)) % 256;
      const g = (y * (seed + 7)) % 256;
      const b = (x + y * seed) % 256;
      const stripe = y % (10 + seed) < 4 ? 255 : 0;
      img.setPixelColor(Jimp.rgbaToInt((r + stripe) % 256, g, b, 255), x, y);
    }
  }
  return img.getBufferAsync(Jimp.MIME_PNG);
}

/** The same photo as a customer would send it: resized + JPEG-compressed. */
async function degrade(bytes: Buffer): Promise<Buffer> {
  const img = await Jimp.read(bytes);
  img.resize(120, 96).quality(60);
  return img.getBufferAsync(Jimp.MIME_JPEG);
}

async function productFrom(id: string, name: string, seed: number, keywords: string[] = []): Promise<{ product: Product; photo: Buffer }> {
  const photo = await makeImage(seed);
  const hash = await dhashFromBytes(photo);
  assert.ok(hash, 'reference photo must hash');
  return { product: { id, name, keywords, imageHashes: [hash!] }, photo };
}

test('dHash: a resized+compressed copy is a near-duplicate, a different image is far', async () => {
  const original = await makeImage(2);
  const copy = await degrade(original);
  const other = await makeImage(9);
  const h1 = await dhashFromBytes(original);
  const h2 = await dhashFromBytes(copy);
  const h3 = await dhashFromBytes(other);
  assert.ok(h1 && h2 && h3);
  assert.ok(hammingHex(h1, h2) <= NEAR_DUPLICATE_MAX, `copy distance ${hammingHex(h1, h2)}`);
  assert.ok(hammingHex(h1, h3) > NEAR_DUPLICATE_MAX, `unrelated distance ${hammingHex(h1, h3)}`);
});

test('near-duplicate reference photo short-circuits to an exact match', async () => {
  const store = new MemoryStore();
  const pillow = await productFrom('p1', 'Grey pillow', 2, ['pillow', 'grey']);
  const towel = await productFrom('p2', 'White towel', 9, ['towel', 'white']);
  store.add(pillow.product, towel.product);

  const matcher = new Matcher({ store });
  const result = await matcher.match(await degrade(pillow.photo));
  assert.equal(result.outcome, 'exact');
  assert.equal(result.candidates[0].product.id, 'p1');
  assert.ok(result.candidates[0].signals.includes('hash_near_duplicate'));
});

test('unknown image with no vision provider returns none — never a guess', async () => {
  const store = new MemoryStore();
  store.add((await productFrom('p1', 'Grey pillow', 2)).product);
  const matcher = new Matcher({ store });
  const result = await matcher.match(await makeImage(13));
  assert.equal(result.outcome, 'none');
  assert.equal(result.candidates.length, 0);
});

test('vision provider builds the pool and re-ranks it', async () => {
  const store = new MemoryStore();
  const pillow = await productFrom('p1', 'Grey pillow', 2, ['pillow']);
  const towel = await productFrom('p2', 'White towel', 9, ['towel']);
  store.add(pillow.product, towel.product);

  const vision: VisionProvider = {
    async describe() { return { keywords: ['pillow', 'towel'] }; },
    async rerank(_img, candidates) {
      return new Map(candidates.map((c) => [c.id, c.id === 'p2' ? 0.9 : 0.2]));
    },
  };
  const matcher = new Matcher({ store, vision });
  const result = await matcher.match(await makeImage(13)); // matches nothing by hash
  assert.equal(result.candidates[0].product.id, 'p2');
  assert.ok(result.candidates[0].signals.includes('vision_rerank'));
});

test('learning loop: a confirmed correction wins next time', async () => {
  const store = new MemoryStore();
  const pillow = await productFrom('p1', 'Grey pillow', 2, ['pillow']);
  store.add(pillow.product);
  const matcher = new Matcher({ store });

  const customerPhoto = await makeImage(13); // not similar to any reference
  const miss = await matcher.match(customerPhoto);
  assert.equal(miss.outcome, 'none');

  // A human links the photo to the right product…
  assert.ok(miss.queryHash);
  await matcher.learn(miss.queryHash!, 'p1');

  // …and a near-identical photo now matches instantly with high confidence.
  const hit = await matcher.match(await degrade(customerPhoto));
  assert.equal(hit.outcome, 'exact');
  assert.equal(hit.candidates[0].product.id, 'p1');
  assert.ok(hit.candidates[0].signals.includes('learned_correction'));
});

test('vision failure degrades instead of throwing', async () => {
  const store = new MemoryStore();
  const pillow = await productFrom('p1', 'Grey pillow', 2, ['pillow']);
  store.add(pillow.product);
  const vision: VisionProvider = {
    async describe() { throw new Error('provider down'); },
    async rerank() { throw new Error('provider down'); },
  };
  const matcher = new Matcher({ store, vision });
  const result = await matcher.match(await degrade(pillow.photo));
  assert.equal(result.outcome, 'exact'); // the hash signal carried it
});
