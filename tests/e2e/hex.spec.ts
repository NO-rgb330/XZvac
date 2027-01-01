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

test('editing is deliberate, supports undo/redo, inspector writes, replace, save as/over and patch verification', async ({ page }) => {
  test.setTimeout(120_000);
  await boot(page);
  const original = sampleBytes();
  const originalSha = createHash('sha256').update(original).digest('hex');
  await importFiles(page, [{ name: 'sample.bin', mimeType: 'application/octet-stream', buffer: original }]);
  await run(page, 'hex sample.bin');
  await expect(page.locator('#tab-hex')).toBeVisible();
  await expect(page.locator('#hx-edit-badge')).toHaveText('Read-only');
  await expect(page.locator('#hx-grid .hx-row').first()).toContainText('7F 45 4C 46');

  // Typing in read-only mode never changes a byte.
  await page.locator('#hx-grid').focus();
  await page.keyboard.press('9');
  await page.keyboard.press('0');
  await expect(page.locator('#hx-grid .hx-row').first()).toContainText('7F 45 4C 46');
  await expect(page.locator('.hx-byte.hx-mod')).toHaveCount(0);

  // Deliberate edit mode through the toolbar badge; typed hex writes bytes and highlights them.
  await page.click('#hx-edit-badge');
  await expect(page.locator('#hx-edit-badge')).toHaveText('Edit mode');
  await page.locator('#hx-grid').focus();
  await page.keyboard.press('Control+Home');
  await page.keyboard.press('9');
  await page.keyboard.press('0');
  await expect(page.locator('#hx-grid .hx-row').first()).toContainText('90 45 4C 46');
  await expect(page.locator('#hx-file')).toHaveText('sample.bin *');
  await expect(page.locator('.hx-byte.hx-mod')).toHaveCount(1);
  // Each nibble is its own undo step: undo the low nibble, then the high nibble.
  await page.keyboard.press('Control+z');
  await expect(page.locator('#hx-grid .hx-row').first()).toContainText('9F 45 4C 46');
  await page.keyboard.press('Control+z');
  await expect(page.locator('#hx-grid .hx-row').first()).toContainText('7F 45 4C 46');
  await page.keyboard.press('Control+y');
  await page.keyboard.press('Control+y');
  await expect(page.locator('#hx-grid .hx-row').first()).toContainText('90 45 4C 46');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await expect(page.locator('#hx-grid .hx-row').first()).toContainText('7F 45 4C 46');
  await expect(page.locator('.hx-byte.hx-mod')).toHaveCount(0);

  // Tools: overwrite, insert (length change is always visible), undo the insert.
  await page.click('#hx-tools-btn');
  await expect(page.locator('.hx-tools-panel')).toBeVisible();
  await page.fill('#hx-goto', '4');
  await page.press('#hx-goto', 'Enter');
  await page.fill('#hx-edit-bytes', 'AA BB');
  await page.click('#hx-edit-overwrite');
  await expect(page.locator('#hx-grid .hx-row').first()).toContainText('7F 45 4C 46 AA BB 41 0A');
  await expect(page.locator('.hx-byte.hx-mod')).toHaveCount(2);
  await page.fill('#hx-edit-bytes', 'CC');
  // Firmware-looking names warn before an insert/delete shifts every later offset.
  let insertMessage = '';
  page.once('dialog', (d) => {
    insertMessage = d.message();
    void d.accept();
  });
  await page.click('#hx-edit-in');
  await expect.poll(() => insertMessage).toContain('shifts every later offset');
  await expect(page.locator('#hx-grid .hx-row').first()).toContainText('7F 45 4C 46 CC AA BB 41');
  await expect(page.locator('#hx-size')).toContainText('(was 64 B)');
  await page.click('#hx-edit-undo');
  await expect(page.locator('#hx-size')).toHaveText('64 B');
  await expect(page.locator('#hx-grid .hx-row').first()).toContainText('7F 45 4C 46 AA BB 41 0A');

  // Patch import verifies old bytes first; a mismatch changes nothing.
  await page.fill(
    '#hx-patch-text',
    JSON.stringify({ format: 'xzvac-hex-patch', version: 1, fileSize: 64, resultSize: 64, hunks: [{ offset: 8, old: '0809', new: '1234' }] }),
  );
  await page.click('#hx-patch-apply');
  await expect(page.locator('#hx-edit-status')).toContainText('Applied 1 hunk');
  await expect(page.locator('#hx-grid .hx-row').first()).toContainText('12 34 0A 0B');
  await page.fill(
    '#hx-patch-text',
    JSON.stringify({ format: 'xzvac-hex-patch', version: 1, fileSize: 64, resultSize: 64, hunks: [{ offset: 8, old: 'FFFF', new: '0000' }] }),
  );
  await page.click('#hx-patch-apply');
  await expect(page.locator('#hx-edit-status')).toContainText('Nothing was changed');
  await expect(page.locator('#hx-grid .hx-row').first()).toContainText('12 34');

  // Patch export contains the hunks relative to the original bytes.
  const dlWait = page.waitForEvent('download');
  await page.click('#hx-patch-export');
  const patchDl = await dlWait;
  expect(patchDl.suggestedFilename()).toBe('sample.bin.hexpatch.json');
  const patchText = readFileSync((await patchDl.path())!, 'utf8');
  expect(patchText).toContain('xzvac-hex-patch');
  expect(patchText).toContain('AABB');
  expect(patchText).toContain('1234');

  // Inspector edit mode: clickable bits, value writes and range checks.
  await page.click('#hx-tools-close');
  await page.fill('#hx-goto', '0');
  await page.press('#hx-goto', 'Enter');
  await expect(page.locator('.hx-insp-edit')).toBeVisible();
  await page.locator('.hx-bits-row .hx-bit', { hasText: /^7$/ }).click();
  await expect(page.locator('#hx-grid .hx-row').first()).toContainText('FF 45 4C 46');
  const u8row = page.locator('.hx-insp-edit-row', { hasText: 'u8' });
  await u8row.locator('input').fill('65');
  await u8row.locator('button').click();
  await expect(page.locator('#hx-grid .hx-row').first()).toContainText('41 45 4C 46');
  await u8row.locator('input').fill('999');
  await u8row.locator('button').click();
  await expect(page.locator('#hx-msg')).toContainText('u8 must be from 0 to 255');
  await expect(page.locator('#hx-grid .hx-row').first()).toContainText('41 45 4C 46');

  // Search and replace: same length is the default, preview explains the effect.
  await page.click('#hx-find-toggle');
  await page.selectOption('#hx-search-mode', 'hex');
  await page.fill('#hx-search-pattern', '12 34');
  await page.click('#hx-search-run');
  await expect(page.locator('#hx-search-count')).toHaveText('1 / 1');
  await expect(page.locator('#hx-replace-pattern')).toBeVisible();
  await page.fill('#hx-replace-pattern', '01 02 03');
  await expect(page.locator('#hx-replace-preview')).toContainText('Same-length is the default');
  await page.fill('#hx-replace-pattern', '56 57');
  await expect(page.locator('#hx-replace-preview')).toContainText('1 match');
  await expect(page.locator('#hx-replace-preview')).toContainText('length unchanged');
  await page.click('#hx-replace-all');
  await expect(page.locator('#hx-grid .hx-row').first()).toContainText('56 57');
  await expect(page.locator('#hx-grid .hx-row').first()).not.toContainText('12 34');

  // Save as keeps the original and writes the edited copy into XZvac.
  await page.click('#hx-tools-btn');
  await page.fill('#hx-save-name', 'sample-edited.bin');
  await page.click('#hx-save-as');
  await expect(page.locator('#hx-edit-status')).toContainText('Saved as sample-edited.bin');
  await expect(page.locator('#hx-file')).toHaveText('sample-edited.bin');
  const expected = Buffer.from(original);
  expected[0] = 0x41;
  expected[4] = 0xaa;
  expected[5] = 0xbb;
  expected[8] = 0x56;
  expected[9] = 0x57;
  const expectedSha = createHash('sha256').update(expected).digest('hex');
  await page.click('#tab-btn-cmd');
  expect(await runOut(page, 'hash sample-edited.bin')).toContain(expectedSha);
  expect(await runOut(page, 'hash sample.bin')).toContain(originalSha);
  expect(await runOut(page, 'dir')).toContain('sample-edited.bin');
  await page.click('.tab[data-tab="hex"] .tab-main');

  // Save over asks first; Cancel changes nothing, OK replaces the XZvac file.
  await page.click('#hx-tools-close');
  await page.locator('#hx-grid').focus();
  await page.keyboard.press('Control+Home');
  await page.keyboard.press('4');
  await page.keyboard.press('3');
  await expect(page.locator('#hx-grid .hx-row').first()).toContainText('43 45 4C 46');
  await page.click('#hx-tools-btn');
  const messages: string[] = [];
  page.once('dialog', (d) => {
    messages.push(d.message());
    void d.dismiss();
  });
  await page.click('#hx-save-over');
  await page.click('#tab-btn-cmd');
  expect(await runOut(page, 'hash sample-edited.bin')).toContain(expectedSha);
  await page.click('.tab[data-tab="hex"] .tab-main');
  expect(messages.at(-1)).toContain('Save over sample-edited.bin');
  page.once('dialog', (d) => {
    messages.push(d.message());
    void d.accept();
  });
  await page.click('#hx-save-over');
  await expect(page.locator('#hx-edit-status')).toContainText('Saved over sample-edited.bin');
  const expected2 = Buffer.from(expected);
  expected2[0] = 0x43;
  const expected2Sha = createHash('sha256').update(expected2).digest('hex');
  await page.click('#tab-btn-cmd');
  expect(await runOut(page, 'hash sample-edited.bin')).toContain(expected2Sha);
  await page.click('.tab[data-tab="hex"] .tab-main');

  // Closing with unsaved edits asks; Cancel keeps the tab and its edits.
  await page.click('#hx-tools-close');
  await page.locator('#hx-grid').focus();
  await page.keyboard.press('Control+Home');
  await page.keyboard.press('5');
  await page.keyboard.press('5');
  await expect(page.locator('#hx-grid .hx-row').first()).toContainText('55 45 4C 46');
  page.once('dialog', (d) => {
    messages.push(d.message());
    void d.dismiss();
  });
  await page.click('.tab[data-tab="hex"] .tab-x');
  await expect(page.locator('#tab-hex')).toBeVisible();
  expect(messages.at(-1)).toContain('unsaved edits');
  await expect(page.locator('#hx-grid .hx-row').first()).toContainText('55 45 4C 46');

  // The open file is noticed as deleted in XZvac while its old blob stays readable.
  await page.click('#tab-btn-cmd');
  await runOut(page, 'del -y sample-edited.bin');
  await page.click('.tab[data-tab="hex"] .tab-main');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.locator('#hx-file-status')).toContainText('Deleted in XZvac');
  await expect(page.locator('#hx-grid .hx-row').first()).toContainText('55 45 4C 46');
});

