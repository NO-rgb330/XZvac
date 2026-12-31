import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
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

test('selection, copy as, inspector, transforms and the XOR finder work', async ({ page }) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => {
    const copied: string[] = [];
    Object.defineProperty(window, '__hexCopied', { value: copied, configurable: true });
    try {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async (t: string) => void copied.push(t) },
      });
    } catch {
      /* clipboard override is best-effort in headless Chrome */
    }
  });
  await boot(page);
  await run(page, 'fileupload true');
  await run(page, 'launch newtab hex analyser');
  await expect(page.locator('#tab-hex')).toBeVisible();

  const data = Buffer.from([
    0xde, 0xad, 0xbe, 0xef, 0x34, 0x12, 0x48, 0x49, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x7f, 0x00, 0x01, 0x02,
  ]);
  await page.locator('#hx-file-input').setInputFiles({ name: 'inspect.bin', mimeType: 'application/octet-stream', buffer: data });
  await expect(page.locator('#hx-file')).toHaveText('inspect.bin');
  await expect(page.locator('#hx-inspector .hx-insp-val').first()).toBeVisible();

  // Select bytes 0..3 with the keyboard and check selection/copy formats.
  await page.locator('#hx-grid').focus();
  await page.keyboard.press('Control+Home');
  await page.keyboard.down('Shift');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.up('Shift');
  await expect(page.locator('#hx-selection')).toHaveText('Selection: 0x00000000-0x00000003 (4 bytes)');

  const copied = (): Promise<string[]> => page.evaluate(() => (window as unknown as { __hexCopied: string[] }).__hexCopied);
  await page.selectOption('#hx-copy-fmt', 'plain');
  await page.click('#hx-copy-btn');
  await expect.poll(copied).toEqual(['deadbeef']);
  await page.selectOption('#hx-copy-fmt', 'hex');
  await page.click('#hx-copy-btn');
  await expect.poll(copied).toEqual(['deadbeef', 'DE AD BE EF']);
  await page.selectOption('#hx-copy-fmt', 'base64');
  await page.keyboard.press('Control+c');
  await expect.poll(copied).toEqual(['deadbeef', 'DE AD BE EF', '3q2+7w==']);
  await page.selectOption('#hx-copy-fmt', 'python');
  await page.click('#hx-copy-btn');
  await expect.poll(async () => (await copied()).at(-1)).toBe('b"\\xde\\xad\\xbe\\xef"');
  await page.selectOption('#hx-copy-fmt', 'c');
  await page.click('#hx-copy-btn');
  await expect.poll(async () => (await copied()).at(-1)).toContain('const uint8_t data[4] = {');
  await expect.poll(async () => (await copied()).at(-1)).toContain('0xDE, 0xAD, 0xBE, 0xEF');
  await page.selectOption('#hx-copy-fmt', 'text');
  await page.click('#hx-copy-btn');
  await expect.poll(async () => (await copied()).at(-1)).toContain('\uFFFD');

  // Escape clears selection; drag/Shift+click selection still works.
  await page.locator('#hx-grid').focus();
  await page.keyboard.press('Escape');
  await expect(page.locator('#hx-selection')).toHaveText('Selection: none');
  const firstRow = page.locator('#hx-grid .hx-row').first();
  await firstRow.locator('.hx-byte').nth(0).click();
  await firstRow.locator('.hx-byte').nth(2).click({ modifiers: ['Shift'] });
  await expect(page.locator('#hx-selection')).toHaveText('Selection: 0x00000000-0x00000002 (3 bytes)');

  // Inspector reads values at cursor with endian switching, bounds (—) and click-to-copy.
  await page.fill('#hx-goto', '4');
  await page.press('#hx-goto', 'Enter');
  await expect(page.locator('#hx-insp-values')).toContainText('u16');
  await expect(page.locator('#hx-insp-values')).toContainText('4660');
  await page.selectOption('#hx-insp-endian', 'be');
  await expect(page.locator('#hx-insp-values')).toContainText('13330');
  const u8row = page.locator('#hx-insp-values .hx-insp-val', { hasText: 'u8' }).first();
  await expect(u8row).toContainText('52');
  await u8row.click();
  await expect.poll(async () => (await copied()).at(-1)).toBe('52');
  await expect(page.locator('#hx-msg')).toContainText('Copied 52.');
  await page.selectOption('#hx-insp-endian', 'le');
  await page.locator('#hx-grid').focus();
  await page.keyboard.press('Control+End');
  await expect(page.locator('#hx-insp-values')).toContainText('—');

  // The Inspector collapses with I and toggles with its toolbar button.
  await page.locator('#hx-grid').focus();
  await page.keyboard.press('i');
  await expect(page.locator('#hx-inspector')).toBeHidden();
  await page.keyboard.press('i');
  await expect(page.locator('#hx-inspector')).toBeVisible();

  // Alt+Left / Alt+Right walk Go to jumps.
  await page.fill('#hx-goto', '4');
  await page.press('#hx-goto', 'Enter');
  await page.fill('#hx-goto', '0x10');
  await page.press('#hx-goto', 'Enter');
  await page.locator('#hx-grid').focus();
  await page.keyboard.press('Alt+ArrowLeft');
  await expect(page.locator('#hx-cursor')).toHaveText('Offset 0x00000004 (4)');
  await page.keyboard.press('Alt+ArrowLeft');
  await page.keyboard.press('Alt+ArrowRight');
  await expect(page.locator('#hx-cursor')).toHaveText('Offset 0x00000004 (4)');

  // Transform preview: chained XOR + add, reorder, remove, clear.
  await page.fill('#hx-goto', '0');
  await page.press('#hx-goto', 'Enter');
  await page.locator('#hx-grid').focus();
  await page.keyboard.press('Control+Home');
  await page.keyboard.down('Shift');
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
  await page.keyboard.up('Shift');
  await expect(page.locator('#hx-tr-info')).toContainText('4 bytes');
  await page.selectOption('#hx-tr-op', 'xor');
  await page.fill('#hx-tr-arg', '0x42');
  await page.click('#hx-tr-add');
  await expect(page.locator('#hx-tr-preview')).toContainText('9C EF FC AD');
  await page.selectOption('#hx-tr-op', 'add');
  await page.fill('#hx-tr-arg', '1');
  await page.click('#hx-tr-add');
  await expect(page.locator('#hx-tr-preview')).toContainText('9D F0 FD AE');
  await page.locator('#hx-tr-steps button[data-action="up"][data-index="1"]').click();
  await expect(page.locator('#hx-tr-preview')).toContainText('9D EC FD B2');
  await page.locator('#hx-tr-steps button[data-action="remove"][data-index="0"]').click();
  await expect(page.locator('#hx-tr-steps')).not.toContainText('add 1');
  await expect(page.locator('#hx-tr-preview')).toContainText('9C EF FC AD');
  await page.click('#hx-tr-clear');
  await expect(page.locator('#hx-tr-preview')).toContainText('DE AD BE EF');
  // Selected bytes stay highlighted in the grid.
  await expect(page.locator('#hx-grid .hx-row').first().locator('.hx-byte.hx-sel')).toHaveCount(4);

  // XOR finder on an encoded readable phrase; label is a guess and clicking adds the key.
  const phrase = 'The quick brown fox jumps over the lazy dog.';
  const encoded = Buffer.from([...phrase].map((c) => c.charCodeAt(0) ^ 0x42));
  await page.locator('#hx-file-input').setInputFiles({ name: 'xor.bin', mimeType: 'application/octet-stream', buffer: encoded });
  await expect(page.locator('#hx-file')).toHaveText('xor.bin');
  await page.locator('#hx-grid').focus();
  await page.keyboard.press('Control+Home');
  await page.keyboard.down('Control');
  await page.keyboard.down('Shift');
  await page.keyboard.press('End');
  await page.keyboard.up('Shift');
  await page.keyboard.up('Control');
  await expect(page.locator('#hx-selection')).toContainText(`${phrase.length} bytes`);
  await expect(page.locator('#hx-tr-info')).toContainText(`${phrase.length} bytes`);
  await page.click('#hx-tr-xor');
  await expect(page.locator('#hx-tr-xor-results')).toContainText('Guess only');
  await expect(page.locator('#hx-tr-xor-results')).toContainText('0x42');
  await expect(page.locator('#hx-tr-xor-results')).toContainText('The quick brown fox');
  await page.locator('#hx-tr-xor-results button[data-key="0x42"]').click();
  await expect(page.locator('#hx-tr-preview')).toContainText('The quick brown');
  await expect(page.locator('#hx-tr-preview')).toContainText('fox jumps over');
});

