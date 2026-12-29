import { describe, expect, it } from 'vitest';
import { Batcher, Histogram, clamp, mapLimit, mutex } from '../../src/lib/util';
import { distance, suggest } from '../../src/lib/levenshtein';
import { formatBytes, relativeTime, sanitize, ymd } from '../../src/shell/format';
import { joinPath, resolve, toDisplay, dirname, basename } from '../../src/shell/paths';
import { sleep } from './sleep';

describe('Histogram', () => {
  it('reports nothing when empty', () => {
    const h = new Histogram();
    expect(h.count).toBe(0);
    expect(h.mean()).toBeUndefined();
    expect(h.percentile(50)).toBeUndefined();
  });

  it('computes mean and percentiles over kept samples', () => {
    const h = new Histogram(100);
    for (const v of [5, 1, 3, 2, 4]) h.add(v);
    expect(h.count).toBe(5);
    expect(h.mean()).toBe(3);
    expect(h.percentile(0)).toBe(1);
    expect(h.percentile(50)).toBe(3);
    expect(h.percentile(99)).toBe(5);
  });

  it('keeps only the newest samples when the ring is full', () => {
    const h = new Histogram(3);
    for (const v of [100, 1, 2, 3]) h.add(v);
    expect(h.count).toBe(3);
    expect(h.percentile(0)).toBe(1);
    expect(h.percentile(99)).toBe(3);
  });
});

describe('mutex, mapLimit, Batcher, clamp', () => {
  it('serialises async work', async () => {
    const run = mutex();
    const order: string[] = [];
    const p1 = run(async () => {
      order.push('a-start');
      await sleep(10);
      order.push('a-end');
      return 1;
    });
    const p2 = run(async () => {
      order.push('b');
      return 2;
    });
    expect(await Promise.all([p1, p2])).toEqual([1, 2]);
    expect(order).toEqual(['a-start', 'a-end', 'b']);
  });

  it('mapLimit visits every item with bounded concurrency', async () => {
    const seen: number[] = [];
    let active = 0;
    let peak = 0;
    await mapLimit([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
      active++;
      peak = Math.max(peak, active);
      await sleep(2);
      seen.push(n);
      active--;
    });
    expect(seen.sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(peak).toBeLessThanOrEqual(3);
  });

  it('Batcher flushes in batches and waits for the sink', async () => {
    const batches: number[][] = [];
    const b = new Batcher<number>(
      async (items) => {
        batches.push(items);
      },
      2,
      5,
    );
    b.add(1);
    b.add(2);
    b.add(3);
    await b.flush();
    expect(batches.flat().sort((x, y) => x - y)).toEqual([1, 2, 3]);
    expect(batches.every((x) => x.length <= 2)).toBe(true);
  });

  it('clamp keeps values in range', () => {
    expect(clamp(5, 0, 10)).toBe(5);
    expect(clamp(-1, 0, 10)).toBe(0);
    expect(clamp(11, 0, 10)).toBe(10);
  });
});

describe('levenshtein', () => {
  it('measures edit distance', () => {
    expect(distance('kitten', 'sitting')).toBe(3);
    expect(distance('same', 'same')).toBe(0);
    expect(distance('', 'abc')).toBe(3);
  });

  it('suggests a close command name and nothing for unrelated input', () => {
    expect(suggest('dr', ['dir', 'del', 'copy', 'tree'])).toBe('dir');
    expect(suggest('summry', ['summary', 'commit', 'tree'])).toBe('summary');
    expect(suggest('zzzzzz', ['dir', 'del', 'copy'])).toBeUndefined();
  });
});

describe('format helpers', () => {
  it('formatBytes uses binary units', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1023)).toBe('1,023 B'.replace(',', ''));
    expect(formatBytes(1024)).toBe('1.0 KB');
    expect(formatBytes(1024 * 1024 * 1.5)).toBe('1.5 MB');
    expect(formatBytes(1024 ** 3)).toBe('1.0 GB');
  });

  it('sanitize neutralises control characters but keeps tabs and newlines', () => {
    expect(sanitize('ok\ttext\nnext')).toBe('ok\ttext\nnext');
    expect(sanitize('bad\u001b[31mred')).toBe('bad·[31mred');
    expect(sanitize('a\r\nb')).toBe('a\nb');
  });

  it('relativeTime rounds into friendly units', () => {
    const now = 1_000_000_000_000;
    expect(relativeTime(now - 10_000, now)).toBe('just now');
    expect(relativeTime(now - 5 * 60_000, now)).toBe('5 minutes ago');
    expect(relativeTime(now - 3 * 3_600_000, now)).toBe('3 hours ago');
    expect(relativeTime(now - 2 * 86_400_000, now)).toBe('2 days ago');
  });

  it('ymd prints a local YYYY-MM-DD date', () => {
    expect(ymd(new Date(2026, 0, 5))).toBe('2026-01-05');
  });
});

describe('path helpers', () => {
  it('resolves relative paths against the working folder', () => {
    expect(resolve('/home/user', 'notes.txt')).toBe('/home/user/notes.txt');
    expect(resolve('/home/user/docs', '../a.txt')).toBe('/home/user/a.txt');
    expect(resolve('/home/user', '..')).toBe('/home');
    expect(resolve('/home/user', 'C:\\home\\user\\x.txt')).toBe('/home/user/x.txt');
    expect(resolve('/home/user', '/home/user/y.txt')).toBe('/home/user/y.txt');
    expect(resolve('/home/user', '..\\..\\..')).toBe('/');
  });

  it('toDisplay hides the home folder behind C:\\home\\user', () => {
    expect(toDisplay('/home/user')).toBe('C:\\home\\user');
    expect(toDisplay('/home/user/docs/a.txt')).toBe('C:\\home\\user\\docs\\a.txt');
    expect(toDisplay('/system/logs')).toBe('C:\\system\\logs');
    expect(toDisplay('/')).toBe('C:\\');
  });

  it('dirname, basename and joinPath behave like their cmd counterparts', () => {
    expect(dirname('/home/user/docs/a.txt')).toBe('/home/user/docs');
    expect(dirname('/home/user')).toBe('/home');
    expect(basename('/home/user/docs/a.txt')).toBe('a.txt');
    expect(joinPath('/home/user', 'docs')).toBe('/home/user/docs');
    expect(joinPath('/home/user/docs', 'a.txt')).toBe('/home/user/docs/a.txt');
  });
});