function fixtureElfAddressable(): Buffer {
  const b = Buffer.alloc(0x300);
  b.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1], 0);
  b.writeUInt16LE(2, 16);
  b.writeUInt16LE(40, 18);
  b.writeUInt32LE(1, 20);
  b.writeBigUInt64LE(0x400100n, 24);
  b.writeBigUInt64LE(64n, 32);
  b.writeUInt16LE(64, 52);
  b.writeUInt16LE(56, 54);
  b.writeUInt16LE(3, 56);
  b.writeUInt16LE(64, 58);
  const ph = [
    { at: 64, type: 6, off: 0, vaddr: 0x400000, filesz: 0 },
    { at: 120, type: 1, off: 0, vaddr: 0x400000, filesz: 0x200 },
    { at: 176, type: 1, off: 0x280, vaddr: 0x402000, filesz: 0x80 },
  ];
  for (const p of ph) {
    b.writeUInt32LE(p.type, p.at);
    b.writeBigUInt64LE(BigInt(p.off), p.at + 8);
    b.writeBigUInt64LE(BigInt(p.vaddr), p.at + 16);
    b.writeBigUInt64LE(BigInt(p.vaddr), p.at + 24);
    b.writeBigUInt64LE(BigInt(p.filesz), p.at + 32);
    b.writeBigUInt64LE(BigInt(p.filesz), p.at + 40);
    b.writeBigUInt64LE(0x1000n, p.at + 48);
  }
  return b;
}

