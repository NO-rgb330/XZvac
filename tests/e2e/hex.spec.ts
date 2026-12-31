import { createHash } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { boot, bufferText, importFiles, run, runOut } from './helpers';

function sampleBytes(): Buffer {
  const buf = Buffer.alloc(64);
  for (let i = 0; i < buf.length; i++) buf[i] = i;
  buf[0] = 0x7f;
  buf[1] = 0x45;
  buf[2] = 0x4c;
  buf[3] = 0x46;
  buf[4] = 0x00;
  buf[5] = 0xff;
  buf[6] = 0x41;
  buf[7] = 0x0a;
  return buf;
}

test('hex opens a binary read-only in the virtualised grid with go-to and navigation', async ({ page }) => {
  test.setTimeout(120_000);
  await boot(page);
  const bytes = sampleBytes();
  const sha = createHash('sha256').update(bytes).digest('hex');
  await importFiles(page, [{ name: 'sample.bin', mimeType: 'application/octet-stream', buffer: bytes }]);

  await run(page, 'hex sample.bin');
  await expect(page.locator('#tab-hex')).toBeVisible();
  expect(await page.evaluate(() => window.__xzvac!.activeTab())).toBe('hex');
  await expect(page.locator('.tab[data-tab="hex"] .tab-main')).toHaveText('Hex Analyser');
  await expect(page.locator('#hx-file')).toHaveText('sample.bin');
  await expect(page.locator('#hx-size')).toHaveText('64 B');
  await expect(page.locator('.hx-badge')).toHaveText('Read-only');
  await expect(page.locator('#hx-sha')).toHaveText(`SHA-256: ${sha}`, { timeout: 30_000 });

  const firstRow = page.locator('#hx-grid .hx-row').first();
  await expect(firstRow).toContainText('00000000');
  await expect(firstRow).toContainText('7F 45 4C 46 00 FF 41 0A');
  await expect(firstRow.locator('.hx-text')).toContainText('.ELF..A.');

  // Go to accepts hex, decimal, suffixes, relative and end forms.
  await page.fill('#hx-goto', '0x20');
  await page.press('#hx-goto', 'Enter');
  await expect(page.locator('#hx-cursor')).toHaveText('Offset 0x00000020 (32)');
  await expect(page.locator('.hx-byte.hx-cursor')).toHaveText('20 ');

  await page.fill('#hx-goto', 'end');
  await page.press('#hx-goto', 'Enter');
  await expect(page.locator('#hx-cursor')).toHaveText('Offset 0x0000003F (63)');
  await expect(page.locator('.hx-byte.hx-cursor')).toHaveText('3F ');

  await page.fill('#hx-goto', 'end-16');
  await page.press('#hx-goto', 'Enter');
  await expect(page.locator('#hx-cursor')).toHaveText('Offset 0x00000030 (48)');
  await expect(page.locator('.hx-byte.hx-cursor')).toHaveText('30 ');

  await page.fill('#hx-goto', '+1');
  await page.press('#hx-goto', 'Enter');
  await expect(page.locator('#hx-cursor')).toHaveText('Offset 0x00000031 (49)');

  await page.fill('#hx-goto', 'nope');
  await page.press('#hx-goto', 'Enter');
  await expect(page.locator('#hx-msg')).toContainText('is not an offset');

  // Keyboard navigation: Ctrl+End reaches the final byte and Ctrl+Home the first.
  await page.locator('#hx-grid').focus();
  await page.keyboard.press('Control+End');
  await expect(page.locator('#hx-cursor')).toHaveText('Offset 0x0000003F (63)');
  await page.keyboard.press('Home');
  await expect(page.locator('#hx-cursor')).toHaveText('Offset 0x00000030 (48)');
  await page.keyboard.press('End');
  await expect(page.locator('#hx-cursor')).toHaveText('Offset 0x0000003F (63)');
  await page.keyboard.press('ArrowLeft');
  await expect(page.locator('#hx-cursor')).toHaveText('Offset 0x0000003E (62)');
  await page.keyboard.press('Control+Home');
  await expect(page.locator('#hx-cursor')).toHaveText('Offset 0x00000000 (0)');

  // 8 bytes per row re-lays out the grid.
  await page.selectOption('#hx-bpr', '8');
  await expect(page.locator('#hx-grid .hx-row').first()).toContainText('00000000');
  await expect(page.locator('#hx-grid .hx-row').nth(1)).toContainText('00000008');
  await page.selectOption('#hx-bpr', '16');
  await expect(page.locator('#hx-grid .hx-row').first()).toContainText('7F 45 4C 46');

  // The in-tab file picker lists files already in XZvac and filters them.
  await page.click('#hx-open');
  await expect(page.locator('#hx-picker')).toBeVisible();
  await expect(page.locator('#hx-picker-list')).toContainText('sample.bin');
  await page.fill('#hx-picker-filter', 'missing');
  await expect(page.locator('#hx-picker-list')).toContainText('No files match');
  await page.fill('#hx-picker-filter', 'sample');
  await page.locator('.hx-pick-item', { hasText: 'sample.bin' }).click();
  await expect(page.locator('#hx-picker')).toBeHidden();
  await expect(page.locator('#hx-file')).toHaveText('sample.bin');

  // `hex <file> <offset>` opens at that offset (or switches to an existing tab).
  await page.click('#tab-btn-cmd');
  await run(page, 'hex sample.bin 0x20');
  await expect(page.locator('#tab-hex')).toBeVisible();
  await expect(page.locator('#hx-cursor')).toHaveText('Offset 0x00000020 (32)');
  await expect(page.locator('.hx-byte.hx-cursor')).toHaveText('20 ');
});

