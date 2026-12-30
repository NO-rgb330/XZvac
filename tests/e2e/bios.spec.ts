import { expect, test } from '@playwright/test';
import { boot, bufferText, importFiles, runOut, textFile } from './helpers';

const biosText = (page: import('@playwright/test').Page): Promise<string> => page.locator('#bios-full').innerText();

async function openBios(page: import('@playwright/test').Page, typed = 'bios'): Promise<void> {
  await page.waitForFunction(() => window.__xzvac?.busy?.() === false);
  await page.keyboard.type(typed, { delay: 1 });
  await page.keyboard.press('Enter');
  await page.waitForSelector('#bios-full', { state: 'visible', timeout: 15_000 });
  await page.waitForFunction(() => document.getElementById('bios-full')?.innerText.includes('XZvac BIOS SETUP UTILITY') === true);
}

async function closeBiosEsc(page: import('@playwright/test').Page): Promise<void> {
  await page.keyboard.press('Escape');
  await page.waitForSelector('#bios-full', { state: 'hidden', timeout: 10_000 });
  await page.waitForFunction(() => window.__xzvac?.busy?.() === false);
}

test('typing bios goes straight to a full-screen BIOS; Boot settings save with F10 and persist', async ({ page }) => {
  test.setTimeout(180_000);
  await boot(page);
  await openBios(page);

  // The overlay covers the whole viewport, including the tab strip.
  const box = await page.locator('#bios-full').boundingBox();
  const vp = page.viewportSize()!;
  expect(box!.x).toBe(0);
  expect(box!.y).toBe(0);
  expect(box!.width).toBeGreaterThanOrEqual(vp.width - 1);
  expect(box!.height).toBeGreaterThanOrEqual(vp.height - 1);
  const coversTabbar = await page.evaluate(() => document.elementFromPoint(80, 12)?.closest('#bios-full') !== null);
  expect(coversTabbar).toBe(true);

  const main = await biosText(page);
  for (const tab of ['Main', 'Adv', 'Boot', 'Alias', 'Cmds', 'Data', 'Diag', 'Exit']) expect(main).toContain(tab);
  expect(main).toContain('XZvac BIOS SETUP UTILITY');
  expect(main).toContain('System Overview');
  expect(main).toContain('BIOS Version');
  // No POST gate: the setup screen is there at once.
  expect(main).not.toContain('Press DEL or F2');

  // Main -> Adv -> Boot; move from Splash Screen to Prompt Style and cycle it.
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => document.getElementById('bios-full')?.innerText.includes('Boot Settings') === true);
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(100);
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.getElementById('bios-full')?.innerText.includes('Unix (~ $)') === true);
  expect(await biosText(page)).toContain('*unsaved');

  // Boot -> Diag: the checks run in the background and appear there.
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => document.getElementById('bios-full')?.innerText.includes('Power-On Self Test results') === true);
  await page.waitForFunction(() => document.getElementById('bios-full')?.innerText.includes('passed') === true, undefined, { timeout: 30_000 });
  expect(await biosText(page)).toContain('OPFS');

  // Back to Boot; F10 saves Boot settings through the core and closes the overlay.
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowLeft');
  await page.waitForFunction(() => document.getElementById('bios-full')?.innerText.includes('Boot Settings') === true);
  await page.keyboard.press('F10');
  await page.waitForSelector('#bios-full', { state: 'hidden', timeout: 10_000 });
  await page.waitForFunction(() => window.__xzvac?.busy?.() === false);
  await expect.poll(async () => bufferText(page), { timeout: 10_000 }).toContain('~ $');

  const settings = await runOut(page, 'settings');
  expect(settings).toMatch(/prompt\s+unix/);

  // The setting survives a reload (the core still owns the database).
  await page.reload();
  await page.waitForFunction(() => window.__xzvac?.ready?.() === true, undefined, { timeout: 45_000 });
  await expect.poll(async () => bufferText(page), { timeout: 10_000 }).toContain('~ $');
});

test('BIOS aliases: create one, it runs in the prompt, and it survives a reload', async ({ page }) => {
  test.setTimeout(180_000);
  await boot(page);
  await importFiles(page, [textFile('notes.txt', 'alpha\nbeta\n')]);
  await openBios(page);

  // Main -> Adv -> Boot -> Alias.
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => document.getElementById('bios-full')?.innerText.includes('User aliases') === true);
  await page.keyboard.press('n');
  await page.waitForFunction(() => document.getElementById('bios-full')?.innerText.includes('New alias: name') === true);
  // An existing command name is refused with an explanation.
  await page.keyboard.type('dir');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.getElementById('bios-full')?.innerText.includes('already a command') === true);
  for (let i = 0; i < 4; i++) await page.keyboard.press('Backspace');
  await page.keyboard.type('mylist');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.getElementById('bios-full')?.innerText.includes("Command for alias 'mylist'") === true);
  await page.keyboard.type('dir');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => /mylist\s*=\s*dir/.test(document.getElementById('bios-full')?.innerText ?? '') === true);
  expect(await biosText(page)).toContain("Alias 'mylist' saved");

  await closeBiosEsc(page);
  const listing = await runOut(page, 'mylist');
  expect(listing).toContain('notes.txt');
  expect(listing).toContain('Directory of C:\\home\\user');

  // Aliases live in the VFS settings, so they survive a reload.
  await page.reload();
  await page.waitForFunction(() => window.__xzvac?.ready?.() === true, undefined, { timeout: 45_000 });
  expect(await runOut(page, 'mylist')).toContain('notes.txt');
});

