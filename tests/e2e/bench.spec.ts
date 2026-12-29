import { expect, test } from '@playwright/test';
import { boot, run, runOut } from './helpers';

test('bench write sweep, read, cat, tree, memory, boot and image report real measurements', async ({ page }) => {
  test.setTimeout(300_000);
  await boot(page);

  const sweep = await runOut(page, 'bench write --sweep --files 6 --size 512KB', 150_000);
  expect(sweep).toContain('chunk');
  expect(sweep).toContain('workers');
  expect(sweep).toContain('files/s');
  expect(sweep).toContain('MB/s');
  expect(sweep).toContain('p50 ms');
  expect(sweep).toContain('p99 ms');
  expect(sweep).toMatch(/64 KB\s+\d+/);
  expect(sweep).toMatch(/256 KB\s+\d+/);
  expect(sweep).toMatch(/1 MB\s+\d+/);
  expect(sweep).toContain('Sweep: 6 files x 512 KB per row');
  expect(sweep).toContain('Random data, warm-up discarded, temporary files removed.');
  expect(sweep).toMatch(/Chrome \d+\./);

  const read = await runOut(page, 'bench read --files 4 --size 256KB --workers 2', 90_000);
  expect(read).toContain('Read 4 files x 256 KB');
  expect(read).toContain('files/s');
  expect(read).toMatch(/Chrome \d+\./);

  const cat = await runOut(page, 'bench cat', 90_000);
  expect(cat).toContain('cat path: readFirstLines');
  expect(cat).toContain('lines');
  expect(cat).toContain('cold ms');
  expect(cat).toContain('warm ms');
  expect(cat).toMatch(/\b20\b/);
  expect(cat).toMatch(/\b10000\b/);

  const tree = await runOut(page, 'bench tree --files 2000', 60_000);
  expect(tree).toContain('2,000 files');
  expect(tree).toContain('first screen');
  expect(tree).toContain('budget: first screen under 500 ms');
  expect(tree).toMatch(/walk \d/);

  const memory = await runOut(page, 'bench memory --files 1000', 90_000);
  expect(memory).toContain('added 1,000 entries');
  expect(memory).toContain('Whole origin (page + workers)');
  expect(memory).toMatch(/(MB|unavailable)/);

  const bootBench = await runOut(page, 'bench boot --files 1000', 90_000);
  expect(bootBench).toContain('IndexedDB read (loadAllInodes)');
  expect(bootBench).toContain('Tree.load (sorted children)');
  expect(bootBench).toContain('This is the index part of boot only');

  const image = await runOut(page, 'bench image --count 2 --max-dim 320 --quality 0.75 --workers 2', 120_000);
  expect(image).toContain('decode ms/img');
  expect(image).toContain('draw ms/img');
  expect(image).toContain('encode ms/img');
  expect(image).toContain('write ms/img');
  expect(image).toContain('Warm-up was not skipped');

  // The deterministic diff engine benchmark reports real timings for its cases.
  const diff = await runOut(page, 'bench diff --count 2', 90_000);
  expect(diff).toContain('Diff engine in the core worker');
  expect(diff).toContain('500 lines, 10 edits');
  expect(diff).toContain('2,000 lines, 50 edits');
  expect(diff).toContain('2,000 lines, rewritten');
  expect(diff).toContain('symbol map, 2,000 lines');
  expect(diff).toMatch(/median/);
  expect(diff).toContain('Chrome');

  // Benchmarks wrote only to C:\system\bench and cleaned up after themselves.
  const dir = await runOut(page, 'dir');
  expect(dir).not.toContain('bench');
  const perf = await runOut(page, 'perf');
  expect(perf).toMatch(/bench|last/i);
});
