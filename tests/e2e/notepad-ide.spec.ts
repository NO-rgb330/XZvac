import { expect, test, type Page } from '@playwright/test';
import { boot, bufferText, importFiles, run, runOut, textFile, waitIdle } from './helpers';

async function cmdTab(page: Page): Promise<void> {
  await page.locator('#tab-btn-cmd').click();
  await page.waitForTimeout(100);
  await page.locator('#term').click({ position: { x: 200, y: 200 } });
}

async function notepadTab(page: Page): Promise<void> {
  await page.locator('.tab.tool .tab-main', { hasText: 'Notepad' }).click();
  await page.waitForSelector('#tab-notepad:not([hidden])');
  await page.waitForTimeout(150);
}

async function openNotepadFile(page: Page, name: string): Promise<void> {
  await page.waitForFunction(
    (n) => [...document.querySelectorAll('#nt-files .tool-item')].some((e) => e.textContent?.includes(n) ?? false),
    name,
    { timeout: 15_000 },
  );
  await page.locator('#nt-files .tool-item', { hasText: name }).click();
}

test('Notepad detects languages from name and content, lazily loads only needed Shiki grammars, and edits with find/replace', async ({ page }) => {
  test.setTimeout(180_000);
  const requests: Array<{ type: string; url: string }> = [];
  page.on('request', (r) => requests.push({ type: r.resourceType(), url: r.url() }));
  const langFiles = (): string[] =>
    [...new Set(requests.map((r) => r.url).filter((u) => /\/assets\/xz-lang-/.test(u)).map((u) => u.split('/').pop()!))].sort();
  const onlyLangs = (...ids: string[]): boolean =>
    langFiles().length === ids.length && ids.every((id) => langFiles().some((f) => f.startsWith(`xz-lang-${id}-`)));

  await boot(page);
  await page.waitForTimeout(500);
  // Nothing from the editor, Shiki or any grammar is part of the boot graph.
  const bootReqs = requests
    .filter((r) => r.type === 'script' || r.type === 'fetch' || r.type === 'stylesheet')
    .map((r) => r.url);
  expect(bootReqs.filter((u) => /xz-(notepad|shiki|engine)|xz-lang-|onig\.wasm/.test(u))).toEqual([]);

  await importFiles(page, [
    textFile('app.py', 'def greet(name):\n    print("hi " + name)\n\nprint(greet("xz"))\n'),
    textFile('lib.rs', 'fn main() {\n    println!("hello");\n}\n'),
    textFile('mystery', '#!/usr/bin/env python3\nprint("from content")\n'),
  ]);
  await run(page, 'launch newtab notepad');
  await page.waitForSelector('#nt-files .tool-item');
  // The list knows languages from names/extensions straight from the smart file system.
  await expect(page.locator('#nt-files .tool-item', { hasText: 'app.py' }).locator('.nt-file-lang')).toHaveText('Python');
  await expect(page.locator('#nt-files .tool-item', { hasText: 'lib.rs' }).locator('.nt-file-lang')).toHaveText('Rust');

  await openNotepadFile(page, 'app.py');
  await expect(page.locator('#nt-state')).toHaveText('Saved');
  await expect(page.locator('#nt-lang')).toHaveText('Python');
  expect(await page.locator('#nt-text').inputValue()).toContain('def greet(name):');
  // Shiki tokens arrive asynchronously from the Oniguruma WASM engine.
  await page.waitForFunction(() => document.querySelectorAll('#nt-hl span').length > 3, undefined, { timeout: 15_000 });
  const colors = await page.evaluate(() => [...document.querySelectorAll('#nt-hl span')].map((s) => getComputedStyle(s).color));
  expect(colors.some((c) => c !== 'rgb(204, 204, 204)')).toBe(true);
  await expect.poll(() => onlyLangs('python')).toBe(true);
  expect(requests.some((r) => r.url.includes('/shiki/onig.wasm'))).toBe(true);
  // Only the needed grammar, not every grammar, was fetched.
  expect(langFiles().some((f) => /xz-lang-(javascript|typescript|rust|markdown)-/.test(f))).toBe(false);

  // Find, replace all and go to line on the small-file editor.
  await page.locator('#nt-text').click();
  await page.keyboard.press('Control+f');
  await expect(page.locator('#nt-findbar')).toBeVisible();
  await page.locator('#nt-find').fill('print');
  await expect(page.locator('#nt-find-count')).toHaveText('2 matches');
  await page.locator('#nt-replace').fill('emit');
  await page.locator('#nt-replace-all').click();
  await expect(page.locator('#nt-msg')).toHaveText('Replaced 2 occurrences.');
  await expect(page.locator('#nt-state')).toHaveText('Modified');
  expect(await page.locator('#nt-text').inputValue()).toBe('def greet(name):\n    emit("hi " + name)\n\nemit(greet("xz"))\n');
  await page.locator('#nt-goto').fill('4');
  await page.locator('#nt-goto-btn').click();
  await expect(page.locator('#nt-pos')).toHaveText(/^Ln 4, Col /);
  await expect(page.locator('#nt-findbar')).toBeHidden();

  // Ctrl+S saves, and the command line sees the saved file.
  await page.locator('#nt-text').click();
  await page.keyboard.press('Control+s');
  await expect(page.locator('#nt-msg')).toHaveText(/^Saved app\.py /);
  await expect(page.locator('#nt-state')).toHaveText('Saved');
  await cmdTab(page);
  expect(await runOut(page, 'type app.py')).toContain('emit(greet("xz"))');

  // Rust on demand: the Rust grammar is added and Python is not fetched again.
  await notepadTab(page);
  await openNotepadFile(page, 'lib.rs');
  await expect(page.locator('#nt-lang')).toHaveText('Rust');
  await page.waitForFunction(() => document.querySelectorAll('#nt-hl span').length > 3, undefined, { timeout: 15_000 });
  await expect.poll(() => onlyLangs('python', 'rust')).toBe(true);

  // A file with no useful extension is classified from its content (shebang).
  await openNotepadFile(page, 'mystery');
  await expect(page.locator('#nt-lang')).toHaveText('Python');
  expect(await page.locator('#nt-text').inputValue()).toContain('#!/usr/bin/env python3');
  await page.waitForFunction(() => document.querySelectorAll('#nt-hl span').length > 3, undefined, { timeout: 15_000 });
  await page.waitForTimeout(300);
  expect(onlyLangs('python', 'rust')).toBe(true);
});

