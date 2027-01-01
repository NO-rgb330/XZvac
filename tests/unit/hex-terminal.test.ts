import { describe, expect, it } from 'vitest';
import { formatEntropyGraph, formatFindingLine, formatHexdump } from '../../src/hex/terminal';
import type { EntropyMapData } from '../../src/hex/entropy';
import type { Finding } from '../../src/hex/signatures/types';

describe('hex terminal formatters', () => {
  it('formats hexdump rows with offsets, padding and ASCII gutter', () => {
    const bytes = Uint8Array.from([0x7f, 0x45, 0x4c, 0x46, 0x00, 0x41, 0x0a, 0x1b, 0x20, 0x7e]);
    const text = formatHexdump(bytes, 0x10);
    const lines = text.trimEnd().split('\n');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toBe('00000010  7F 45 4C 46 00 41 0A 1B  20 7E                    |.ELF.A.. ~|');
    const multi = formatHexdump(Uint8Array.from({ length: 20 }, (_, i) => i), 0).trimEnd().split('\n');
    expect(multi).toHaveLength(2);
    expect(multi[1]).toMatch(/^00000010  10 11 12 13 /);
    expect(formatHexdump(new Uint8Array(0), 0)).toBe('');
  });

  it('draws an entropy graph from map bins and labels honestly', () => {
    const map: EntropyMapData = {
      windowSize: 4096,
      bins: 2,
      windows: 2,
      computed: 2,
      mean: [0.5, 7.9],
      max: [0.5, 7.99],
      classes: new Array(12).fill(0),
      binWindows: [1, 1],
    };
    const graph = formatEntropyGraph(map, 8192, 24);
    const lines = graph.trimEnd().split('\n');
    expect(lines[0]).toContain('2 windows of 4096 bytes');
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain('0.50');
    expect(lines[1]).toContain('padding or very repetitive');
    expect(lines[2]).toContain('7.90');
    expect(lines[2]).toContain('compressed or encrypted');
    expect(lines[1]).toContain('|');
    const empty: EntropyMapData = {
      windowSize: 4096,
      bins: 0,
      windows: 0,
      computed: 0,
      mean: [],
      max: [],
      classes: [],
      binWindows: [],
    };
    expect(formatEntropyGraph(empty, 0)).toContain('empty');
  });

  it('formats finding summary lines with offset, confidence, type and size', () => {
    const f: Finding = {
      offset: 0x20,
      length: 128,
      type: 'PNG image',
      confidence: 'high',
      reasons: ['PNG signature and IHDR chunk matched'],
      meta: { width: 1, height: 1, extra: 9, more: 10, fifth: 11, sixth: 12, seventh: 13 },
    };
    const line = formatFindingLine(f);
    expect(line).toMatch(/^0x00000020  high    PNG image size=128  width=1, height=1/);
    expect(line).not.toContain('seventh=13');
    expect(line).toContain('(PNG signature and IHDR chunk matched)');
  });
});
