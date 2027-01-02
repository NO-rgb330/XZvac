import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { boot, importFiles, run, runOut, startCommand, textFile, waitIdle } from './helpers';

async function editOverlay(page: Page, name: string, text: string): Promise<void> {
  await startCommand(page, `notepad ${name}`);
  await expect(page.locator('#notepad')).toBeVisible();
  await page.locator('#np-text').click();
  await page.keyboard.press('Control+a');
  await page.keyboard.type(text, { delay: 1 });
  await page.keyboard.press('Control+s');
  await expect(page.locator('#notepad')).toBeHidden();
  await page.waitForFunction(() => window.__xzvac?.busy?.() === false);
}

test('settings export/import, command palette and keyboard tab/toolkit shortcuts', async ({ page }) => {
  test.setTimeout(180_000);
  await boot(page);
  await importFiles(page, [textFile('alpha.txt', 'alpha\n')]);
  await runOut(page, 'settings font.size 20');
  const exp = await runOut(page, 'settings export my-settings.json');
  expect(exp).toContain('Exported');
  expect(exp).toContain('my-settings.json');
  await runOut(page, 'settings font.size 16');
  expect(await runOut(page, 'settings font.size')).toContain('font.size is 16');
  const imp = await runOut(page, 'settings import my-settings.json');
  expect(imp).toContain('Imported');
  expect(await runOut(page, 'settings font.size')).toContain('font.size is 20');

  // Command palette: tabs, toolkit pages, commands and files.
  await page.keyboard.press('Control+Shift+P');
  await expect(page.locator('#xz-palette')).toBeVisible();
  await expect(page.locator('.xz-pal-input')).toBeFocused();
  await expect(page.locator('.xz-pal-item', { hasText: 'Toolkit' }).first()).toBeVisible();
  await page.locator('.xz-pal-input').fill('alpha.txt');
  const fileItem = page.locator('.xz-pal-item', { hasText: 'alpha.txt' }).first();
  await expect(fileItem).toBeVisible();
  await fileItem.click();
  await expect(page.locator('#xz-palette')).toBeHidden();
  await expect(page.locator('#tab-toolkit')).toBeVisible();
  await expect(page.locator('#tk-file')).toHaveText('alpha.txt');

  // Keyboard shortcuts: Alt+1 returns to the command line, Alt+6 opens Toolkit, Alt+Shift+1 opens Info.
  await page.keyboard.press('Alt+1');
  await expect(page.locator('#tab-cmd')).toBeVisible();
  await page.keyboard.press('Alt+6');
  await expect(page.locator('#tab-toolkit')).toBeVisible();
  await page.keyboard.press('Alt+Shift+2');
  await expect(page.locator('.tk-tabs [data-ktab="containers"]')).toHaveClass(/active/);
});

test('Prompt drawer side-by-side, word diff, .patch and HTML review report; summary JSON/Markdown', async ({ page }) => {
  test.setTimeout(240_000);
  await boot(page);
  await importFiles(page, [textFile('note.txt', 'one\ntwo\nthree\n')]);
  await runOut(page, 'commit -m base', 60_000);
  await editOverlay(page, 'note.txt', 'one\nTWO\nthree\nfour\n');
  await runOut(page, 'summary --json --out sum.json');
  await startCommand(page, 'notepad sum.json');
  await expect(page.locator('#notepad')).toBeVisible();
  const jsonText = await page.locator('#np-text').inputValue();
  await page.click('#np-close');
  await expect(page.locator('#notepad')).toBeHidden();
  const parsed = JSON.parse(jsonText);
  expect(parsed.format).toBe('xzvac-summary');
  expect(parsed.version).toBe(1);
  expect(parsed.files.some((f: { path: string }) => f.path.endsWith('note.txt'))).toBe(true);
  expect(Array.isArray(parsed.issues)).toBe(true);
  const md = await runOut(page, 'summary --markdown');
  expect(md).toContain('# Summary: workspace');
  expect(md).toContain('note.txt');
  expect(md).toContain('| File |');

  await runOut(page, 'prompt note.txt', 60_000);
  await page.waitForSelector('#xz-drawer', { state: 'visible', timeout: 20_000 });
  await page.click('.xz-diffmode-btn[data-diffmode="side"]');
  await expect(page.locator('#xz-diff-scroll .xz-sbs-table')).toBeVisible();
  await expect(page.locator('#xz-diff-scroll .xz-sbs-table')).toContainText('TWO');
  await page.click('.xz-diffmode-btn[data-diffmode="word"]');
  await expect(page.locator('#xz-diff-scroll .xz-wd-row').first()).toBeVisible();
  await expect(page.locator('#xz-diff-scroll')).toContainText('TWO');

  const patchWait = page.waitForEvent('download');
  await page.click('#xz-export-patch');
  const patchDl = await patchWait;
  expect(patchDl.suggestedFilename()).toMatch(/\.patch$/);
  const patchText = readFileSync((await patchDl.path())!, 'utf8');
  expect(patchText).toContain('@@');
  expect(patchText).toContain('+TWO');

  const htmlWait = page.waitForEvent('download');
  await page.click('#xz-export-html');
  const htmlDl = await htmlWait;
  expect(htmlDl.suggestedFilename()).toMatch(/\.review\.html$/);
  const html = readFileSync((await htmlDl.path())!, 'utf8');
  expect(html).toContain('XZvac review report');
  expect(html).toContain('note.txt');
  expect(html).not.toContain('<script');
  await page.keyboard.press('Escape');
});