test('addresses, go-to by address, bookmarks, templates and sessions work and reload identically', async ({ page }) => {
  test.setTimeout(120_000);
  await boot(page);
  const elf = fixtureElfAddressable();
  await importFiles(page, [{ name: 'addr.bin', mimeType: 'application/octet-stream', buffer: elf }]);
  await run(page, 'hex addr.bin');
  await expect(page.locator('#tab-hex')).toBeVisible();
  await page.click('#hx-tools-btn');
  await expect(page.locator('.hx-tools-panel')).toBeVisible();
  await page.click('.hx-tools-tab[data-ttab="address"]');
  await expect(page.locator('#hx-addr-info')).toContainText('ELF program headers');
  await expect(page.locator('#hx-addr-info')).toContainText('ARM');
  await expect(page.locator('#hx-grid')).not.toHaveClass(/hx-show-addr/);

  // Address column is opt-in; mapped offsets show base + offset, gaps show an em dash.
  await page.check('#hx-addr-show');
  await expect(page.locator('#hx-grid')).toHaveClass(/hx-show-addr/);
  const rowAt = (off: number) =>
    page
      .locator('#hx-grid .hx-row:not([hidden])')
      .filter({ has: page.locator('.hx-off', { hasText: off.toString(16).toUpperCase().padStart(8, '0') }) });
  await expect(rowAt(0).locator('.hx-addr')).toHaveText('0x00400000');
  await page.fill('#hx-goto', '0x220');
  await page.press('#hx-goto', 'Enter');
  await expect(page.locator('#hx-cursor')).toHaveText('Offset 0x00000220 (544)');
  await expect(rowAt(0x220).locator('.hx-addr')).toHaveText('—');

  // @address go-to, including an address in the gap.
  await page.fill('#hx-goto', '@0x402010');
  await page.press('#hx-goto', 'Enter');
  await expect(page.locator('#hx-cursor')).toHaveText('Offset 0x00000290 (656)');
  await expect(page.locator('#hx-msg')).toContainText('0x00402010');
  await page.fill('#hx-goto', '@0x401000');
  await page.press('#hx-goto', 'Enter');
  await expect(page.locator('#hx-msg')).toContainText('not mapped to this file');
  await expect(page.locator('#hx-cursor')).toHaveText('Offset 0x00000290 (656)');

  // Labelled presets and manual base override the header map; clearing returns to it.
  await page.selectOption('#hx-addr-preset', 'stm32-flash');
  await expect(page.locator('#hx-addr-base')).toHaveValue('0x08000000');
  await expect(page.locator('#hx-addr-info')).toContainText('Manual base address');
  await expect(rowAt(0x290).locator('.hx-addr')).toHaveText('0x08000290');
  await page.click('#hx-addr-clear');
  await expect(page.locator('#hx-addr-info')).toContainText('ELF program headers');

  // Bookmark action from the Findings drawer.
  await page.click('#hx-tools-close');
  await page.click('#hx-findings-toggle');
  await page.click('#hx-sig-scan');
  await expect(page.locator('#hx-sig-rows tr').first()).toBeVisible({ timeout: 30_000 });
  await page.locator('#hx-sig-rows tr').first().click();
  await page.click('#hx-sig-bookmark');
  await expect(page.locator('#hx-bm-status')).toContainText('Added bookmark');
  await page.click('#hx-str-close');

  // Cortex-M vector suggestion: offered with reasons, never applied automatically.
  const cortex = Buffer.alloc(256);
  cortex.writeUInt32LE(0x20001000, 0);
  cortex.writeUInt32LE(0x08000081, 4);
  cortex.write('Firmware build v1.2\0', 0x20, 'ascii');
  await page.locator('#hx-file-input').setInputFiles({ name: 'cortex.bin', mimeType: 'application/octet-stream', buffer: cortex });
  await expect(page.locator('#hx-file')).toHaveText('cortex.bin');
  await page.click('#hx-tools-btn');
  await page.click('.hx-tools-tab[data-ttab="address"]');
  await expect(page.locator('#hx-addr-cortex')).toContainText('Cortex-M vector table suggestion');
  await expect(page.locator('#hx-addr-cortex')).toContainText('Thumb bit set');
  await expect(page.locator('#hx-addr-cortex')).toContainText('nothing has been applied');
  await expect(page.locator('#hx-addr-base')).toHaveValue('');
  await expect(page.locator('#hx-addr-info')).not.toContainText('Manual base address');
  await page.click('#hx-addr-use-suggested');
  await expect(page.locator('#hx-addr-base')).toHaveValue('0x08000000');
  await expect(page.locator('#hx-addr-info')).toContainText('Manual base address');
  await expect(page.locator('#hx-grid')).toHaveClass(/hx-show-addr/);
  await expect(rowAt(0).locator('.hx-addr')).toHaveText('0x08000000');

  // Strings list addresses from the active base.
  await page.click('#hx-tools-close');
  await page.click('#hx-drawer-toggle');
  await page.click('#hx-str-scan');
  await expect(page.locator('#hx-str-rows tr').first()).toBeVisible({ timeout: 30_000 });
  const strRow = page.locator('#hx-str-rows tr', { hasText: 'Firmware build' });
  await expect(strRow.locator('td').nth(1)).toHaveText('0x08000020');
  await page.click('#hx-str-close');

  // Bookmarks: Ctrl+B, named range with note and colour, jump and delete.
  await page.fill('#hx-goto', '0x20');
  await page.press('#hx-goto', 'Enter');
  await page.locator('#hx-grid').focus();
  await page.keyboard.down('Shift');
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
  await page.keyboard.up('Shift');
  await page.keyboard.press('Control+b');
  await expect(page.locator('#hx-bm-status')).toContainText('Added bookmark "Bookmark 1"');
  await page.click('#hx-tools-btn');
  await page.click('.hx-tools-tab[data-ttab="bookmarks"]');
  await expect(page.locator('#hx-bm-list')).toContainText('Bookmark 1');
  await expect(page.locator('#hx-bm-list')).toContainText('0x00000020');
  await page.fill('#hx-bm-name', 'Header');
  await page.fill('#hx-bm-note', 'vector table');
  await page.selectOption('#hx-bm-colour', 'green');
  await page.click('#hx-bm-add');
  await expect(page.locator('#hx-bm-list')).toContainText('Header');
  await expect(page.locator('#hx-bm-list')).toContainText('vector table');
  await expect(page.locator('#hx-bm-list')).toContainText('green');
  const bmRow = (name: string) => page.locator('#hx-bm-list .hx-bm-row', { hasText: name });
  await bmRow('Bookmark 1').locator('button[data-act="delete"]').click();
  await expect(page.locator('#hx-bm-list')).not.toContainText('Bookmark 1');
  await page.locator('#hx-grid').focus();
  await page.keyboard.press('Control+Home');
  await bmRow('Header').locator('button[data-act="jump"]').click();
  await expect(page.locator('#hx-selection')).toHaveText('Selection: 0x00000020-0x00000023 (4 bytes)');

  // Strict structure templates: reject expressions, apply with annotations and output.
  await page.click('.hx-tools-tab[data-ttab="templates"]');
  await page.fill(
    '#hx-tpl-json',
    JSON.stringify({ name: 'Bad', endian: 'little', fields: [{ name: 'x', type: 'u32', expr: '1+1' }] }),
  );
  await page.click('#hx-tpl-import');
  await expect(page.locator('#hx-tpl-status')).toContainText('Template not added');
  await expect(page.locator('#hx-tpl-status')).toContainText('unknown key');
  await page.fill(
    '#hx-tpl-json',
    JSON.stringify({
      name: 'Config',
      endian: 'little',
      fields: [
        { name: 'magic', type: 'bytes', length: 4 },
        { name: 'version', type: 'u16' },
        { name: 'flags', type: 'u16' },
        { name: 'size', type: 'u32' },
        { name: 'reserved', type: 'bytes', length: 20 },
        { name: 'label', type: 'string', length: 16 },
      ],
    }),
  );
  await page.click('#hx-tpl-import');
  await expect(page.locator('#hx-tpl-status')).toContainText('Added template "Config"');
  await page.fill('#hx-tpl-offset', '0');
  await page.locator('#hx-tpl-list .hx-tpl-row', { hasText: 'Config' }).locator('button[data-act="apply"]').click();
  await expect(page.locator('#hx-tpl-status')).toContainText('Applied "Config"');
  await expect(page.locator('#hx-tpl-out')).toContainText('magic');
  await expect(page.locator('#hx-tpl-out tr', { hasText: 'version' })).toContainText('0x0081');
  await expect(page.locator('#hx-tpl-out tr', { hasText: 'magic' })).toContainText('00 10 00 20');
  await expect(page.locator('#hx-tpl-out tr', { hasText: 'label' })).toContainText('Firmware build');
  await page.fill('#hx-tpl-offset', '0xF0');
  await page.locator('#hx-tpl-list .hx-tpl-row', { hasText: 'Config' }).locator('button[data-act="apply"]').click();
  await expect(page.locator('#hx-tpl-status')).toContainText('run past the end of the file');

  // Session file: saved as an ordinary XZvac text file without bytes or strings.
  await page.click('.hx-tools-tab[data-ttab="session"]');
  await page.fill('#hx-session-arch', 'ARM Cortex-M');
  await page.fill('#hx-session-notes', 'Boot notes for the board');
  await page.click('#hx-session-save');
  await expect(page.locator('#hx-session-status')).toContainText('Saved session cortex.bin.hexsession.json');
  await expect(page.locator('#hx-session-list')).toContainText('cortex.bin.hexsession.json');
  await page.click('#tab-btn-cmd');
  expect(await runOut(page, 'dir')).toContain('cortex.bin.hexsession.json');
  const sessionText = await runOut(page, 'type cortex.bin.hexsession.json');
  expect(sessionText).toContain('"format": "xzvac-hex-session"');
  expect(sessionText).toContain('"Header"');
  expect(sessionText).toContain('"Config"');
  expect(sessionText).toContain('ARM Cortex-M');
  expect(sessionText).toContain('Boot notes for the board');
  expect(sessionText).not.toContain('Firmware build');

  // Wipe the state, then reload the session from XZvac and check it matches.
  await page.click('.tab[data-tab="hex"] .tab-main');
  await page.fill('#hx-session-arch', '');
  await page.fill('#hx-session-notes', '');
  await page.click('.hx-tools-tab[data-ttab="address"]');
  await page.click('#hx-addr-clear');
  await page.click('.hx-tools-tab[data-ttab="bookmarks"]');
  await bmRow('Header').locator('button[data-act="delete"]').click();
  await page.click('.hx-tools-tab[data-ttab="templates"]');
  await page.locator('#hx-tpl-list .hx-tpl-row', { hasText: 'Config' }).locator('button[data-act="delete"]').click();
  await page.click('.hx-tools-tab[data-ttab="session"]');
  await page.click('#hx-session-refresh');
  const sesRow = page.locator('#hx-session-list .hx-ses-row', { hasText: 'cortex.bin.hexsession.json' });
  await expect(sesRow).toBeVisible();
  await sesRow.locator('button[data-ses]').click();
  await expect(page.locator('#hx-session-status')).toContainText('Session loaded; size and SHA-256 match this file.');
  await expect(page.locator('#hx-session-warning')).toBeHidden();
  await expect(page.locator('#hx-session-notes')).toHaveValue('Boot notes for the board');
  await expect(page.locator('#hx-session-arch')).toHaveValue('ARM Cortex-M');
  await page.click('.hx-tools-tab[data-ttab="address"]');
  await expect(page.locator('#hx-addr-base')).toHaveValue('0x08000000');
  await expect(page.locator('#hx-addr-info')).toContainText('Manual base address');
  await page.click('.hx-tools-tab[data-ttab="bookmarks"]');
  await expect(page.locator('#hx-bm-list')).toContainText('Header');
  await expect(page.locator('#hx-bm-list')).toContainText('vector table');
  await page.click('.hx-tools-tab[data-ttab="templates"]');
  await expect(page.locator('#hx-tpl-list')).toContainText('Config');

  // Loading the same session against a different file warns about the mismatch.
  await page.locator('#hx-file-input').setInputFiles({
    name: 'other.bin',
    mimeType: 'application/octet-stream',
    buffer: Buffer.alloc(64, 0x11),
  });
  await expect(page.locator('#hx-file')).toHaveText('other.bin');
  await page.click('#hx-tools-btn');
  await page.click('.hx-tools-tab[data-ttab="session"]');
  await page.click('#hx-session-refresh');
  await page.locator('#hx-session-list .hx-ses-row', { hasText: 'cortex.bin.hexsession.json' }).locator('button[data-ses]').click();
  await expect(page.locator('#hx-session-warning')).toBeVisible();
  await expect(page.locator('#hx-session-warning')).toContainText('Warning: file mismatch');
  await expect(page.locator('#hx-session-status')).toContainText('mismatch');
});

