import { expect, test } from '@playwright/test';
import { boot, bufferText, run, runOut } from './helpers';

test('shows the skull splash, then the version banner and a cmd prompt', async ({ page }) => {
  await page.goto('/');
  // The splash is plain HTML in index.html, so it is visible before any module runs.
  await expect(page.locator('#splash')).toBeVisible();
  const art = await page.locator('#splash-art').innerText();
  const artLines = art.split('\n').filter((l) => l.trim().length > 0);
  expect(artLines.length).toBeGreaterThan(10);
  expect(artLines.length).toBeLessThanOrEqual(30);
  expect(Math.max(...artLines.map((l) => l.length))).toBeLessThanOrEqual(65);

  await page.waitForFunction(() => window.__xzvac?.ready?.() === true, undefined, { timeout: 45_000 });
  await expect(page.locator('#splash')).toBeHidden();
  await expect(page.locator('#titlebar')).toContainText('XZvac Command Prompt');
  // Uploads are off per tab until asked for.
  await expect(page.locator('#uploads-badge')).toBeHidden();

  expect(await page.evaluate(() => self.crossOriginIsolated)).toBe(true);
  const text = await bufferText(page);
  expect(text).toContain('XZvac [Version 1.0.0]');
  expect(text).toMatch(/C:\\home\\user>/);
  expect(text.toLowerCase()).not.toContain('welcome');

  // `fileupload true` turns the badge on.
  await run(page, 'fileupload true');
  await expect(page.locator('#uploads-badge')).toBeVisible();
  await expect(page.locator('#title')).toContainText('[uploads on]');
});

test('needs a recent Chrome: a missing API gives a plain message', async ({ page }) => {
  await page.addInitScript(() => {
    try {
      Object.defineProperty(window, 'OffscreenCanvas', { value: undefined, configurable: true });
    } catch {
      /* ignore */
    }
  });
  await page.goto('/');
  await expect(page.locator('#splash-msg')).toContainText('XZvac needs a recent version of Google Chrome.');
  await expect(page.locator('#splash-msg')).toContainText('Missing: OffscreenCanvas');
  // The splash stays up with the message; no terminal was started behind it.
  await expect(page.locator('#splash')).toBeVisible();
  expect(await page.evaluate(() => typeof window.__xzvac)).toBe('undefined');
});

test('boot leaves a clean journal and a passing check', async ({ page }) => {
  await boot(page);
  const out = await runOut(page, 'check', 60_000);
  expect(out).toContain('Journal');
  expect(out).toContain('no pending records');
  expect(out).toMatch(/0 failed/);
  // The check's own report file does not count as an error.
  expect(out).not.toContain('[FAIL]');
});
