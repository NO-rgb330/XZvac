import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { boot, importFiles, run, runOut } from './helpers';

test('Hex Analyze tab: histogram, checksum, split view, SquashFS listing and custom signatures', async ({ page }) => {
  test.setTimeout(180_000);
  await boot(page);
  const sq = readFileSync(resolve('tests/fixtures/hex/squashfs.sqfs'));
  const magic = Buffer.from([0xde, 0xad, 0xbe, 0xef, 0x01, 0x02, 0x03, 0x04, 0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77]);
  await importFiles(page, [
    { name: 'sq.sqfs', mimeType: 'application/octet-stream', buffer: sq },
    { name: 'magic.bin', mimeType: 'application/octet-stream', buffer: magic },
  ]);
  await run(page, 'hex sq.sqfs');
  await expect(page.locator('#tab-hex')).toBeVisible();
  await page.click('#hx-tools-btn');
  await page.click('.hx-tools-tab[data-ttab="analyze"]');
  await expect(page.locator('#hx-analyze-root .hx-an')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('#hx-an-hist-info')).toContainText('bytes');
  await expect(page.locator('#hx-an-digraph-info')).toContainText('Top pairs');

  await page.fill('#hx-an-chk-start', '0');
  await page.fill('#hx-an-chk-len', '16');
  await page.click('#hx-an-chk-run');
  await expect(page.locator('#hx-an-chk-list')).toContainText('CRC-32 (IEEE)');
  await expect(page.locator('#hx-an-chk-status')).toContainText('Computed 9 checksums');

  await page.fill('#hx-an-split-a', '0');
  await page.fill('#hx-an-split-b', '32');
  await page.fill('#hx-an-split-len', '16');
  await page.click('#hx-an-split-run');
  await expect(page.locator('#hx-an-split-a-out')).toContainText('68 73 71 73');
  await expect(page.locator('#hx-an-split-b-out')).toContainText('B @ 0x00000020');

  await page.click('#hx-an-sq-run');
  await expect(page.locator('#hx-an-sq-list')).toContainText('/hello.txt');
  await expect(page.locator('#hx-an-sq-list')).toContainText('/sub/nested.txt');
  await expect(page.locator('#hx-an-sq-status')).toContainText('SquashFS 4.0');

  // Save a custom signature file, then the scan command uses it on magic.bin.
  const sigText = JSON.stringify({
    format: 'xzvac-hex-signatures',
    version: 1,
    signatures: [{ name: 'Test magic', magic: 'DE AD BE EF', confidence: 'high' }],
  });
  await page.locator('#hx-an-sig-json').fill(sigText);
  await page.click('#hx-an-sig-save');
  await expect(page.locator('#hx-an-sig-status')).toContainText('Saved 1 custom signature');

  await page.click('#tab-btn-cmd');
  const scan = await runOut(page, 'scan magic.bin');
  expect(scan).toContain('Test magic');
  const json = await runOut(page, 'scan --json --all magic.bin');
  const start = json.indexOf('{');
  const end = json.lastIndexOf('}');
  const parsed = JSON.parse(json.slice(start, end + 1));
  expect(parsed.findings.some((f: { type: string }) => f.type === 'Test magic')).toBe(true);
});