function fixtureElfX64Code(): Buffer {
  const b = Buffer.alloc(0x100);
  b.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1], 0);
  b.writeUInt16LE(2, 16);
  b.writeUInt16LE(62, 18); // x86-64
  b.writeUInt32LE(1, 20);
  b.writeBigUInt64LE(0x400080n, 24);
  b.writeBigUInt64LE(64n, 32);
  b.writeUInt16LE(64, 52);
  b.writeUInt16LE(56, 54);
  b.writeUInt16LE(1, 56);
  b.writeUInt16LE(64, 58);
  // One PT_LOAD program header mapping file offsets 0..0x100 at 0x400000.
  b.writeUInt32LE(1, 64);
  b.writeUInt32LE(5, 68);
  b.writeBigUInt64LE(0n, 72);
  b.writeBigUInt64LE(0x400000n, 80);
  b.writeBigUInt64LE(0x400000n, 88);
  b.writeBigUInt64LE(0x100n, 96);
  b.writeBigUInt64LE(0x100n, 104);
  b.writeBigUInt64LE(0x1000n, 112);
  // Code at 0x80: push rbp; mov rbp,rsp; call 0x400090; mov eax,1; ret; nop; mov eax,0x2a; ret.
  Buffer.from('554889e5e807000000b801000000c390b82a000000c3', 'hex').copy(b, 0x80);
  return b;
}

