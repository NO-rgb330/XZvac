import { expect, test } from '@playwright/test';
import { boot, importFiles, runOut, textFile } from './helpers';

test('verify checks the app, fetched files and filesystem data; a missing blob is detected', async ({ page }) => {
  test.setTimeout(180_000);
  await boot(page);
  // Let the one background self-check finish first (it runs 4.5 s after the prompt),
  // so deleting a blob later cannot race with it.
  await page.waitForTimeout(5200);
  await expect(page.locator('#recovery')).toBeHidden();
  await importFiles(page, [textFile('keep.txt', 'hello intact\n'), textFile('second.txt', 'two\n')]);

  const verify = await runOut(page, 'verify', 60_000);
  expect(verify).toContain('XZvac verification');
  expect(verify).toContain('Works');
  expect(verify).toContain('Verify worker');
  expect(verify).toContain('Fetched files');
  expect(verify).toContain('Service worker');
  expect(verify).toContain('Precached files');
  expect(verify).toMatch(/\d+ files: \d+ in cache, \d+ fetched fresh, 0 missing/);
  expect(verify).toContain('Page resources');
  expect(verify).toContain('Filesystem data');
  expect(verify).toContain('Database');
  expect(verify).toContain('Inodes');
  expect(verify).toContain('File blobs');
  expect(verify).toContain('Checkpoints');
  expect(verify).toContain('Journal');
  expect(verify).toContain('2 files match 2 blobs on disk');
  expect(verify).toMatch(/Total: \d+ passed, \d+ warnings?, 0 failed/);
  expect(verify).not.toContain('[FAIL]');

  // The report is saved as JSON in the system logs folder.
  const saved = await runOut(page, 'findstr fetchedInfo C:\\system\\logs\\verify.json');
  expect(saved).toContain('fetchedInfo');

  // The standard `check` command now also runs in the independent verify worker.
  const plain = await runOut(page, 'check', 60_000);
  expect(plain).toContain('[ OK ]');
  expect(plain).toContain('Journal');
  expect(plain).toContain('no pending records');
  expect(plain).toMatch(/0 failed/);

  // Delete one blob behind XZvac's back: verify must report data loss instead of hiding it.
  const removed = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const app = await root.getDirectoryHandle('xzvac');
    const blobs = await app.getDirectoryHandle('blobs');
    let count = 0;
    for await (const [, shard] of blobs as unknown as AsyncIterable<[string, FileSystemHandle]>) {
      if (shard.kind !== 'directory') continue;
      for await (const [name] of shard as unknown as AsyncIterable<[string, FileSystemHandle]>) {
        await (shard as FileSystemDirectoryHandle).removeEntry(name);
        count++;
        break;
      }
      if (count) break;
    }
    return count;
  });
  expect(removed).toBe(1);

  const bad = await runOut(page, 'verify', 60_000);
  expect(bad).toContain('[FAIL]');
  expect(bad).toContain('File blobs');
  expect(bad).toMatch(/1 missing/);
  expect(bad).toContain('Total:');
  expect(bad).toMatch(/[1-9]\d* failed/);
  // The hint names the file whose blob is gone (any stored file, including reports from verify/check).
  expect(bad).toMatch(/verify\.json|keep\.txt|second\.txt|syscheck\.json/);
  expect(bad).not.toMatch(/Total: \d+ passed, \d+ warnings?, 0 failed/);

  // `check --json` still produces machine-readable results from the worker.
  const json = await runOut(page, 'check --json', 60_000);
  expect(json).toContain('"schema": 1');
  expect(json).toContain('"results"');
});
