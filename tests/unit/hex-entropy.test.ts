import { describe, expect, it } from 'vitest';
import {
  BYTE_CLASS_NAMES,
  computeEntropyMap,
  entropy,
  entropyLabel,
  MIN_WINDOW,
  type EntropyMapData,
} from '../../src/hex/entropy';
import type { ByteSource } from '../../src/hex/source';

function memorySource(data: Uint8Array): ByteSource {
  return {
    length: data.length,
    async read(start, end) {
      const a = Math.max(0, Math.min(start, data.length));
      const b = Math.max(a, Math.min(end, data.length));
      return data.slice(a, b);
    },
  };
}

function pseudoRandom(length: number, seed = 123456789): Uint8Array {
  const out = new Uint8Array(length);
  let s = seed >>> 0;
  for (let i = 0; i < length; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    out[i] = s >>> 24;
  }
  return out;
}

describe('entropy', () => {
  it('computes Shannon entropy for known distributions', () => {
    expect(entropy(new Uint8Array(0))).toBe(0);
    expect(entropy(new Uint8Array(4096))).toBe(0);
    expect(entropy(Uint8Array.of(1, 1, 1, 2))).toBeCloseTo(0.811278, 5);
    const all = new Uint8Array(256).map((_, i) => i);
    expect(entropy(all)).toBeCloseTo(8, 10);
    expect(entropy(new Uint8Array(4096).fill(0).map((_, i) => i & 1))).toBeCloseTo(1, 10);
  });

  it('labels entropy honestly and cannot distinguish compression from encryption', () => {
    expect(entropyLabel(0.99)).toBe('padding or very repetitive');
    expect(entropyLabel(1)).toBe('structured data or text');
    expect(entropyLabel(4.99)).toBe('structured data or text');
    expect(entropyLabel(5)).toBe('often machine code');
    expect(entropyLabel(7.2)).toBe('often machine code');
    expect(entropyLabel(7.21)).toBe('compressed or encrypted');
    expect(BYTE_CLASS_NAMES).toHaveLength(6);
  });

  it('shows random 4 KB windows as high entropy and zeros as low', async () => {
    const zeros = new Uint8Array(4096);
    const random = pseudoRandom(4096, 42);
    expect(entropy(random)).toBeGreaterThan(7.2);
    expect(entropy(random)).toBeLessThanOrEqual(8);
    const data = new Uint8Array(4096 * 3);
    data.set(zeros, 0);
    data.set(random, 4096);
    data.set(new TextEncoder().encode('hello structured text '.repeat(190)).subarray(0, 4096), 8192);
    const outcome = await computeEntropyMap(memorySource(data), { windowSize: 4096, bins: 3 });
    const map = outcome.map;
    expect(map.windows).toBe(3);
    expect(map.bins).toBe(3);
    expect(map.computed).toBe(3);
    expect(map.mean[0]).toBe(0);
    expect(map.mean[1]).toBeGreaterThan(7.2);
    expect(map.mean[1]).toBeLessThanOrEqual(8);
    expect(entropyLabel(map.mean[1]!)).toBe('compressed or encrypted');
    expect(map.mean[2]).toBeLessThan(5);
    expect(map.max[0]).toBe(0);
    expect(map.max[1]).toBeGreaterThan(7.2);
    expect(map.binWindows).toEqual([1, 1, 1]);
    // Every window contributes 4096 byte classes.
    for (let bin = 0; bin < 3; bin++) {
      const total = map.classes.slice(bin * 6, bin * 6 + 6).reduce((a, b) => a + b, 0);
      expect(total).toBe(4096);
    }
    expect(outcome.cancelled).toBe(false);
    expect(outcome.scanned).toBe(data.length);
  });

  it('aggregates many windows into the capped bins with mean and max', async () => {
    // 10 windows: 9 zeros then 1 random at the end; one bin holds both mean and max.
    const data = new Uint8Array(4096 * 10);
    data.set(pseudoRandom(4096, 7), 4096 * 9);
    const outcome = await computeEntropyMap(memorySource(data), { windowSize: 4096, bins: 1 });
    const map = outcome.map;
    expect(map.bins).toBe(1);
    expect(map.windows).toBe(10);
    expect(map.mean[0]).toBeGreaterThan(0.7);
    expect(map.mean[0]).toBeLessThan(1);
    expect(map.max[0]).toBeGreaterThan(7.2);
    expect(map.binWindows).toEqual([10]);
    const empty = await computeEntropyMap(memorySource(new Uint8Array(0)));
    expect(empty.map.windows).toBe(0);
    expect(empty.map.bins).toBe(0);
    expect(empty.map.mean).toEqual([]);
  });

  it('clamps windows to at least 1024 bytes, handles partial tails and all six byte classes', async () => {
    const small = await computeEntropyMap(memorySource(Uint8Array.of(0, 0xff, 0x41, 0x0a, 0x01, 0x80)), {
      windowSize: 10,
      bins: 4,
    });
    expect(small.map.windowSize).toBe(MIN_WINDOW);
    expect(small.map.windows).toBe(1);
    expect(small.map.bins).toBe(1);
    expect(small.map.computed).toBe(1);
    expect(small.map.classes).toEqual([1, 1, 1, 1, 1, 1]);
    expect(small.map.mean[0]).toBeCloseTo(entropy(Uint8Array.of(0, 0xff, 0x41, 0x0a, 0x01, 0x80)), 10);
  });

  it('reports partial maps progressively, throttles, and can be cancelled', async () => {
    const data = pseudoRandom(4096 * 20, 99);
    const maps: Array<{ map: EntropyMapData; final: boolean }> = [];
    let progress = 0;
    const out = await computeEntropyMap(memorySource(data), {
      windowSize: 4096,
      bins: 5,
      chunkSize: 4096 * 4,
      onProgress: (done, total) => {
        expect(total).toBe(data.length);
        progress = done;
      },
      onMap: (map, final) => maps.push({ map, final }),
    });
    expect(out.map.computed).toBe(20);
    expect(progress).toBe(data.length);
    expect(maps.length).toBeGreaterThanOrEqual(1);
    expect(maps.at(-1)!.final).toBe(true);
    expect(maps.at(-1)!.map.computed).toBe(20);
    expect(maps[0]!.map.computed).toBeLessThanOrEqual(20);

    let checks = 0;
    const cancelled = await computeEntropyMap(memorySource(data), {
      windowSize: 4096,
      chunkSize: 4096 * 4,
      cancelled: () => ++checks > 2,
    });
    expect(cancelled.cancelled).toBe(true);
    expect(cancelled.map.computed).toBeLessThan(20);
    expect(cancelled.scanned).toBeLessThanOrEqual(data.length);
  });
});