test('a 24 MB file opens in the virtualised editor, scrolls, edits, saves and is searchable', async ({ page }) => {
  test.setTimeout(240_000);
  await boot(page);
  const line = 'const value_000000 = "abcdefghijklmnopqrstuvwxyz0123456789"; // filler line\n';
  const count = Math.floor((24 * 1024 * 1024) / line.length);
  const parts: string[] = [];
  for (let i = 0; i < count; i++) parts.push(line.replace('000000', String(i).padStart(6, '0')));
  const big = parts.join('');

  const imported = await importFiles(page, [{ name: 'big.ts', mimeType: 'text/plain', buffer: Buffer.from(big, 'utf8') }]);
  expect(imported).toContain('Imported 1 file');

  await run(page, 'launch newtab notepad');
  await openNotepadFile(page, 'big.ts');
  await page.waitForFunction(
    () => (document.querySelector('#tab-notepad') as HTMLElement | null)?.dataset.mode === 'large',
    undefined,
    { timeout: 60_000 },
  );
  await expect(page.locator('#nt-state')).toHaveText('Saved');
  await expect(page.locator('#nt-lang')).toHaveText('TypeScript');
  await expect(page.locator('#nt-pos')).toHaveText('Ln 1, Col 1');

  const info = await page.evaluate(() => {
    const view = document.getElementById('nt-large-view')!;
    const rows = document.getElementById('nt-large-rows')!;
    const proxy = document.getElementById('nt-text')!;
    return {
      rowCount: rows.querySelectorAll('.nt-row').length,
      firstRow: rows.querySelector('.nt-row')?.textContent ?? '',
      sizerHeight: parseFloat((document.getElementById('nt-large-sizer') as HTMLElement).style.height),
      proxyOpacity: getComputedStyle(proxy).opacity,
      proxyWidth: proxy.getBoundingClientRect().width,
      gutter: [...document.querySelectorAll('#nt-gutter .nt-ln')].slice(0, 3).map((e) => e.textContent),
      viewHeight: view.clientHeight,
    };
  });
  expect(info.rowCount).toBeGreaterThan(10);
  expect(info.rowCount).toBeLessThan(150);
  expect(info.firstRow).toBe('const value_000000 = "abcdefghijklmnopqrstuvwxyz0123456789"; // filler line');
  expect(info.sizerHeight).toBeGreaterThan(1_000_000);
  expect(info.proxyOpacity).toBe('0');
  expect(info.proxyWidth).toBeLessThanOrEqual(2);
  expect(info.gutter).toEqual(['1', '2', '3']);
  expect(info.viewHeight).toBeGreaterThan(400);

  // Syntax highlighting works on the virtualised window.
  await page.waitForFunction(() => document.querySelectorAll('#nt-large-rows .nt-row span').length > 0, undefined, { timeout: 15_000 });

  // Jumping far down virtualises: only a window of rows exists in the DOM.
  await page.evaluate(() => {
    const v = document.getElementById('nt-large-view')!;
    v.scrollTop = 2_000_000;
    v.dispatchEvent(new Event('scroll'));
  });
  await page.waitForFunction(
    () => {
      const row = document.querySelector('#nt-large-rows .nt-row')?.textContent ?? '';
      return row.includes('value_') && !row.includes('value_000000');
    },
    undefined,
    { timeout: 15_000 },
  );
  expect(await page.locator('#nt-large-rows .nt-row').count()).toBeLessThan(150);
  await page.evaluate(() => {
    const v = document.getElementById('nt-large-view')!;
    v.scrollTop = 0;
    v.dispatchEvent(new Event('scroll'));
  });
  await page.waitForFunction(
    () => (document.querySelector('#nt-large-rows .nt-row')?.textContent ?? '').includes('value_000000'),
    undefined,
    { timeout: 15_000 },
  );

  // Click, jump to the end, type, and save.
  await page.locator('#nt-large-view').click({ position: { x: 120, y: 40 } });
  await page.keyboard.press('Control+End');
  await page.keyboard.type('\nconst TAIL_MARKER = "xz-last-line";\n');
  await expect(page.locator('#nt-state')).toHaveText('Modified');
  await page.waitForFunction(
    () => [...document.querySelectorAll('#nt-large-rows .nt-row')].some((r) => (r.textContent ?? '').includes('TAIL_MARKER')),
    undefined,
    { timeout: 15_000 },
  );
  await page.keyboard.press('Control+s');
  await expect(page.locator('#nt-msg')).toHaveText(/^Saved big\.ts /, { timeout: 60_000 });
  await expect(page.locator('#nt-state')).toHaveText('Saved');

  // The saved 24 MB content is visible to commands without dumping it all.
  await cmdTab(page);
  await run(page, 'tail big.ts 3');
  expect(await bufferText(page)).toContain('const TAIL_MARKER = "xz-last-line";');

  // Find jumps to the new last line in the large-file editor.
  await notepadTab(page);
  await page.locator('#nt-large-view').click({ position: { x: 120, y: 40 } });
  await page.keyboard.press('Control+f');
  await page.locator('#nt-find').fill('TAIL_MARKER');
  await expect(page.locator('#nt-find-count')).toHaveText('1 match');
  await page.locator('#nt-find-next').click();
  await expect(page.locator('#nt-pos')).toHaveText(new RegExp(`^Ln ${count + 2}, Col 18$`));
  await page.locator('#nt-find-close').click();
  await expect(page.locator('#nt-findbar')).toBeHidden();
});