test('Case encryption, saved recipe library, batch recipe run and report exports', async ({ page }) => {
  test.setTimeout(240_000);
  await boot(page);
  await importFiles(page, [
    textFile('a.txt', 'first https://secret.example/x\n'),
    textFile('b.txt', 'second line\n'),
  ]);
  await run(page, 'launch newtab toolkit');
  await expect(page.locator('#tab-toolkit')).toBeVisible();
  await page.click('#tk-open');
  await page.locator('#tk-picker-list .hx-pick-item', { hasText: 'a.txt' }).click();
  await expect(page.locator('#tk-file')).toHaveText('a.txt');
  await page.click('.tk-tabs [data-ktab="case"]');
  await expect(page.locator('#tk-case-root .hx-case')).toBeVisible({ timeout: 20_000 });
  await page.fill('#tk-case-root #hx-case-name', 'Vault Case');
  await page.click('#tk-case-root #hx-case-add');
  await expect(page.locator('#tk-case-root #hx-case-status')).toContainText('Added a.txt to case');

  // Add b.txt as a second case file.
  await page.click('#tk-open');
  await page.locator('#tk-picker-list .hx-pick-item', { hasText: 'b.txt' }).click();
  await expect(page.locator('#tk-file')).toHaveText('b.txt');
  await page.click('.tk-tabs [data-ktab="case"]');
  await page.click('#tk-case-root #hx-case-add');
  await expect(page.locator('#tk-case-root #hx-case-status')).toContainText('Added b.txt to case');

  await page.fill('#tk-case-root #hx-case-password', 'pass12345');
  await page.check('#tk-case-root #hx-case-encrypt');
  await page.click('#tk-case-root #hx-case-save');
  await expect(page.locator('#tk-case-root #hx-case-status')).toContainText('Saved encrypted case Vault Case.hexcase.json');
  await page.click('#tk-case-root #hx-case-new');
  await expect(page.locator('#tk-case-root #hx-case-status')).toContainText('Started a new case');
  const opt = page.locator('#tk-case-root #hx-case-load option', { hasText: 'Vault Case.hexcase.json' });
  await expect(opt).not.toHaveCount(0);
  const path = await opt.getAttribute('value');
  await page.selectOption('#tk-case-root #hx-case-load', path!);
  await page.fill('#tk-case-root #hx-case-password', 'wrong');
  await page.click('#tk-case-root #hx-case-load-btn');
  await expect(page.locator('#tk-case-root #hx-case-status')).toContainText('Case file error');
  await page.fill('#tk-case-root #hx-case-password', 'pass12345');
  await page.click('#tk-case-root #hx-case-load-btn');
  await expect(page.locator('#tk-case-root #hx-case-status')).toContainText("Loaded case 'Vault Case' (2 files)");

  // Save a named recipe, then run it across all case files with report export.
  await page.fill('#tk-case-root #hx-case-recipe-name', 'Triage');
  await page.click('#tk-case-root #hx-case-recipe-save');
  await expect(page.locator('#tk-case-root #hx-case-recipe-status')).toContainText("Saved recipe 'Triage'");
  await expect(page.locator('#tk-case-root #hx-case-recipe-lib option', { hasText: 'Triage' })).not.toHaveCount(0);
  await page.selectOption('#tk-case-root #hx-case-recipe-target', 'case');
  await page.click('#tk-case-root #hx-case-recipe-run');
  await expect(page.locator('#tk-case-root #hx-case-recipe-status')).toContainText('Recipe finished on 2 files', { timeout: 30_000 });
  await expect(page.locator('#tk-case-root #hx-case-recipe-out')).toContainText('== a.txt ==');
  await expect(page.locator('#tk-case-root #hx-case-iocs')).toContainText('https://secret.example/x');
  await expect(page.locator('#tk-case-root #hx-case-recipe-export-json')).toBeEnabled();
  const repWait = page.waitForEvent('download');
  await page.click('#tk-case-root #hx-case-recipe-export-json');
  const repDl = await repWait;
  expect(repDl.suggestedFilename()).toBe('Triage.recipe-report.json');
  const report = JSON.parse(readFileSync((await repDl.path())!, 'utf8'));
  expect(report.format).toBe('xzvac-hex-recipe-report');
  expect(report.files).toHaveLength(2);
  const htmlWait = page.waitForEvent('download');
  await page.click('#tk-case-root #hx-case-recipe-export-html');
  const htmlDl = await htmlWait;
  expect(htmlDl.suggestedFilename()).toBe('Triage.recipe-report.html');
  const html = readFileSync((await htmlDl.path())!, 'utf8');
  expect(html).toContain('XZvac recipe report');
  expect(html).toContain('a.txt');
  expect(html).not.toContain('<script');
  // Library persisted to VFS.
  await page.click('#tab-btn-cmd');
  expect(await runOut(page, 'type hex-recipes.json')).toContain('Triage');
});