test('hex opens a PC file in place only when uploads are on and does not import it', async ({ page }) => {
  test.setTimeout(120_000);
  await boot(page);
  await run(page, 'launch newtab hex analyser');
  await expect(page.locator('#tab-hex')).toBeVisible();

  // Uploads are off by default, so From PC explains how to turn them on.
  await page.click('#hx-from-pc');
  await expect(page.locator('#hx-msg')).toContainText('fileupload true');
  await expect(page.locator('#hx-file')).toHaveText('No file open');

  await run(page, 'fileupload true');
  const local = Buffer.from([0xde, 0xad, 0xbe, 0xef, 0x00, 0x41, 0x42, 0x43]);
  await page.locator('#hx-file-input').setInputFiles({
    name: 'local.bin',
    mimeType: 'application/octet-stream',
    buffer: local,
  });
  await expect(page.locator('#hx-file')).toHaveText('local.bin');
  await expect(page.locator('#hx-grid .hx-row').first()).toContainText('DE AD BE EF 00 41 42 43');
  await expect(page.locator('#hx-sha')).toHaveText(`SHA-256: ${createHash('sha256').update(local).digest('hex')}`, {
    timeout: 30_000,
  });

  // Opening from the computer is in place only: nothing was copied into XZvac.
  await page.click('#tab-btn-cmd');
  const listing = await runOut(page, 'dir');
  expect(listing).not.toContain('local.bin');

  // Empty and one-byte files are handled without reading past the end.
  await page.click('.tab[data-tab="hex"] .tab-main');
  await page.locator('#hx-file-input').setInputFiles({ name: 'empty.bin', mimeType: 'application/octet-stream', buffer: Buffer.alloc(0) });
  await expect(page.locator('#hx-file')).toHaveText('empty.bin');
  await expect(page.locator('#hx-size')).toHaveText('0 B');
  await expect(page.locator('#hx-empty')).toBeVisible();
  await expect(page.locator('#hx-empty')).toContainText('empty (0 bytes)');
  await expect(page.locator('#hx-cursor')).toHaveText('Offset 0x00000000 (0)');

  await page.locator('#hx-file-input').setInputFiles({ name: 'one.bin', mimeType: 'application/octet-stream', buffer: Buffer.from([0x41]) });
  await expect(page.locator('#hx-file')).toHaveText('one.bin');
  await expect(page.locator('#hx-empty')).toBeHidden();
  await expect(page.locator('#hx-grid .hx-row').first()).toContainText('41 ');
  await expect(page.locator('#hx-grid .hx-row').first().locator('.hx-text')).toHaveText('A');
});