test('search finds patterns across chunk boundaries once and supports hex/text/number modes', async ({ page }) => {
  test.setTimeout(120_000);
  await boot(page);
  const boundary = 2 * 1024 * 1024;
  const data = Buffer.alloc(boundary + 512);
  const pat = Buffer.from([0xde, 0xad, 0xbe, 0xef]);
  pat.copy(data, 100);
  pat.copy(data, boundary - 2);
  data.write('xxHello world hello yy', 200, 'ascii');
  data.writeUInt32LE(0x12345678, 400);
  await importFiles(page, [{ name: 'search.bin', mimeType: 'application/octet-stream', buffer: data }]);
  await run(page, 'hex search.bin');
  await expect(page.locator('#tab-hex')).toBeVisible();
  await expect(page.locator('#hx-file')).toHaveText('search.bin');

  await page.locator('#hx-grid').focus();
  await page.keyboard.press('Control+f');
  await expect(page.locator('#hx-findbar')).toBeVisible();
  await expect(page.locator('#hx-search-pattern')).toBeFocused();
  await page.fill('#hx-search-pattern', 'DE AD BE EF');
  await page.click('#hx-search-run');
  await expect(page.locator('#hx-search-count')).toHaveText('1 / 2');
  await expect(page.locator('#hx-map-wrap')).toHaveAttribute('data-matches', '2');
  await expect(page.locator('#hx-cursor')).toHaveText('Offset 0x00000064 (100)');
  await expect(page.locator('#hx-selection')).toHaveText('Selection: 0x00000064-0x00000067 (4 bytes)');

  // F3/Shift+F3 navigate matching ranges; the 2 MB boundary match is found once.
  await page.keyboard.press('F3');
  await expect(page.locator('#hx-search-count')).toHaveText('2 / 2');
  await expect(page.locator('#hx-cursor')).toHaveText(`Offset 0x001FFFFE (${boundary - 2})`);
  await expect(page.locator('#hx-selection')).toHaveText('Selection: 0x001FFFFE-0x00200001 (4 bytes)');
  await page.keyboard.press('Shift+F3');
  await expect(page.locator('#hx-search-count')).toHaveText('1 / 2');

  // Nibble wildcards and masked bytes use the same worker search.
  await page.fill('#hx-search-pattern', '?E ?? ?? ?F');
  await page.click('#hx-search-run');
  await expect(page.locator('#hx-search-count')).toHaveText('1 / 2');

  // Text search: encoding and case sensitivity.
  await page.selectOption('#hx-search-mode', 'text');
  await expect(page.locator('#hx-search-encoding')).toBeVisible();
  await page.fill('#hx-search-pattern', 'Hello');
  await page.click('#hx-search-run');
  await expect(page.locator('#hx-search-count')).toHaveText('1 / 1');
  await expect(page.locator('#hx-cursor')).toHaveText('Offset 0x000000CA (202)');
  await page.fill('#hx-search-pattern', 'HELLO');
  await page.check('#hx-search-case');
  await page.click('#hx-search-run');
  await expect(page.locator('#hx-search-count')).toHaveText('1 / 2');
  await page.uncheck('#hx-search-case');

  // Number search: u32 little endian.
  await page.selectOption('#hx-search-mode', 'number');
  await expect(page.locator('#hx-search-size')).toBeVisible();
  await page.selectOption('#hx-search-size', '4');
  await page.selectOption('#hx-search-endian', 'le');
  await page.fill('#hx-search-pattern', '0x12345678');
  await page.click('#hx-search-run');
  await expect(page.locator('#hx-search-count')).toHaveText('1 / 1');
  await expect(page.locator('#hx-cursor')).toHaveText('Offset 0x00000190 (400)');
  await expect(page.locator('#hx-selection')).toHaveText('Selection: 0x00000190-0x00000193 (4 bytes)');

  // Invalid patterns are explained and no match state is kept.
  await page.selectOption('#hx-search-mode', 'hex');
  await page.fill('#hx-search-pattern', 'zz');
  await page.click('#hx-search-run');
  await expect(page.locator('#hx-msg')).toContainText('Search failed:');
  await expect(page.locator('#hx-msg')).toContainText('not a hex byte');
  await expect(page.locator('#hx-search-count')).toHaveText('0 / 0');
  // Closing the find bar keeps the last selection and returns focus to the grid.
  await page.fill('#hx-search-pattern', 'AA BB CC DD EE FF 00 11 22 33');
  await page.click('#hx-search-run');
  await expect(page.locator('#hx-msg')).toContainText('No matches found.');
  await expect(page.locator('#hx-search-count')).toHaveText('0 / 0');
  await page.click('#hx-search-close');
  await expect(page.locator('#hx-findbar')).toBeHidden();

  // A selection over the 1 MB clipboard limit is downloaded as a file instead.
  await page.locator('#hx-grid').focus();
  await page.keyboard.press('Control+Home');
  await page.keyboard.down('Control');
  await page.keyboard.down('Shift');
  await page.keyboard.press('End');
  await page.keyboard.up('Shift');
  await page.keyboard.up('Control');
  await expect(page.locator('#hx-selection')).toContainText(`${data.length.toLocaleString('en-US')} bytes`);
  await page.selectOption('#hx-copy-fmt', 'plain');
  const downloadPromise = page.waitForEvent('download');
  await page.click('#hx-copy-btn');
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('hex-00000000-002001FF.txt');
  await expect(page.locator('#hx-msg')).toContainText('over the 1 MB clipboard limit');
});

