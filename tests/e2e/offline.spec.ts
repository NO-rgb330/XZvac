import { expect, test } from '@playwright/test';
import { appended, boot, bufferText, importFiles, textFile, waitIdle } from './helpers';

test('the merged service worker takes control, keeps isolation and serves the app offline', async ({ page, context }) => {
  test.setTimeout(120_000);
  await boot(page);
  await importFiles(page, [textFile('offline.txt', 'saved before going offline\n')]);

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
  await context.setOffline(false);

  // The file saved before going offline is still there.
  const before = await bufferText(page);
  await page.keyboard.type('type offline.txt', { delay: 1 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(100);
  await waitIdle(page);
  expect(appended(before, await bufferText(page))).toContain('saved before going offline');
});
