import { expect, test } from '@playwright/test';
import {
  altScreen,
  boot,
  importFiles,
  run,
  runOut,
  screenText,
  startCommand,
  startScreen,
  textFile,
  waitForText,
} from './helpers';

test('nano shows its layout, edits, saves with Ctrl+O and exits with Ctrl+X', async ({ page }) => {
  await boot(page);
  await importFiles(page, [textFile('notes.txt', 'alpha\nbeta\n')]);

  await startScreen(page, 'nano notes.txt');
  expect(await altScreen(page)).toBe(true);
  const screen = await screenText(page);
  expect(screen).toContain('XZvac nano 1.0');
  expect(screen).toContain('notes.txt');
  expect(screen).toContain('^G Help');
  expect(screen).toContain('^O Save');
  expect(screen).toContain('^F Find');
  expect(screen).toContain('^K Cut line');
  expect(screen).toContain('^C Position');
  expect(screen).toContain('^X Exit');
  expect(screen).toContain('^U Paste');
  expect(screen).toContain('^_ Go to');
  expect(screen).toContain('Alt+U Undo');
  expect(screen).toContain('Alt+E Redo');

  await page.keyboard.type('XZ ', { delay: 10 });
  await page.keyboard.press('Enter');
  await page.keyboard.type('new line', { delay: 10 });
  await page.waitForTimeout(120);
  expect(await screenText(page)).toContain('Modified');

  await page.keyboard.press('Control+o');
  await waitForText(page, 'Saved notes.txt');
  await page.waitForTimeout(100);
  await page.keyboard.press('Control+x');
  await page.waitForFunction(() => window.__xzvac?.alt?.() === false && window.__xzvac?.busy?.() === false);

  const out = await runOut(page, 'type notes.txt');
  expect(out).toContain('XZ ');
  expect(out).toContain('new linealpha');
  expect(out).toContain('beta');
});

test('nano asks before leaving unsaved changes; N discards them', async ({ page }) => {
  await boot(page);
  await importFiles(page, [textFile('notes.txt', 'alpha\nbeta\n')]);

  await startScreen(page, 'nano notes.txt');
  await page.keyboard.type('zz', { delay: 10 });
  await page.waitForTimeout(100);
  await page.keyboard.press('Control+x');
  await waitForText(page, "Save changes to 'notes.txt' before closing?");
  await page.keyboard.press('n');
  await page.waitForFunction(() => window.__xzvac?.alt?.() === false && window.__xzvac?.busy?.() === false);
  const out = await runOut(page, 'type notes.txt');
  expect(out).toContain('alpha');
  expect(out).not.toContain('zzalpha');
});

test('nano search (Ctrl+F) and undo (Alt+U)', async ({ page }) => {
  await boot(page);
  await importFiles(page, [textFile('notes.txt', 'alpha\nbeta target\ngamma\n')]);
  await startScreen(page, 'nano notes.txt');
  await page.keyboard.press('Control+f');
  await waitForText(page, 'Search:');
  await page.keyboard.type('target', { delay: 10 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(120);
  // The cursor is on "target": typing inserts there.
  await page.keyboard.type('!', { delay: 10 });
  await page.waitForTimeout(80);
  expect(await screenText(page)).toContain('beta !target');
  await page.keyboard.press('Alt+u');
  await page.waitForTimeout(120);
  expect(await screenText(page)).not.toContain('beta !target');
  await page.keyboard.press('Control+x');
  await waitForText(page, "Save changes to 'notes.txt' before closing?");
  await page.keyboard.press('n');
  await page.waitForFunction(() => window.__xzvac?.alt?.() === false && window.__xzvac?.busy?.() === false);
});

test('notepad overlay saves with Ctrl+S and asks before closing unsaved changes', async ({ page }) => {
  await boot(page);
  await importFiles(page, [textFile('notes.txt', 'alpha\nbeta\n')]);

  await startCommand(page, 'notepad notes.txt');
  await expect(page.locator('#notepad')).toBeVisible();
  await page.locator('#np-text').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('edited ', { delay: 5 });
  await page.keyboard.press('Escape');
  await expect(page.locator('#np-ask')).toBeVisible();
  await expect(page.locator('#np-ask-text')).toHaveText('Save changes?');
  await page.locator('#np-ask-b').click(); // No
  await expect(page.locator('#notepad')).toBeHidden();
  await page.waitForFunction(() => window.__xzvac?.busy?.() === false);
  let out = await runOut(page, 'type notes.txt');
  expect(out).toContain('alpha');
  expect(out).not.toContain('edited');

  // Saving writes the file and closes the overlay.
  await startCommand(page, 'notepad notes.txt');
  await expect(page.locator('#notepad')).toBeVisible();
  await page.locator('#np-text').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('saved ', { delay: 5 });
  await page.keyboard.press('Control+s');
  await expect(page.locator('#notepad')).toBeHidden();
  await page.waitForFunction(() => window.__xzvac?.busy?.() === false);
  out = await runOut(page, 'type notes.txt');
  expect(out).toContain('saved');
});

test('start opens a preview dialog for a text file and Escape closes it', async ({ page }) => {
  await boot(page);
  await importFiles(page, [textFile('notes.txt', 'preview me\n')]);
  await startCommand(page, 'start notes.txt');
  await expect(page.locator('#preview')).toHaveAttribute('open', '');
  await page.keyboard.press('Escape');
  await expect(page.locator('#preview')).not.toHaveAttribute('open', '');
  await page.waitForTimeout(200);
});