test('100 MB search stays fast in the worker and does not block the main thread', async ({ page }) => {
  test.setTimeout(180_000);
  await boot(page);
  await run(page, 'fileupload true');
  await run(page, 'launch newtab hex analyser');
  await expect(page.locator('#tab-hex')).toBeVisible();
  await page.evaluate(async () => {
    const unit = new Uint8Array(1024 * 1024);
    unit[0] = 0x7f;
    unit[1] = 0x45;
    unit[2] = 0x4c;
    unit[3] = 0x46;
    const file = new File(new Array<BlobPart>(100).fill(unit), 'big100.bin', { type: 'application/octet-stream' });
    const dt = new DataTransfer();
    dt.items.add(file);
    const panel = document.getElementById('tab-hex')!;
    (window as unknown as { __bigDropAt: number }).__bigDropAt = performance.now();
    panel.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
    panel.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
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
  });
  await expect(page.locator('#hx-file')).toHaveText('big100.bin');
  await page.waitForFunction(
    () => {
      const wrap = document.getElementById('hx-map-wrap');
      return !!wrap && !!wrap.dataset.windows && wrap.dataset.computed === wrap.dataset.windows && wrap.dataset.windows !== '0';
    },
    undefined,
    { timeout: 30_000 },
  );
  const mapTiming = await page.evaluate(() => ({
    ms: performance.now() - (window as unknown as { __bigDropAt: number }).__bigDropAt,
    windows: document.getElementById('hx-map-wrap')?.dataset.windows ?? '',
    bins: document.getElementById('hx-map-wrap')?.dataset.bins ?? '',
  }));
  console.log(`100 MB entropy map: ${mapTiming.ms.toFixed(1)} ms (${mapTiming.windows} windows, ${mapTiming.bins} bins)`);
  expect(Number(mapTiming.windows)).toBe(25600);
  expect(mapTiming.ms).toBeLessThan(3000);
  await expect(page.locator('#hx-sha')).toHaveText(/SHA-256: [0-9a-f]{64}/, { timeout: 60_000 });
  await page.click('#hx-find-toggle');
  await page.fill('#hx-search-pattern', 'DE AD BE EF');
  const measured = await page.evaluate(async () => {
    const longTasks: number[] = [];
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) longTasks.push(entry.duration);
    });
    observer.observe({ type: 'longtask' });
    const started = performance.now();
    (document.getElementById('hx-search-run') as HTMLButtonElement).click();
    await new Promise<void>((resolve, reject) => {
      const deadline = performance.now() + 30_000;
      const tick = (): void => {
        const msg = document.getElementById('hx-msg')?.textContent ?? '';
        if (msg.includes('No matches found.')) return resolve();
        if (performance.now() > deadline) return reject(new Error('search did not finish'));
        setTimeout(tick, 10);
      };
      tick();
    });
    const elapsed = performance.now() - started;
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    observer.disconnect();
    return { elapsed, longTasks, count: document.getElementById('hx-search-count')?.textContent ?? '' };
  });
  console.log(
    `100 MB hex search: ${measured.elapsed.toFixed(1)} ms; count ${measured.count}; long tasks: ${measured.longTasks.map((d) => d.toFixed(1)).join(', ') || 'none'}`,
  );
  expect(measured.count).toBe('0 / 0');
  expect(measured.elapsed).toBeLessThan(2500);
  expect(measured.longTasks.every((d) => d < 100)).toBe(true);
});

