import { expect, test } from '@playwright/test';
import { boot, bufferText, runOut, startCommand, waitForText } from './helpers';

test('BIOS POST and setup run in the independent verify worker and save a setting', async ({ page }) => {
  test.setTimeout(180_000);
  await boot(page);
  await startCommand(page, 'bios');

  // POST paints its real check lines on the alternate screen and waits for a key.
  await waitForText(page, 'Press DEL or F2 to enter SETUP', 30_000);
  await page.waitForFunction(() => window.__xzvac?.alt?.() === true);
  const post = await page.evaluate(() => window.__xzvac!.screen());
  expect(post).toContain('XZvac BIOS v1.0.0');
  expect(post).toContain('(simulated firmware for your browser)');

  await page.keyboard.press('F2');
  await page.waitForFunction(() => window.__xzvac!.screen().includes('XZvac BIOS SETUP UTILITY'), undefined, { timeout: 10_000 });
  const setup = await page.evaluate(() => window.__xzvac!.screen());
  expect(setup).toContain('System Overview');
  expect(setup).toContain('BIOS Version');

  // Main -> Advanced -> Storage -> Boot.
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => window.__xzvac!.screen().includes('Boot Settings'), undefined, { timeout: 10_000 });

  // Row 1 is Splash Screen, row 2 is Prompt Style: move down once and cycle cmd -> unix.
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(150);
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.__xzvac!.screen().includes('Unix (~ $)'), undefined, { timeout: 10_000 });

  // F10 saves through the core's VFS and leaves the setup screen.
  await page.keyboard.press('F10');
  await page.waitForFunction(() => window.__xzvac?.alt?.() === false && window.__xzvac?.busy?.() === false, undefined, { timeout: 20_000 });
  await expect.poll(async () => bufferText(page), { timeout: 10_000 }).toContain('~ $');

  // The core wrote the BIOS log from the results the worker returned.
  const log = await runOut(page, 'type C:\\system\\logs\\bios.log');
  expect(log).toContain('XZvac BIOS v1.0.0');
  expect(log).toContain('OPFS');
  expect(log).toMatch(/\d+ passed, \d+ warnings?, \d+ failed/);

  // The setting was persisted in the VFS settings store and is what the command line sees now.
  const settings = await runOut(page, 'settings');
  expect(settings).toMatch(/prompt\s+unix/);

  // Settings survive a reload (the core still owns the database).
  await page.reload();
  await page.waitForFunction(() => window.__xzvac?.ready?.() === true, undefined, { timeout: 45_000 });
  await expect.poll(async () => bufferText(page), { timeout: 10_000 }).toContain('~ $');
});

test('bios --quick prints the POST checks from the verify worker', async ({ page }) => {
  test.setTimeout(120_000);
  await boot(page);
  const out = await runOut(page, 'bios --quick', 60_000);
  expect(out).toContain('XZvac BIOS v1.0.0');
  expect(out).toContain('(simulated firmware for your browser)');
  expect(out).toContain('OPFS');
  expect(out).toContain('Journal');
  expect(out).toMatch(/\d+ passed, \d+ warnings?, \d+ failed/);
  // `bios --quick` still records the log.
  const log = await runOut(page, 'type C:\\system\\logs\\bios.log');
  expect(log).toContain('XZvac BIOS v1.0.0');
});

test('bios leaves the alternate screen when quit at the POST prompt', async ({ page }) => {
  test.setTimeout(120_000);
  await boot(page);
  await startCommand(page, 'bios');
  await waitForText(page, 'Press DEL or F2 to enter SETUP', 30_000);
  await page.keyboard.press('q');
  await page.waitForFunction(() => window.__xzvac?.alt?.() === false && window.__xzvac?.busy?.() === false, undefined, { timeout: 15_000 });
  expect(await runOut(page, 'echo normal screen again')).toContain('normal screen again');
});

test('bios --setup opens the setup screen directly and Esc leaves when nothing changed', async ({ page }) => {
  test.setTimeout(150_000);
  await boot(page);
  await startCommand(page, 'bios --setup');
  await page.waitForFunction(
    () => window.__xzvac?.alt?.() === true && window.__xzvac!.screen().includes('XZvac BIOS SETUP UTILITY'),
    undefined,
    { timeout: 20_000 },
  );
  // Left from Main wraps to Exit and on to Diag, where the background checks appear.
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await page.waitForFunction(() => window.__xzvac!.screen().includes('Power-On Self Test results'), undefined, { timeout: 10_000 });
  await page.waitForFunction(() => window.__xzvac!.screen().includes('passed'), undefined, { timeout: 20_000 });
  const diag = await page.evaluate(() => window.__xzvac!.screen());
  expect(diag).toContain('OPFS');
  expect(diag).toContain('passed');

  // Nothing was changed, so Esc leaves without asking.
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => window.__xzvac?.alt?.() === false && window.__xzvac?.busy?.() === false, undefined, { timeout: 15_000 });
  const after = await runOut(page, 'echo back to a usable prompt');
  expect(after).toContain('back to a usable prompt');
});