function fixtureDiffElf(): Buffer {
  const b = Buffer.alloc(0x300);
  b.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1], 0);
  b.writeUInt16LE(2, 16);
  b.writeUInt16LE(40, 18); // ARM
  b.writeUInt32LE(1, 20);
  b.writeBigUInt64LE(0x400100n, 24);
  b.writeBigUInt64LE(64n, 32);
  b.writeUInt16LE(64, 52);
  b.writeUInt16LE(56, 54);
  b.writeUInt16LE(3, 56);
  b.writeUInt16LE(64, 58);
  const ph = [
    { at: 64, type: 6, off: 0, vaddr: 0x400000, filesz: 0 },
    { at: 120, type: 1, off: 0, vaddr: 0x400000, filesz: 0x200 },
    { at: 176, type: 1, off: 0x280, vaddr: 0x402000, filesz: 0x80 },
  ];
  for (const p of ph) {
    b.writeUInt32LE(p.type, p.at);
    b.writeBigUInt64LE(BigInt(p.off), p.at + 8);
    b.writeBigUInt64LE(BigInt(p.vaddr), p.at + 16);
    b.writeBigUInt64LE(BigInt(p.vaddr), p.at + 24);
    b.writeBigUInt64LE(BigInt(p.filesz), p.at + 32);
    b.writeBigUInt64LE(BigInt(p.filesz), p.at + 40);
    b.writeBigUInt64LE(0x1000n, p.at + 48);
  }
  let s = 0x1234567;
  for (let i = 0xf0; i < b.length; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    b[i] = s >>> 24;
  }
  return b;
}