test('minimap shows entropy mean/max and byte classes with hover values and click seeking', async ({ page }) => {
  test.setTimeout(120_000);
  await boot(page);
  await run(page, 'fileupload true');
  await run(page, 'launch newtab hex analyser');
  await expect(page.locator('#tab-hex')).toBeVisible();
  const zeros = Buffer.alloc(4096);
  const random = Buffer.alloc(4096);
  let seed = 42;
  for (let i = 0; i < random.length; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    random[i] = seed >>> 24;
  }
  await page.locator('#hx-file-input').setInputFiles({
    name: 'map.bin',
    mimeType: 'application/octet-stream',
    buffer: Buffer.concat([zeros, random]),
  });
  await expect(page.locator('#hx-file')).toHaveText('map.bin');
  await expect(page.locator('#hx-minimap')).toBeVisible();
  await expect(page.locator('#hx-map-view')).toBeVisible();
  const canvas = page.locator('#hx-minimap');
  const box = (await canvas.boundingBox())!;
  const titleAt = async (yFraction: number): Promise<string> => {
    await page.mouse.move(box.x + box.width / 2, box.y + box.height * yFraction);
    return (await canvas.getAttribute('title')) ?? '';
  };
  await expect
    .poll(async () => titleAt(0.02), { timeout: 15_000 })
    .toContain('padding or very repetitive');
  await expect.poll(() => titleAt(0.02)).toMatch(/Mean entropy 0\.000 bits\/byte/);
  await expect.poll(async () => titleAt(0.98), { timeout: 15_000 }).toMatch(/Mean entropy 7\.\d+ bits\/byte — compressed or encrypted/);

  await page.selectOption('#hx-map-mode', 'entropy-max');
  await expect.poll(async () => titleAt(0.98)).toMatch(/Max entropy 7\.\d+ bits\/byte — compressed or encrypted/);
  await page.selectOption('#hx-map-mode', 'class');
  await expect.poll(async () => titleAt(0.02)).toContain('Byte class: zero');
  await expect.poll(async () => titleAt(0.98)).toContain('Byte class: high');

  // Clicking the minimap jumps proportionally through the file and moves the view box.
  await page.mouse.click(box.x + box.width / 2, box.y + box.height * 0.75);
  await expect(page.locator('#hx-cursor')).toHaveText('Offset 0x00001800 (6144)');
  await expect.poll(async () => parseFloat((await page.locator('#hx-map-view').evaluate((el) => (el as HTMLElement).style.top)) || '0')).toBeGreaterThan(50);
  // Drag-seek on the minimap too.
  await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.75);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.25);
  await page.mouse.up();
  await expect(page.locator('#hx-cursor')).toContainText('(2048)');
});

