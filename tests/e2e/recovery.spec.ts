import { expect, test } from '@playwright/test';
import { boot, bufferText, runOut } from './helpers';

test('launch help is refused in the normal command prompt', async ({ page }) => {
  test.setTimeout(120_000);
  await boot(page);
  const refused = await runOut(page, 'launch help');
  expect(refused).toContain("'launch help' is not a command prompt command");
  expect(refused).toContain('recovery box');
  // It is not a wrapper for the help command, opens no tab and shows no recovery box.
  expect(await page.evaluate(() => window.__xzvac!.tabs())).toEqual(['cmd']);
  await expect(page.locator('#recovery')).toBeHidden();
  const viaNewtab = await runOut(page, 'launch newtab help');
  expect(viaNewtab).toContain("'launch help' is not a command prompt command");
  expect(await page.evaluate(() => window.__xzvac!.tabs())).toEqual(['cmd']);
  // The real launch command still works, and the prompt is otherwise unaffected.
  expect(await runOut(page, 'echo still here')).toContain('still here');
  await runOut(page, 'launch newtab notepad');
  expect(await page.evaluate(() => window.__xzvac!.tabs())).toEqual(['cmd', 'notepad']);
  await page.click('#tab-btn-cmd');
  const bad = await runOut(page, 'launch newtab calculator');
  expect(bad).toContain("I can open IDE, media player, summariser, hex analyser or toolkit");
  expect(await page.evaluate(() => window.__xzvac!.tabs())).toEqual(['cmd', 'notepad']);
});

test('the background self-check passes silently after boot', async ({ page }) => {
  test.setTimeout(120_000);
  await boot(page);
  // autoVerify runs 4.5 s after the prompt appears; nothing should interrupt the user.
  await page.waitForTimeout(5800);
  await expect(page.locator('#recovery')).toBeHidden();
  expect(await runOut(page, 'echo calm')).toContain('calm');
});

test('the recovery box opens on errors and accepts only launch help', async ({ page }) => {
  test.setTimeout(180_000);
  await boot(page);

  // A real error event: the page's error listener opens the recovery box.
  await page.evaluate(() => {
    window.dispatchEvent(
      new ErrorEvent('error', { message: 'Simulated failure for the recovery test', error: new Error('Simulated failure for the recovery test') }),
    );
  });
  await expect(page.locator('#recovery')).toBeVisible();
  await expect(page.locator('#recovery-msg')).toContainText('Simulated failure for the recovery test');
  await expect(page.locator('#recovery-input')).toBeFocused();

  // Anything other than `launch help` is refused and never reaches the terminal.
  await page.keyboard.type('help');
  await page.keyboard.press('Enter');
  await expect(page.locator('#recovery-err')).toContainText('not accepted here');
  await expect(page.locator('#recovery-out')).toBeHidden();
  await page.keyboard.type('echo this must not reach the terminal');
  await page.keyboard.press('Enter');
  await expect(page.locator('#recovery-err')).toContainText('not accepted here');
  await page.keyboard.type('launch newtab notepad');
  await page.keyboard.press('Enter');
  await expect(page.locator('#recovery-err')).toContainText('not accepted here');
  expect(await bufferText(page)).not.toContain('this must not reach the terminal');
  expect(await page.evaluate(() => window.__xzvac!.tabs())).toEqual(['cmd']);

  // `launch help` runs the independent self-check and shows the steps.
  await page.locator('#recovery-input').fill('launch help');
  await page.keyboard.press('Enter');
  await expect(page.locator('#recovery-out')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('#recovery-out')).toContainText('XZvac recovery help', { timeout: 30_000 });
  await expect(page.locator('#recovery-out')).toContainText('Self-check (independent worker');
  await expect(page.locator('#recovery-out')).toContainText('No hard failures were found');
  await expect(page.locator('#recovery-actions')).toBeVisible();
  await expect(page.locator('#recovery-reload')).toBeVisible();
  await expect(page.locator('#recovery-close')).toBeVisible();

  // Running it again re-runs the self-check instead of duplicating anything.
  await page.locator('#recovery-input').fill('LAUNCH   HELP');
  await page.keyboard.press('Enter');
  await expect(page.locator('#recovery-out')).toContainText('No hard failures were found', { timeout: 30_000 });

  // Non-fatal: Esc closes the box and the prompt works normally again.
  await page.keyboard.press('Escape');
  await expect(page.locator('#recovery')).toBeHidden();
  expect(await runOut(page, 'echo back to normal')).toContain('back to normal');
});

test('a fatal start error shows the recovery box; Esc cannot dismiss it but launch help works', async ({ page }) => {
  test.setTimeout(150_000);
  await page.addInitScript(() => {
    try {
      Object.defineProperty(window, 'OffscreenCanvas', { value: undefined, configurable: true });
    } catch {
      /* ignore */
    }
  });
  await page.goto('/');
  await expect(page.locator('#splash-msg')).toContainText('Missing: OffscreenCanvas');
  await expect(page.locator('#recovery')).toBeVisible();
  await expect(page.locator('#recovery-msg')).toContainText('Missing: OffscreenCanvas');

  await page.locator('#recovery-input').fill('launch help');
  await page.keyboard.press('Enter');
  await expect(page.locator('#recovery-out')).toContainText('XZvac recovery help', { timeout: 30_000 });
  await expect(page.locator('#recovery-out')).toContainText('Self-check (independent worker');
  await expect(page.locator('#recovery-reload')).toBeVisible();
  await expect(page.locator('#recovery-close')).toBeHidden();

  // Fatal errors stay on screen.
  await page.keyboard.press('Escape');
  await expect(page.locator('#recovery')).toBeVisible();
  expect(await page.evaluate(() => typeof window.__xzvac)).toBe('undefined');
});