test('disassembly preselects from ELF, follows branch targets, warns on bad decode and extends on scroll', async ({ page }) => {
  test.setTimeout(120_000);
  await boot(page);
  const elf = fixtureElfX64Code();
  await importFiles(page, [{ name: 'disasm.bin', mimeType: 'application/octet-stream', buffer: elf }]);
  await run(page, 'hex disasm.bin');
  await expect(page.locator('#tab-hex')).toBeVisible();
  await page.fill('#hx-goto', '0x80');
  await page.press('#hx-goto', 'Enter');
  await page.click('#hx-tools-btn');
  await page.click('.hx-tools-tab[data-ttab="disasm"]');
  const rows = page.locator('#hx-dis-rows tr.hx-dis-row');
  await expect(rows.first()).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('#hx-dis-arch')).toHaveValue('x86_64');
  await expect(page.locator('#hx-dis-detect')).toContainText('Pre-selected from ELF header');
  await expect(page.locator('#hx-dis-detect')).toContainText('x86-64');
  await expect(page.locator('#hx-dis-arch-label')).toContainText('x86-64');
  await expect(page.locator('#hx-dis-arch-label')).toContainText('64-bit');
  await expect(page.locator('#hx-dis-arch-label')).toContainText('little-endian');
  await expect(page.locator('#hx-dis-status')).toContainText('from offset 0x00000080');
  await expect(page.locator('#hx-dis-status')).toContainText('base: ELF program headers');
  await expect(rows.first()).toContainText('00000080');
  await expect(rows.first()).toContainText('0x00400080');
  await expect(rows.first()).toContainText('push');
  await expect(rows.first()).toContainText('rbp');

  // Branch target is a direct call target and labelled as a guess.
  const callRow = rows.filter({ hasText: 'call' }).first();
  await expect(callRow.locator('button.hx-dis-target')).toHaveText('0x400090');
  const guess = page.locator('#hx-dis-rows .hx-dis-guess', { hasText: 'sub_00400090 (guess)' });
  await expect(guess).toHaveCount(1);
  await expect(guess).toHaveAttribute('title', /not confirmed/i);

  // Follow the target; Alt+Left returns; the Back button works too.
  await callRow.locator('button.hx-dis-target').click();
  await expect(rows.first()).toContainText('00000090');
  await expect(rows.first()).toContainText('0x00400090');
  await expect(rows.first()).toContainText('mov');
  await expect(page.locator('#hx-dis-status')).toContainText('followed 0x00400090');
  await page.keyboard.press('Alt+ArrowLeft');
  await expect(rows.first()).toContainText('00000080');
  await expect(rows.first()).toContainText('0x00400080');
  await rows.filter({ hasText: 'call' }).first().locator('button.hx-dis-target').click();
  await expect(rows.first()).toContainText('00000090');
  await page.click('#hx-dis-back');
  await expect(rows.first()).toContainText('00000080');
  await expect(page.locator('#hx-dis-back')).toBeDisabled();

  // A file with no header asks for an architecture; wrong mode warns with .byte rows.
  await page.locator('#hx-file-input').setInputFiles({
    name: 'bad.bin',
    mimeType: 'application/octet-stream',
    buffer: Buffer.alloc(64, 0xff),
  });
  await expect(page.locator('#hx-file')).toHaveText('bad.bin');
  await page.click('#hx-tools-btn');
  await expect(page.locator('.hx-tools-tab[data-ttab="disasm"]')).toHaveClass(/active/);
  await expect(page.locator('#hx-dis-detect')).toContainText('No ELF, PE or uImage header');
  await expect(page.locator('#hx-dis-arch')).toHaveValue('');
  await expect(page.locator('#hx-dis-status')).toContainText('Choose an architecture first');
  await page.selectOption('#hx-dis-arch', 'arm64');
  await expect(page.locator('#hx-dis-arch-label')).toContainText('AArch64');
  await page.click('#hx-dis-run');
  await expect(page.locator('#hx-dis-rows tr.hx-dis-invalid').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('#hx-dis-rows tr.hx-dis-invalid')).toHaveCount(64);
  await expect(page.locator('#hx-dis-warn')).toBeVisible();
  await expect(page.locator('#hx-dis-warn')).toContainText('did not decode');
  await expect(page.locator('#hx-dis-warn')).toContainText('AArch64');

  // Scroll to the bottom extends the listing by another 4 KB slice.
  const nops = Buffer.alloc(5000);
  for (let i = 0; i + 4 <= nops.length; i += 4) Buffer.from('1f2003d5', 'hex').copy(nops, i);
  await page.locator('#hx-file-input').setInputFiles({ name: 'nops64.bin', mimeType: 'application/octet-stream', buffer: nops });
  await expect(page.locator('#hx-file')).toHaveText('nops64.bin');
  await page.click('#hx-tools-btn');
  await page.selectOption('#hx-dis-arch', 'arm64');
  await page.fill('#hx-goto', '0');
  await page.click('#hx-dis-run');
  await expect(rows.first()).toContainText('nop');
  await expect(page.locator('#hx-dis-status')).toContainText('4,096 bytes decoded');
  await page.locator('#hx-dis-wrap').evaluate((el) => {
    el.scrollTop = el.scrollHeight;
    el.dispatchEvent(new Event('scroll'));
  });
  await expect(page.locator('#hx-dis-status')).toContainText('5,000 bytes decoded');
  await expect(rows).toHaveCount(1250);
});