test('Strings drawer scans, masks secrets, filters with regex worker, exports and handles min length', async ({ page }) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => {
    try {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async () => undefined },
      });
    } catch {
      /* ignore */
    }
  });
  await boot(page);
  await run(page, 'fileupload true');
  await run(page, 'launch newtab hex analyser');
  await expect(page.locator('#tab-hex')).toBeVisible();
  const concat = (parts: Uint8Array[]): Buffer => Buffer.concat(parts.map((p) => Buffer.from(p)));
  const ascii = (s: string): Uint8Array => Buffer.from(s, 'ascii');
  const utf16 = (s: string, little: boolean): Uint8Array => {
    const out = Buffer.alloc(s.length * 2);
    for (let i = 0; i < s.length; i++) {
      if (little) out.writeUInt16LE(s.charCodeAt(i), i * 2);
      else out.writeUInt16BE(s.charCodeAt(i), i * 2);
    }
    return out;
  };
  const sep = Uint8Array.of(0xff, 0xff);
  const data = concat([
    ascii('HelloWorld'), sep,
    ascii('http://example.com/x'), sep,
    ascii('password=hunter2'), sep,
    utf16('WideText', true), Uint8Array.of(0, 0), sep,
    utf16('BearText', false), Uint8Array.of(0, 0), sep,
    ascii('-----BEGIN CERTIFICATE-----'), sep,
    ascii('C:\\Users\\me\\notes.txt'), sep,
    ascii('v1.2.3'), sep,
    ascii('MODE=production'), sep,
    ascii('[    0.000000] Linux version 6.1.0'), sep,
    ascii('=SUM(A1)'), sep,
    ascii('a'.repeat(32) + '!'), sep,
    ascii('B'.repeat(4100)), sep,
  ]);
  await page.locator('#hx-file-input').setInputFiles({ name: 'strings.bin', mimeType: 'application/octet-stream', buffer: data });
  await expect(page.locator('#hx-file')).toHaveText('strings.bin');
  await page.click('#hx-drawer-toggle');
  await expect(page.locator('#hx-drawer')).toBeVisible();
  await expect(page.locator('#hx-str-rows tr').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('#hx-str-status')).toContainText('strings');
  await expect(page.locator('.hx-str-table thead')).toContainText('Offset');
  await expect(page.locator('.hx-str-table thead')).toContainText('Address');
  await expect(page.locator('.hx-str-table thead')).toContainText('Length');
  await expect(page.locator('.hx-str-table thead')).toContainText('Encoding');
  await expect(page.locator('.hx-str-table thead')).toContainText('Category');
  await expect(page.locator('.hx-str-table thead')).toContainText('Text');

  const row = (text: string) => page.locator('#hx-str-rows tr', { hasText: text });
  await expect(row('HelloWorld')).toContainText('ASCII');
  await expect(row('HelloWorld')).toContainText('Other');
  await expect(row('http://example.com/x')).toContainText('URLs and IPs');
  await expect(row('C:\\Users\\me\\notes.txt')).toContainText('Paths');
  await expect(row('MODE=production')).toContainText('Config keys');
  await expect(row('-----BEGIN CERTIFICATE-----')).toContainText('Crypto and certificates');
  await expect(row('[    0.000000] Linux version 6.1.0')).toContainText('Boot logs');
  await expect(row('v1.2.3')).toContainText('Version strings');
  await expect(row('WideText')).toContainText('UTF-16 LE');
  await expect(row('BearText')).toContainText('UTF-16 BE');
  await expect(row('BBBBBBBB')).toContainText('[cut]');

  // Possible secrets are masked until clicked; the hidden text is not in the table DOM.
  const secretRow = page.locator('#hx-str-rows tr', { hasText: 'Possible secrets' });
  await expect(secretRow).toHaveCount(1);
  await expect(secretRow.locator('.hx-str-reveal')).toBeVisible();
  expect(await page.locator('#hx-str-rows').textContent()).not.toContain('hunter2');
  await secretRow.locator('.hx-str-reveal').click();
  await expect(secretRow).toContainText('password=hunter2');
  // Clicking a row jumps the grid to that string and selects its bytes.
  await row('HelloWorld').click();
  await expect(page.locator('#hx-cursor')).toHaveText('Offset 0x00000000 (0)');
  await expect(page.locator('#hx-selection')).toContainText('10 bytes');

  // Category/text/regex filters.
  await page.selectOption('#hx-str-cat', 'secret');
  await expect(page.locator('#hx-str-rows tr')).toHaveCount(1);
  await page.selectOption('#hx-str-cat', 'all');
  await page.fill('#hx-str-filter', 'Hello');
  await expect(page.locator('#hx-str-rows tr')).toHaveCount(1);
  await expect(row('HelloWorld')).toBeVisible();
  await page.fill('#hx-str-filter', '');
  await expect(page.locator('#hx-str-rows tr')).toHaveCount(13);
  await page.fill('#hx-str-regex', '^http');
  await expect(page.locator('#hx-str-rows tr')).toHaveCount(1);
  await expect(row('http://example.com/x')).toBeVisible();
  await page.fill('#hx-str-regex', '(');
  await expect(page.locator('#hx-str-empty')).toContainText('Regex error', { timeout: 10_000 });
  await page.fill('#hx-str-regex', '^(a+)+$');
  await expect(page.locator('#hx-str-empty')).toContainText('Regex took too long and was stopped.', { timeout: 10_000 });
  await page.fill('#hx-str-regex', '');
  await expect(page.locator('#hx-str-rows tr')).toHaveCount(13);

  // CSV export protects formula cells and includes all six columns.
  await page.fill('#hx-str-filter', '=SUM');
  await expect(page.locator('#hx-str-rows tr')).toHaveCount(1);
  const csvDownloadP = page.waitForEvent('download');
  await page.click('#hx-str-export-csv');
  const csvDownload = await csvDownloadP;
  expect(csvDownload.suggestedFilename()).toBe('strings.csv');
  const csv = readFileSync((await csvDownload.path())!, 'utf8');
  expect(csv).toContain('offset,address,length,encoding,category,text');
  expect(csv).toContain("'=SUM(A1)");
  const txtDownloadP = page.waitForEvent('download');
  await page.click('#hx-str-export-txt');
  const txtDownload = await txtDownloadP;
  expect(txtDownload.suggestedFilename()).toBe('strings.txt');
  const txt = readFileSync((await txtDownload.path())!, 'utf8');
  expect(txt).toContain('Offset\tAddress\tLength\tEncoding\tCategory\tText');
  expect(txt).toContain('=SUM(A1)');

  // Adjustable minimum length and rescan; closing the drawer with D works.
  await page.fill('#hx-str-filter', '');
  await page.fill('#hx-str-min', '14');
  await page.click('#hx-str-scan');
  await expect.poll(async () => (await page.locator('#hx-str-status').textContent()) ?? '', { timeout: 30_000 }).toMatch(/^\d[\d,]* strings/);
  await expect(row('HelloWorld')).toHaveCount(0);
  await expect(row('MODE=production')).toHaveCount(1);
  await expect(page.locator('#hx-str-rows tr')).toHaveCount(8);
  await page.locator('#hx-grid').focus();
  await page.keyboard.press('d');
  await expect(page.locator('#hx-drawer')).toBeHidden();
  await page.keyboard.press('d');
  await expect(page.locator('#hx-drawer')).toBeVisible();
});

