import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { boot, importFiles, runOut } from './helpers';

test('Toolkit tab opens from launch, inspects a file, uses every toolkit page and opens offsets in Hex', async ({ page }) => {
  test.setTimeout(240_000);
  await boot(page);
  const wasm = Buffer.from([0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 1, 4, 1, 0x60, 0, 0]);
  const tar = readFileSync(resolve('tests/fixtures/hex/tar.bin'));
  await importFiles(page, [
    { name: 'wasm.bin', mimeType: 'application/octet-stream', buffer: wasm },
    { name: 'archive.tar', mimeType: 'application/x-tar', buffer: tar },
  ]);

  const launched = await runOut(page, 'launch newtab toolkit');
  expect(launched).toContain('Opened Toolkit in a new tab.');
  await expect(page.locator('#tab-toolkit')).toBeVisible();
  await expect(page.locator('.tk-tabs [data-ktab]')).toHaveCount(8);
  await expect(page.locator('#tk-file')).toHaveText('No file open');
  await expect(page.locator('#tk-info-root')).toContainText('Open a file first');

  // Open a ZXvac file through the Toolkit picker and let Info inspect it.
  await page.click('#tk-open');
  await expect(page.locator('#tk-picker')).toBeVisible();
  await page.locator('#tk-picker-list .hx-pick-item', { hasText: 'wasm.bin' }).click();
  await expect(page.locator('#tk-picker')).toBeHidden();
  await expect(page.locator('#tk-file')).toHaveText('wasm.bin');
  await expect(page.locator('#tk-info-root')).toContainText('WebAssembly module', { timeout: 20_000 });
  await expect(page.locator('#tk-info-root')).toContainText('Sections (1)');
  await expect(page.locator('#tk-cursor')).toContainText('Offset 0x00000000 (0)');

  // Templates page parses and applies a strict template.
  await page.click('.tk-tabs [data-ktab="templates"]');
  await page.fill('#tk-tpl-json', JSON.stringify({ name: 'First byte', endian: 'little', fields: [{ name: 'first', type: 'u8' }] }));
  await page.click('#tk-tpl-import');
  await expect(page.locator('#tk-tpl-status')).toContainText('Added template "First byte"');
  await page.fill('#tk-tpl-offset', '0');
  await page.locator('#tk-tpl-list .hx-tpl-row', { hasText: 'First byte' }).locator('button[data-act="apply"]').click();
  await expect(page.locator('#tk-tpl-status')).toContainText('Applied "First byte"');
  await expect(page.locator('#tk-tpl-out tr', { hasText: 'first' })).toContainText('0x00 (0)');

  // Firmware map view shows entropy and regions for the open file.
  await page.click('.tk-tabs [data-ktab="map"]');
  await expect(page.locator('#tk-map-root #tk-map-canvas')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('#tk-map-root #tk-map-status')).toContainText('Map ready', { timeout: 20_000 });
  await expect(page.locator('#tk-map-root #tk-map-summary')).toContainText('wasm.bin');

  // Command palette reaches Toolkit pages by keyboard.
  await page.keyboard.press('Control+Shift+P');
  await expect(page.locator('#xz-palette')).toBeVisible();
  await page.locator('.xz-pal-input').fill('Map firmware');
  await expect(page.locator('.xz-pal-item', { hasText: 'Map (firmware entropy' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#xz-palette')).toBeHidden();

  // Containers page lists and extracts a TAR entry after opening another file.
  await page.click('.tk-tabs [data-ktab="containers"]');
  await expect(page.locator('#tk-containers-root .hx-cont')).toBeVisible();
  await expect(page.locator('#tk-containers-root #hx-cont-status')).toContainText('No container');
  await page.click('#tk-open');
  await page.locator('#tk-picker-list .hx-pick-item', { hasText: 'archive.tar' }).click();
  await expect(page.locator('#tk-file')).toHaveText('archive.tar');
  await expect(page.locator('#tk-containers-root #hx-cont-status')).toContainText('TAR archive', { timeout: 20_000 });
  const row = page.locator('#tk-containers-root tr.hx-cont-row', { hasText: 'hello.txt' });
  await expect(row).toBeVisible();
  await row.locator('input[type="radio"]').check();
  await page.click('#tk-containers-root #hx-cont-extract');
  await expect(page.locator('#tk-containers-root #hx-cont-status')).toContainText('Extracted 3 bytes');
  await expect(page.locator('#tk-containers-root #hx-cont-status')).toContainText('/home/user/hello.txt');
  await page.click('#tk-containers-root #hx-cont-extract-all');
  await expect(page.locator('#tk-containers-root #hx-cont-status')).toContainText('Recovered 1 extractable entry', { timeout: 20_000 });
  await expect(page.locator('#tk-containers-root #hx-cont-status')).toContainText('/home/user/recovered-archive');

  // Offset bar drives Analyze/Disasm ranges and Open in Hex.
  await page.fill('#tk-offset', '0x40');
  await page.click('#tk-offset-go');
  await expect(page.locator('#tk-cursor')).toContainText('Offset 0x00000040 (64)');

  await page.click('.tk-tabs [data-ktab="analyze"]');
  await expect(page.locator('#tk-analyze-root .hx-an')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('#tk-analyze-root #hx-an-sel')).toContainText('No selection: using 4 KB from cursor');
  await expect(page.locator('#tk-analyze-root #hx-an-sel')).toContainText('0x00000040');

  await page.click('.tk-tabs [data-ktab="disasm"]');
  await expect(page.locator('#tk-disasm-root .hx-dis')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('#tk-disasm-root #hx-dis-detect')).toContainText('No ELF, PE or uImage header', { timeout: 20_000 });

  await page.click('.tk-tabs [data-ktab="diff"]');
  await expect(page.locator('#tk-diff-root .hx-diff')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('#tk-diff-root #hx-diff-a-label')).toContainText('archive.tar');
  await expect(page.locator('#tk-diff-root #hx-diff-file option', { hasText: 'wasm.bin' })).not.toHaveCount(0, { timeout: 15_000 });

  await page.click('.tk-tabs [data-ktab="case"]');
  await expect(page.locator('#tk-case-root .hx-case')).toBeVisible({ timeout: 20_000 });
  await page.fill('#tk-case-root #hx-case-name', 'Toolkit Audit');
  await page.click('#tk-case-root #hx-case-add');
  await expect(page.locator('#tk-case-root #hx-case-status')).toContainText('Added archive.tar to case', { timeout: 20_000 });
  await expect(page.locator('#tk-case-root #hx-case-files')).toContainText('archive.tar');

  // Open in Hex jumps to the current Toolkit offset.
  await page.click('#tk-open-hex');
  await expect(page.locator('#tab-hex')).toBeVisible();
  await expect(page.locator('#hx-file')).toHaveText('archive.tar', { timeout: 20_000 });
  await expect(page.locator('#hx-cursor')).toContainText('0x00000040');

  await page.click('#tab-btn-cmd');
  expect(await runOut(page, 'type hello.txt')).toContain('hi');
  expect(await runOut(page, 'type recovered-archive\\hello.txt')).toContain('hi');
});