test('binary diff reports one inserted byte as one change with synced panes, exports and modes', async ({ page }) => {
  test.setTimeout(120_000);
  await boot(page);
  const a = fixtureDiffElf();
  const b0 = Buffer.concat([a.subarray(0, 0x20), Buffer.from([0xee]), a.subarray(0x20)]);
  b0[0x201] = b0[0x201]! ^ 0xff;
  await importFiles(page, [
    { name: 'diff-a.bin', mimeType: 'application/octet-stream', buffer: a },
    { name: 'diff-b.bin', mimeType: 'application/octet-stream', buffer: b0 },
  ]);
  await run(page, 'hex diff-a.bin');
  await expect(page.locator('#tab-hex')).toBeVisible();

  // Populate findings so changes can show which finding they fall inside.
  await page.click('#hx-findings-toggle');
  await page.click('#hx-sig-scan');
  await expect(page.locator('#hx-sig-rows tr').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('#hx-sig-rows tr').first()).toContainText('ELF');
  await page.click('#hx-str-close');

  await page.click('#hx-tools-btn');
  await page.click('.hx-tools-tab[data-ttab="diff"]');
  await expect(page.locator('#hx-diff-a-label')).toContainText('diff-a.bin');
  await expect(page.locator('#hx-diff-file option', { hasText: 'diff-b.bin' })).not.toHaveCount(0, { timeout: 15_000 });
  const bPath = await page.locator('#hx-diff-file option', { hasText: 'diff-b.bin' }).getAttribute('value');
  await page.selectOption('#hx-diff-file', bPath!);
  await expect(page.locator('#hx-diff-b-label')).toContainText('diff-b.bin');
  await expect(page.locator('#hx-diff-mode')).toHaveValue('aligned');
  await page.click('#hx-diff-run');
  await expect(page.locator('#hx-diff-stats')).toContainText('Aligned diff: 2 changes', { timeout: 30_000 });
  await expect(page.locator('#hx-diff-stats')).toContainText('1 byte changed');
  await expect(page.locator('#hx-diff-stats')).toContainText('1 added');
  await expect(page.locator('#hx-diff-stats')).toContainText('0 removed');
  await expect(page.locator('#hx-diff-list button.hx-diff-change')).toHaveCount(2);
  await expect(page.locator('#hx-diff-list button.hx-diff-change').nth(0)).toContainText('added');
  await expect(page.locator('#hx-diff-list button.hx-diff-change').nth(0)).toContainText('inside: ELF');
  await expect(page.locator('#hx-diff-list button.hx-diff-change').nth(1)).toContainText('changed');
  await expect(page.locator('#hx-diff-list button.hx-diff-change').nth(1)).toContainText('no findings');
  await expect(page.locator('#hx-diff-pos')).toHaveText('Change 1 / 2');
  await expect(page.locator('#hx-diff-head-a')).toContainText('diff-a.bin');
  await expect(page.locator('#hx-diff-head-b')).toContainText('diff-b.bin');

  // Side-by-side rows with highlighting and synced scrolling.
  await expect(page.locator('#hx-diff-pane-a .hx-diff-row').first()).toBeVisible();
  await expect(page.locator('#hx-diff-pane-b .hx-diff-row').first()).toBeVisible();
  await expect(page.locator('.hx-diff-changed').first()).toBeVisible();
  await expect(page.locator('#hx-diff-map')).toBeVisible();
  const mapBox = (await page.locator('#hx-diff-map').boundingBox())!;
  expect(mapBox.width).toBeGreaterThan(100);
  await page.locator('#hx-diff-pane-a').evaluate((el) => {
    el.scrollTop = 600;
  });
  await expect.poll(() => page.locator('#hx-diff-pane-b').evaluate((el) => el.scrollTop)).toBe(600);
  await page.click('#hx-diff-next');
  await expect(page.locator('#hx-diff-pos')).toHaveText('Change 2 / 2');
  await page.click('#hx-diff-prev');
  await expect(page.locator('#hx-diff-pos')).toHaveText('Change 1 / 2');

  // Exports: JSON and text reports.
  const jsonWait = page.waitForEvent('download');
  await page.click('#hx-diff-export-json');
  const jsonDl = await jsonWait;
  expect(jsonDl.suggestedFilename()).toBe('diff-a.bin.vs.diff-b.bin.diff.json');
  const report = JSON.parse(readFileSync((await jsonDl.path())!, 'utf8'));
  expect(report).toMatchObject({
    format: 'xzvac-hex-diff',
    version: 1,
    mode: 'aligned',
    files: { a: 'diff-a.bin', b: 'diff-b.bin' },
    sizes: { a: a.length, b: b0.length },
    stats: { changes: 2, bytesChanged: 1, bytesAdded: 1, bytesRemoved: 0, replaced: 0 },
  });
  expect(report.changes).toHaveLength(2);
  expect(report.changes[0]).toMatchObject({ kind: 'added', startA: 0x20, lengthA: 0, startB: 0x20, lengthB: 1 });
  expect(report.changes[0].findings.join(',')).toContain('ELF');
  expect(report.changes[1]).toMatchObject({ kind: 'changed', startA: 0x200, lengthA: 1, startB: 0x201, lengthB: 1 });
  const textWait = page.waitForEvent('download');
  await page.click('#hx-diff-export-text');
  const textDl = await textWait;
  expect(textDl.suggestedFilename()).toBe('diff-a.bin.vs.diff-b.bin.diff.txt');
  const textReport = readFileSync((await textDl.path())!, 'utf8');
  expect(textReport).toContain('XZvac binary diff');
  expect(textReport).toContain('Mode: Aligned');
  expect(textReport).toContain('Stats: 2 changes');
  expect(textReport).toContain('[inside: ELF');

  // Same-offsets mode re-runs and reports the shift as changed bytes.
  await page.selectOption('#hx-diff-mode', 'same');
  await expect(page.locator('#hx-diff-stats')).toContainText('Same-offset diff:', { timeout: 30_000 });
  await expect(page.locator('#hx-diff-stats')).toContainText('bytes changed');
  await expect(page.locator('#hx-diff-list button.hx-diff-change').first()).toBeVisible();
});