function fixtureCrc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of data) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return (~c) >>> 0;
}

function fixtureUImage(data: Buffer, name = 'kernel'): Buffer {
  const h = Buffer.alloc(64);
  h.set([0x27, 0x05, 0x19, 0x56], 0);
  h.writeUInt32BE(0x12345678, 8);
  h.writeUInt32BE(data.length, 12);
  h.writeUInt32BE(0x80008000, 16);
  h.writeUInt32BE(0x80008000, 20);
  h.writeUInt32BE(fixtureCrc32(data), 24);
  h[28] = 5;
  h[29] = 2;
  h[30] = 2;
  h[31] = 1;
  h.write(name, 32, 'ascii');
  const zeroed = Buffer.from(h);
  zeroed.fill(0, 4, 8);
  h.writeUInt32BE(fixtureCrc32(zeroed), 4);
  return Buffer.concat([h, data]);
}

function fixtureSquashfs(used = 160): Buffer {
  const b = Buffer.alloc(used);
  b.write('hsqs', 0, 'ascii');
  b.writeUInt32LE(42, 4);
  b.writeUInt32LE(1 << 17, 12);
  b.writeUInt16LE(4, 20);
  b.writeUInt16LE(17, 22);
  b.writeUInt16LE(4, 28);
  b.writeUInt16LE(0, 30);
  b.writeBigUInt64LE(BigInt(used), 40);
  return b;
}