test('a 500 MB file opens quickly and its last byte is reachable', async ({ page }) => {
  test.setTimeout(180_000);
  await boot(page);
  await run(page, 'fileupload true');
  await run(page, 'launch newtab hex analyser');
  await expect(page.locator('#tab-hex')).toBeVisible();

  const timing = await page.evaluate(async () => {
    const unit = new Uint8Array(1024 * 1024);
    unit[0] = 0x7f;
    unit[1] = 0x45;
    unit[2] = 0x4c;
    unit[3] = 0x46;
    unit[unit.length - 4] = 0xde;
    unit[unit.length - 3] = 0xad;
    unit[unit.length - 2] = 0xbe;
    unit[unit.length - 1] = 0xef;
    const file = new File(new Array<BlobPart>(500).fill(unit), 'big500.bin', { type: 'application/octet-stream' });
    const dt = new DataTransfer();
    dt.items.add(file);
    const panel = document.getElementById('tab-hex')!;
    // Let the one-task blob setup finish before observing app long tasks.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    const longTasks: Array<{ at: number; ms: number }> = [];
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) longTasks.push({ at: entry.startTime, ms: entry.duration });
    });
    observer.observe({ type: 'longtask' });
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    longTasks.length = 0;
    const started = performance.now();
    panel.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
    const dropStart = performance.now();
    panel.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
    const dropMs = performance.now() - dropStart;
    await new Promise<void>((resolve, reject) => {
      const deadline = performance.now() + 15_000;
      const tick = (): void => {
        const row = document.querySelector('#hx-grid .hx-row:not([hidden])');
        if (row?.textContent?.includes('7F 45 4C 46')) return resolve();
        if (performance.now() > deadline) return reject(new Error('first rows did not appear'));
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    const firstRowsMs = performance.now() - started;
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    observer.disconnect();
    return { firstRowsMs, dropMs, longTasks: longTasks.map((t) => ({ at: t.at - started, ms: t.ms })), size: file.size };
  });
  console.log(
    `500 MB hex open first rows: ${timing.firstRowsMs.toFixed(1)} ms; drop handler: ${timing.dropMs.toFixed(1)} ms; long tasks: ${timing.longTasks.map((d) => `${d.ms.toFixed(1)}@${d.at.toFixed(0)}`).join(', ') || 'none'}`,
  );
  expect(timing.size).toBe(500 * 1024 * 1024);

  await expect(page.locator('#hx-file')).toHaveText('big500.bin');
  await expect(page.locator('#hx-size')).toHaveText('500.0 MB');
  await page.locator('#hx-grid').focus();
  await page.keyboard.press('Control+End');
  await expect(page.locator('#hx-cursor')).toHaveText('Offset 0x1F3FFFFF (524287999)');
  const lastRow = page.locator('#hx-grid .hx-row:not([hidden])').last();
  await expect(lastRow).toContainText('1F3FFFF0');
  await expect(lastRow).toContainText('DE AD BE EF');

  // Go to an arbitrary deep offset without a tall spacer element.
  const jump = await page.evaluate(async () => {
    const input = document.getElementById('hx-goto') as HTMLInputElement;
    const btn = document.getElementById('hx-go-btn') as HTMLButtonElement;
    input.value = '256M';
    const started = performance.now();
    btn.click();
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    await new Promise<void>((resolve) => {
      const deadline = performance.now() + 5000;
      const tick = (): void => {
        const cursor = document.getElementById('hx-cursor')?.textContent ?? '';
        if (cursor.includes('Offset 0x10000000') && document.querySelector('#hx-grid .hx-row .hx-off')?.textContent) {
          return resolve();
        }
        if (performance.now() > deadline) return resolve();
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    return performance.now() - started;
  });
  console.log(`500 MB jump to 256M: ${jump.toFixed(1)} ms`);
  await expect(page.locator('#hx-cursor')).toHaveText('Offset 0x10000000 (268435456)');
  await expect(page.locator('#hx-grid .hx-row:not([hidden])').first()).toContainText('10000000');
});

test('launch and the + menu open the Hex Analyser tab', async ({ page }) => {
  test.setTimeout(120_000);
  await boot(page);
  await page.click('#tab-add');
  await page.click('#tab-menu button[data-tab="hex"]');
  await expect(page.locator('#tab-hex')).toBeVisible();
  expect(await page.evaluate(() => window.__xzvac!.activeTab())).toBe('hex');
  await expect(page.locator('#hx-empty')).toBeVisible();
  await expect(page.locator('#hx-grid')).toBeVisible();
  await page.click('#tab-btn-cmd');
  const out = await runOut(page, 'help hex');
  expect(out).toContain('hex <file> [offset]');
  expect(out).toContain('Hex Analyser');
});
