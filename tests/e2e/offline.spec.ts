import { expect, test } from '@playwright/test';
import { appended, boot, bufferText, focusTerminal, importFiles, run, textFile, waitIdle } from './helpers';

test('the merged service worker takes control, keeps isolation and serves the app offline', async ({ page, context }) => {
  test.setTimeout(120_000);
  await boot(page);
  await importFiles(page, [
    textFile('offline.txt', 'saved before going offline\n'),
    { name: 'code.bin', mimeType: 'application/octet-stream', buffer: Buffer.from('554889e5c3', 'hex') },
  ]);

  // The merged worker installs, activates, claims the page and controls reloads.
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null, undefined, { timeout: 30_000 });
  await page.reload();
  await page.waitForFunction(() => window.__xzvac?.ready?.() === true, undefined, { timeout: 45_000 });
  await waitIdle(page);
  expect(await page.evaluate(() => self.crossOriginIsolated)).toBe(true);
  expect(await page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);

  // Go offline: the precached app must still boot, with its workers and data.
  await context.setOffline(true);
  await page.reload();
  await page.waitForFunction(() => window.__xzvac?.ready?.() === true, undefined, { timeout: 45_000 });
  await waitIdle(page);
  const text = await bufferText(page);
  expect(text).toContain('XZvac [Version 1.0.16]');
  expect(text).toMatch(/C:\\home\\user>/);
  expect(await page.evaluate(() => self.crossOriginIsolated)).toBe(true);

  // Disassembly works offline too: its command chunk, worker, vendored Capstone
  // chunk and WASM are all precached and served by the service worker.
  await run(page, 'hex code.bin');
  await expect(page.locator('#tab-hex')).toBeVisible({ timeout: 30_000 });
  await page.click('#hx-tools-btn');
  await page.click('.hx-tools-tab[data-ttab="disasm"]');
  await page.selectOption('#hx-dis-arch', 'x86_64');
  await page.click('#hx-dis-run');
  await expect(page.locator('#hx-dis-rows tr.hx-dis-row').first()).toContainText('push', { timeout: 30_000 });
  await expect(page.locator('#hx-dis-arch-label')).toContainText('x86-64');
  await page.click('#tab-btn-cmd');
  await focusTerminal(page);
  await waitIdle(page);

  await context.setOffline(false);

  // The file saved before going offline is still there.
  const before = await bufferText(page);
  await page.keyboard.type('type offline.txt', { delay: 1 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(100);
  await waitIdle(page);
  expect(appended(before, await bufferText(page))).toContain('saved before going offline');
});