function fixtureDtb(total = 96): Buffer {
  const b = Buffer.alloc(total);
  b.writeUInt32BE(0xd00dfeed, 0);
  b.writeUInt32BE(total, 4);
  b.writeUInt32BE(48, 8);
  b.writeUInt32BE(80, 12);
  b.writeUInt32BE(40, 16);
  b.writeUInt32BE(17, 20);
  b.writeUInt32BE(16, 24);
  b.writeUInt32BE(16, 32);
  b.writeUInt32BE(24, 36);
  return b;
}

function fixtureElf64(): Buffer {
  const b = Buffer.alloc(120);
  b.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0], 0);
  b.writeUInt16LE(2, 16);
  b.writeUInt16LE(62, 18);
  b.writeUInt32LE(1, 20);
  b.writeBigUInt64LE(0x401000n, 24);
  b.writeBigUInt64LE(64n, 32);
  b.writeBigUInt64LE(0n, 40);
  b.writeUInt16LE(64, 52);
  b.writeUInt16LE(56, 54);
  b.writeUInt16LE(1, 56);
  b.writeUInt16LE(64, 58);
  return b;
}

test('Findings scanner detects tier 1 fixtures, annotates fields, carves bytes, exports and shows minimap blocks', async ({ page }) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => {
    const copied: string[] = [];
    Object.defineProperty(window, '__hexCopied', { value: copied, configurable: true });
    try {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t: string) => void copied.push(t) } });
    } catch {
      /* ignore */
    }
  });
  await boot(page);
  await run(page, 'fileupload true');
  await run(page, 'launch newtab hex analyser');
  await expect(page.locator('#tab-hex')).toBeVisible();
  const img = fixtureUImage(Buffer.from('payload'));
  const squash = fixtureSquashfs(160);
  const dtb = fixtureDtb(96);
  const pem = Buffer.from('-----BEGIN CERTIFICATE-----\nQUJDREVGR0g=\n-----END CERTIFICATE-----\n', 'ascii');
  const lowGzip = Buffer.from([0x1f, 0x8b, 0x08, 0x20, 0, 0, 0, 0, 0, 3]);
  const elf = fixtureElf64();
  const pad = (n: number, byte: number): Buffer => Buffer.alloc(n, byte);
  const header = pad(16, 0xaa);
  const afterImg = Buffer.concat([header, img]);
  const squashOff = 100;
  const dtbOff = squashOff + squash.length + 4;
  const pemOff = dtbOff + dtb.length;
  const gzipOff = pemOff + pem.length;
  const elfOff = gzipOff + lowGzip.length;
  expect(img.length).toBe(71);
  expect(elfOff).toBeGreaterThan(gzipOff);
  const data = Buffer.concat([
    header,
    img,
    pad(squashOff - afterImg.length, 0xbb),
    squash,
    pad(4, 0xcc),
    dtb,
    pem,
    lowGzip,
    elf,
  ]);
  await page.locator('#hx-file-input').setInputFiles({ name: 'firmware.bin', mimeType: 'application/octet-stream', buffer: data });
  await expect(page.locator('#hx-file')).toHaveText('firmware.bin');
  await page.click('#hx-findings-toggle');
  await expect(page.locator('#hx-dw-panel-findings')).toBeVisible();
  await expect(page.locator('#hx-sig-rows tr').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('#hx-sig-status')).toContainText('finding');
  const rows = page.locator('#hx-sig-rows tr');
  // High confidence findings: uImage, SquashFS, DTB, PEM, ELF. Low gzip is hidden by default.
  await expect(rows).toHaveCount(5);
  const row = (text: string) => page.locator('#hx-sig-rows tr', { hasText: text });
  await expect(row('U-Boot uImage')).toContainText('00000010');
  await expect(row('U-Boot uImage')).toContainText('00000057');
  await expect(row('U-Boot uImage')).toContainText('71 B');
  await expect(row('U-Boot uImage')).toContainText('data CRC32 ok');
  await expect(row('SquashFS 4.0')).toContainText(squashOff.toString(16).toUpperCase().padStart(8, '0'));
  await expect(row('SquashFS 4.0')).toContainText('160 B');
  await expect(row('Device Tree Blob (DTB)')).toContainText('96 B');
  await expect(row('PEM certificate')).toContainText('high');
  await expect(row('ELF 64-bit little-endian')).toContainText('high');
  await expect(page.locator('#hx-sig-rows')).not.toContainText('gzip stream');

  // Low-confidence results appear only when the checkbox is enabled.
  await page.check('#hx-sig-low');
  await expect(rows).toHaveCount(6);
  await expect(row('gzip stream')).toContainText('low');
  await page.uncheck('#hx-sig-low');
  await expect(rows).toHaveCount(5);

  // Filtering and sorting.
  await page.fill('#hx-sig-filter', 'squash');
  await expect(rows).toHaveCount(1);
  await expect(row('SquashFS 4.0')).toBeVisible();
  await page.fill('#hx-sig-filter', '');
  await page.selectOption('#hx-sig-sort', 'size');
  await expect(rows.first()).toContainText('SquashFS 4.0');
  await page.selectOption('#hx-sig-sort', 'offset');
  await expect(rows.first()).toContainText('U-Boot uImage');

  // Alignment option rescans and excludes unaligned structures.
  await page.selectOption('#hx-sig-align', '4096');
  await page.click('#hx-sig-scan');
  await expect(page.locator('#hx-sig-empty')).toContainText('No known structures found.', { timeout: 20_000 });
  await page.selectOption('#hx-sig-align', '1');
  await page.click('#hx-sig-scan');
  await expect(rows).toHaveCount(5, { timeout: 20_000 });

  // Selecting a finding jumps, selects the header and shades named fields; hover reports field names.
  await row('U-Boot uImage').click();
  await expect(page.locator('#hx-cursor')).toHaveText('Offset 0x00000010 (16)');
  await expect(page.locator('#hx-selection')).toHaveText('Selection: 0x00000010-0x0000004F (64 bytes)');
  await expect.poll(() => page.locator('#hx-grid .hx-byte.hx-field-1, #hx-grid .hx-byte.hx-field-2').count()).toBeGreaterThan(10);
  const dataSizeCell = page.locator('#hx-grid .hx-row:not([hidden])').first().locator('.hx-byte').nth(12);
  await dataSizeCell.hover();
  await expect(page.locator('#hx-grid')).toHaveAttribute('title', 'data size');
  await expect(page.locator('#hx-sig-msg')).toContainText('U-Boot uImage');

  // Copy details.
  await page.click('#hx-sig-copy');
  const copied = await page.evaluate(() => (window as unknown as { __hexCopied: string[] }).__hexCopied);
  expect(copied.at(-1)).toContain('Type: U-Boot uImage');
  expect(copied.at(-1)).toContain('Confidence: high');
  expect(copied.at(-1)).toContain('data CRC32 ok');
  await expect(page.locator('#hx-sig-msg')).toContainText('Copied details');

  // Carve a known-length fixture byte for byte.
  const imgDlP = page.waitForEvent('download');
  await page.click('#hx-sig-carve');
  const imgDl = await imgDlP;
  expect(imgDl.suggestedFilename()).toBe('kernel.bin');
  expect(readFileSync((await imgDl.path())!)).toEqual(img);
  await expect(page.locator('#hx-msg')).toContainText('Carved 71 B');

  // Carve an unknown-length ELF: asks for an end offset and suggests the next finding/file length.
  await row('ELF 64-bit little-endian').click();
  await expect(page.locator('#hx-sig-carve')).toBeEnabled();
  let promptInfo: { message: string; defaultValue: string } | undefined;
  page.once('dialog', async (dialog) => {
    promptInfo = { message: dialog.message(), defaultValue: dialog.defaultValue() };
    await dialog.accept(dialog.defaultValue());
  });
  const elfDlP = page.waitForEvent('download');
  await page.click('#hx-sig-carve');
  const elfDl = await elfDlP;
  expect(promptInfo?.message).toContain('Length unknown for ELF 64-bit little-endian');
  expect(promptInfo?.message).toContain('Next finding starts at');
  expect(promptInfo?.defaultValue).toBe(String(data.length));
  expect(elfDl.suggestedFilename()).toBe('elf 64-bit little-endian.bin');
  expect(readFileSync((await elfDl.path())!)).toEqual(data.subarray(elfOff));

  // JSON and CSV exports include all findings (including low confidence).
  const jsonP = page.waitForEvent('download');
  await page.click('#hx-sig-json');
  const jsonDl = await jsonP;
  expect(jsonDl.suggestedFilename()).toBe('findings.json');
  const parsed = JSON.parse(readFileSync((await jsonDl.path())!, 'utf8')) as Array<{ type: string }>;
  expect(parsed).toHaveLength(6);
  expect(parsed.map((f) => f.type)).toContain('U-Boot uImage');
  const csvP = page.waitForEvent('download');
  await page.click('#hx-sig-csv');
  const csvDl = await csvP;
  expect(csvDl.suggestedFilename()).toBe('findings.csv');
  const csv = readFileSync((await csvDl.path())!, 'utf8');
  expect(csv).toContain('offset,end,size,type,confidence,details,meta');
  expect(csv).toContain('U-Boot uImage');
  expect(csv).toContain('SquashFS 4.0');

  // Findings minimap mode shows coloured blocks and hover details; low results follow the checkbox.
  await expect(page.locator('#hx-map-wrap')).toHaveAttribute('data-findings', '5');
  await page.selectOption('#hx-map-mode', 'findings');
  const mapBox = (await page.locator('#hx-minimap').boundingBox())!;
  await page.mouse.move(mapBox.x + mapBox.width / 2, mapBox.y + mapBox.height * ((squashOff + 80) / data.length));
  await expect(page.locator('#hx-minimap')).toHaveAttribute('title', /SquashFS 4\.0 — high confidence/);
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