test('Shiki highlighting keeps working offline after the grammar was loaded once online', async ({ page, context }) => {
  test.setTimeout(180_000);
  await boot(page);
  await importFiles(page, [textFile('offline.py', 'def hello():\n    print("offline")\n')]);
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null, undefined, { timeout: 30_000 });

  // Reload under the active service worker so module fetches are cached at runtime.
  await page.reload();
  await page.waitForFunction(() => window.__xzvac?.ready?.() === true, undefined, { timeout: 45_000 });
  await waitIdle(page);
  await run(page, 'launch newtab notepad');
  await openNotepadFile(page, 'offline.py');
  await expect(page.locator('#nt-lang')).toHaveText('Python');
  await page.waitForFunction(() => document.querySelectorAll('#nt-hl span').length > 3, undefined, { timeout: 15_000 });
  await page.waitForTimeout(500);

  await context.setOffline(true);
  await page.reload();
  await page.waitForFunction(() => window.__xzvac?.ready?.() === true, undefined, { timeout: 45_000 });
  await waitIdle(page);
  expect(await page.evaluate(() => self.crossOriginIsolated)).toBe(true);

  await run(page, 'launch newtab notepad');
  await openNotepadFile(page, 'offline.py');
  await expect(page.locator('#nt-lang')).toHaveText('Python');
  await page.waitForFunction(() => document.querySelectorAll('#nt-hl span').length > 3, undefined, { timeout: 15_000 });
  const colored = await page.evaluate(() => [...document.querySelectorAll('#nt-hl span')].some((s) => getComputedStyle(s).color !== 'rgb(204, 204, 204)'));
  expect(colored).toBe(true);
  await context.setOffline(false);
});