test('terminal hexdump, strings, scan, entropy and carve commands share the hex logic', async ({ page }) => {
  test.setTimeout(120_000);
  await boot(page);
  const dump = Buffer.alloc(40);
  for (let i = 0; i < dump.length; i++) dump[i] = (i * 3) & 0xff;
  const text = Buffer.from('Hello XZvac\0Another line\0', 'ascii');
  const rand = Buffer.alloc(4096);
  let s = 0x1234567;
  for (let i = 0; i < rand.length; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    rand[i] = s >>> 24;
  }
  const png = readFileSync('tests/fixtures/hex/png.bin');
  const trx = readFileSync('tests/fixtures/hex/trx.bin');
  const lzma = readFileSync('tests/fixtures/hex/lzma.bin');
  await importFiles(page, [
    { name: 'dump.bin', mimeType: 'application/octet-stream', buffer: dump },
    { name: 'text.bin', mimeType: 'application/octet-stream', buffer: text },
    { name: 'rand.bin', mimeType: 'application/octet-stream', buffer: rand },
    { name: 'page.png', mimeType: 'application/octet-stream', buffer: png },
    { name: 'fw.trx', mimeType: 'application/octet-stream', buffer: trx },
    { name: 'alone.lzma', mimeType: 'application/octet-stream', buffer: lzma },
  ]);

  // Registry/help entries exist for all five commands.
  expect(await runOut(page, 'help hexdump')).toContain('hexdump <file> [offset] [length]');
  expect(await runOut(page, 'help carve')).toContain('carve <file> <offset> <length> <out>');

  // hexdump: default 256 bytes, explicit offset/length, invalid offset error.
  let out = await runOut(page, 'hexdump dump.bin');
  expect(out).toContain('00000000  00 03 06 09 0C 0F 12 15  18 1B 1E 21 24 27 2A 2D');
  expect(out).toContain('00000020  60 63 66 69 6C 6F 72 75');
  out = await runOut(page, 'hexdump dump.bin 4 8');
  expect(out).toContain('00000004  0C 0F 12 15 18 1B 1E 21');
  expect(out).not.toContain('00000014');
  expect(await runOut(page, 'hexdump dump.bin 0x100')).toMatch(/Offset must be/);

  // strings: default minimum 4 and -n override.
  out = await runOut(page, 'strings text.bin');
  expect(out).toContain('0x00000000  Hello XZvac');
  expect(out).toContain('Another line');
  expect(await runOut(page, 'strings text.bin -n 20')).toContain('No strings found');

  // scan: Tier 2 fixtures from the command line.
  out = await runOut(page, 'scan page.png');
  expect(out).toContain('Found 1 finding in page.png');
  expect(out).toContain('high');
  expect(out).toContain('PNG image');
  expect(out).toContain('width=1, height=1');
  out = await runOut(page, 'scan fw.trx');
  expect(out).toContain('TRX firmware');
  expect(out).toContain('size=64');
  expect(await runOut(page, 'scan dump.bin')).toContain('No findings');
  out = await runOut(page, 'scan alone.lzma');
  expect(out).toContain('No findings');
  expect(out).toContain('low-confidence');
  out = await runOut(page, 'scan --all alone.lzma');
  expect(out).toContain('LZMA alone stream');
  expect(out).toContain('low');
  out = await runOut(page, 'scan --json page.png');
  const scanJson = JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1));
  expect(scanJson).toMatchObject({ file: 'page.png', truncated: false, hiddenLow: 0 });
  expect(scanJson.findings).toHaveLength(1);
  expect(scanJson.findings[0]).toMatchObject({ type: 'PNG image', confidence: 'high', offset: 0 });
  expect(scanJson.findings[0].meta).toMatchObject({ width: 1, height: 1 });

  // entropy: small text graph and honest labels.
  out = await runOut(page, 'entropy text.bin');
  expect(out).toContain('Entropy map: 1 window');
  expect(out).toContain('bits/byte');
  out = await runOut(page, 'entropy rand.bin');
  expect(out).toContain('Entropy map: 1 window of 4096 bytes, 1 bin');
  expect(out).toContain('compressed or encrypted');

  // carve: copies bytes exactly into an XZvac file, refuses unsafe targets, overwrites with -y.
  out = await runOut(page, 'carve dump.bin 4 8 cut.bin');
  expect(out).toContain('Carved 8 bytes');
  expect(out).toContain('cut.bin');
  expect(await runOut(page, 'dir')).toContain('cut.bin');
  const cut8 = createHash('sha256').update(dump.subarray(4, 12)).digest('hex');
  expect(await runOut(page, 'hash cut.bin')).toContain(cut8);
  expect(await runOut(page, 'hexdump cut.bin')).toContain('00000000  0C 0F 12 15 18 1B 1E 21');
  expect(await runOut(page, 'carve dump.bin 36 8 bad.bin')).toMatch(/extends past the end/);
  expect(await runOut(page, 'dir')).not.toContain('bad.bin');
  expect(await runOut(page, 'carve dump.bin 0 4 cut.bin')).toMatch(/already exists/);
  out = await runOut(page, 'carve -y dump.bin 0 4 cut.bin');
  expect(out).toContain('Carved 4 bytes');
  const cut4 = createHash('sha256').update(dump.subarray(0, 4)).digest('hex');
  expect(await runOut(page, 'hash cut.bin')).toContain(cut4);
  expect(await runOut(page, 'carve -y dump.bin 0 4 dump.bin')).toMatch(/overwrite the source/);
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