test('BIOS Commands tab disables a command and enables it again', async ({ page }) => {
  test.setTimeout(150_000);
  await boot(page);
  await openBios(page);
  // Main -> Adv -> Boot -> Alias -> Cmds.
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => /Commands: \d+ on, 0 off/.test(document.getElementById('bios-full')?.innerText ?? '') === true);
  expect(await biosText(page)).toContain('[ON ] apply');
  // The first row is 'apply' (alphabetical); Enter toggles it off.
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.getElementById('bios-full')?.innerText.includes('[OFF] apply') === true);
  expect(await biosText(page)).toContain("'apply' is now disabled");

  await closeBiosEsc(page);
  const refused = await runOut(page, 'apply');
  expect(refused).toContain("'apply' is disabled in BIOS");
  expect(refused).toContain('Commands tab');

  // Reopen the BIOS, toggle it back on, and run it again.
  await openBios(page);
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => document.getElementById('bios-full')?.innerText.includes('[OFF] apply') === true);
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => /Commands: \d+ on, 0 off/.test(document.getElementById('bios-full')?.innerText ?? '') === true);
  await closeBiosEsc(page);
  const back = await runOut(page, 'apply');
  expect(back).toContain('Use: apply <reply.txt>');
  expect(back).not.toContain('disabled in BIOS');
});

test('BIOS Data tab: wipe all filesystem data and start a new slate', async ({ page }) => {
  test.setTimeout(220_000);
  await boot(page);
  await importFiles(page, [textFile('notes.txt', 'before wipe\n')]);
  await runOut(page, 'commit -m "before wipe"');
  await runOut(page, 'settings prompt unix');
  await openBios(page);

  // Create an alias first so the wipe has something from every category to remove.
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => document.getElementById('bios-full')?.innerText.includes('User aliases') === true);
  await page.keyboard.press('n');
  await page.keyboard.type('mylist');
  await page.keyboard.press('Enter');
  await page.keyboard.type('dir');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => /mylist\s*=\s*dir/.test(document.getElementById('bios-full')?.innerText ?? '') === true);

  // Alias -> Cmds -> Data.
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => document.getElementById('bios-full')?.innerText.includes('Storage and security') === true);
  expect(await biosText(page)).toContain('Wipe ALL filesystem data');
  // Persist -> Backup -> FSCK -> Wipe.
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  // The prompt dialog opens over the screen (its footer says Enter accepts).
  await page.waitForFunction(() => document.getElementById('bios-full')?.innerText.includes('Enter accepts') === true);
  await page.keyboard.type('nope');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.getElementById('bios-full')?.innerText.includes('Type WIPE exactly') === true);
  for (let i = 0; i < 4; i++) await page.keyboard.press('Backspace');
  await page.keyboard.type('WIPE');
  await page.keyboard.press('Enter');

  // The page reloads into a fresh vault.
  await page.waitForTimeout(1500);
  await page.waitForFunction(() => window.__xzvac?.ready?.() === true, undefined, { timeout: 60_000 });
  await page.waitForFunction(() => window.__xzvac?.busy?.() === false);

  const text = await bufferText(page);
  expect(text).toMatch(/C:\\home\\user>$/);
  expect(await runOut(page, 'dir')).not.toContain('notes.txt');
  expect(await runOut(page, 'type notes.txt')).toContain("No file or folder called 'notes.txt'");
  expect(await runOut(page, 'settings')).toMatch(/prompt\s+cmd/);
  const commits = await runOut(page, 'log --commits');
  expect(commits).not.toContain('before wipe');
  // The alias and the disabled-command state were wiped too.
  expect(await runOut(page, 'mylist')).toContain("I don't know 'mylist'");
});

test('bios --quick prints the POST checks from the verify worker and writes the log', async ({ page }) => {
  test.setTimeout(120_000);
  await boot(page);
  const out = await runOut(page, 'bios --quick', 60_000);
  expect(out).toContain('XZvac BIOS v1.0.15');
  expect(out).toContain('(simulated firmware for your browser)');
  expect(out).toContain('OPFS');
  expect(out).toContain('Journal');
  expect(out).toMatch(/\d+ passed, \d+ warnings?, \d+ failed/);
  const log = await runOut(page, 'type C:\\system\\logs\\bios.log');
  expect(log).toContain('XZvac BIOS v1.0.15');
});
