import { expect, test } from '@playwright/test';
import { boot, run } from './helpers';

test('IDE QoL: inline preview, breadcrumb, multi-select copy/move/delete, undo/redo and drag-drop move', async ({ page }) => {
  test.setTimeout(240_000);
  page.on('dialog', (d) => void d.accept());
  await boot(page);
  await run(page, 'launch newtab ide');
  await page.click('#gh-new-repo');
  await page.fill('#gh-dlg-name', 'qol');
  await page.check('#gh-dlg-readme');
  await page.click('#gh-modal-ok');
  await expect(page.locator('#gh-repo-name')).toHaveText('qol');

  // Breadcrumb segments: src / nested.
  await page.click('#gh-new-folder');
  await page.fill('#gh-dlg-name', 'src');
  await page.click('#gh-modal-ok');
  await expect(page.locator('#gh-modal')).toBeHidden();
  await page.click('#gh-new-folder');
  await page.fill('#gh-dlg-name', 'nested');
  await page.click('#gh-modal-ok');
  await expect(page.locator('#gh-modal')).toBeHidden();
  await expect(page.locator('#gh-tree-crumbs .gh-crumb-seg')).toHaveText(['src', 'nested']);
  await page.locator('#gh-tree-crumbs .gh-crumb-seg', { hasText: 'src' }).click();
  await expect(page.locator('#gh-tree-crumbs .gh-crumb-seg')).toHaveText(['src']);
  await page.click('#gh-tree-path');
  await expect(page.locator('#gh-tree-crumbs .gh-crumb-seg')).toHaveCount(0);

  // Inline preview updates from the editor buffer.
  await page.click('#nt-new');
  await page.locator('#nt-name').fill('a.txt');
  await page.locator('#nt-text').click();
  await page.keyboard.type('hello from preview\n', { delay: 1 });
  await page.click('#nt-save');
  await expect(page.locator('#nt-msg')).toContainText('Saved a.txt');
  await page.click('#nt-preview-toggle');
  await expect(page.locator('#gh-preview')).toBeVisible();
  await expect(page.locator('#gh-preview-body')).toContainText('hello from preview');
  await expect(page.locator('#gh-preview-meta')).toContainText('Plain text');
  await page.locator('#nt-text').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('second line\n', { delay: 1 });
  await expect(page.locator('#gh-preview-body')).toContainText('second line');
  await page.click('#nt-preview-toggle');
  await expect(page.locator('#gh-preview')).toBeHidden();
  await page.click('#nt-save');
  await expect(page.locator('#nt-msg')).toContainText('Saved a.txt');

  await page.click('#nt-new');
  await page.locator('#nt-name').fill('b.txt');
  await page.locator('#nt-text').click();
  await page.keyboard.type('bee\n', { delay: 1 });
  await page.click('#nt-save');
  await expect(page.locator('#nt-msg')).toContainText('Saved b.txt');

  // Multi-select two files with Ctrl+click, copy and paste into the same folder.
  await page.locator('#nt-files .tool-item[title="a.txt"]').click();
  await page.locator('#nt-files .tool-item[title="b.txt"]').click({ modifiers: ['Control'] });
  await expect(page.locator('#nt-files .tool-item.active')).toHaveCount(2);
  await page.click('#gh-copy');
  await expect(page.locator('#nt-msg')).toContainText('Copied 2 items to the IDE clipboard');
  await page.click('#gh-paste');
  await expect(page.locator('#nt-msg')).toContainText("Copied 2 items to '/'");
  await expect(page.locator('#nt-files .tool-item[title="a copy.txt"]')).toBeVisible();
  await expect(page.locator('#nt-files .tool-item[title="b copy.txt"]')).toBeVisible();

  // Undo / redo the batch copy.
  await page.click('#gh-undo');
  await expect(page.locator('#nt-msg')).toContainText('Undid: Copy 2 items.');
  await expect(page.locator('#nt-files .tool-item[title="a copy.txt"]')).toHaveCount(0);
  await page.click('#gh-redo');
  await expect(page.locator('#nt-msg')).toContainText('Redid: Copy 2 items.');
  await expect(page.locator('#nt-files .tool-item[title="a copy.txt"]')).toBeVisible();
  await page.click('#gh-undo');
  await expect(page.locator('#nt-files .tool-item[title="a copy.txt"]')).toHaveCount(0);

  // Move two selected files into src, then undo/redo the move.
  await page.locator('#nt-files .tool-item[title="a.txt"]').click();
  await page.locator('#nt-files .tool-item[title="b.txt"]').click({ modifiers: ['Control'] });
  await page.click('#gh-move');
  await page.fill('#gh-dlg-dest', 'src');
  await page.click('#gh-modal-ok');
  await expect(page.locator('#gh-modal')).toBeHidden();
  await expect(page.locator('#nt-msg')).toContainText("Moved 2 items to 'src'");
  await expect(page.locator('#nt-files .tool-item[title="src/a.txt"]')).toBeVisible();
  await expect(page.locator('#nt-files .tool-item[title="src/b.txt"]')).toBeVisible();
  await expect(page.locator('#nt-files .tool-item[title="a.txt"]')).toHaveCount(0);
  await page.click('#gh-undo');
  await expect(page.locator('#nt-msg')).toContainText('Undid: Move 2 items.');
  await expect(page.locator('#nt-files .tool-item[title="a.txt"]')).toBeVisible();
  await page.click('#gh-redo');
  await expect(page.locator('#nt-msg')).toContainText('Redid: Move 2 items.');
  await expect(page.locator('#nt-files .tool-item[title="src/a.txt"]')).toBeVisible();
  await page.click('#gh-undo');
  await expect(page.locator('#nt-files .tool-item[title="a.txt"]')).toBeVisible();

  // Multi-select delete, then undo restores both files.
  await page.locator('#nt-files .tool-item[title="a.txt"]').click();
  await page.locator('#nt-files .tool-item[title="b.txt"]').click({ modifiers: ['Control'] });
  await page.click('#gh-delete');
  await expect(page.locator('#nt-msg')).toContainText('Deleted 2 items.');
  await expect(page.locator('#nt-files .tool-item[title="a.txt"]')).toHaveCount(0);
  await page.click('#gh-undo');
  await expect(page.locator('#nt-msg')).toContainText('Undid: Delete 2 items.');
  await expect(page.locator('#nt-files .tool-item[title="a.txt"]')).toBeVisible();

  // Drag-and-drop a file onto the src folder row.
  await page.evaluate(() => {
    const row = document.querySelector('#nt-files .tool-item[title="a.txt"]') as HTMLElement;
    const folder = [...document.querySelectorAll('#nt-files .gh-dir')].find((e) => (e as HTMLElement).title === 'src') as HTMLElement;
    const dt = new DataTransfer();
    row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
    folder.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
    folder.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    row.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
  });
  await expect(page.locator('#nt-msg')).toContainText("Moved 'a.txt' to 'src/a.txt'");
  await expect(page.locator('#nt-files .tool-item[title="src/a.txt"]')).toBeVisible();
});

test('IDE file tree virtualises hundreds of rows, scrolls to the end and filters hidden files', async ({ page }) => {
  test.setTimeout(180_000);
  await boot(page);
  await run(page, 'md repos/many');
  const names = Array.from({ length: 120 }, (_, i) => `repos/many/f${String(i).padStart(3, '0')}.txt`);
  await run(page, `new ${names.join(' ')}`, 120_000);
  await run(page, 'launch newtab ide');
  await expect(page.locator('#gh-repo-list')).toContainText('many');
  await page.locator('#gh-repo-list .gh-repo-item', { hasText: 'many' }).click();
  await expect(page.locator('#gh-repo-name')).toHaveText('many');
  await expect(page.locator('#nt-files .tool-item[title="f000.txt"]')).toBeVisible();
  const count = await page.locator('#nt-files .gh-tree-row').count();
  expect(count).toBeGreaterThan(5);
  expect(count).toBeLessThan(90);
  expect(await page.locator('#nt-files .tool-item[title="f119.txt"]').count()).toBe(0);

  await page.evaluate(() => {
    const el = document.getElementById('nt-files')!;
    el.scrollTop = el.scrollHeight;
    el.dispatchEvent(new Event('scroll'));
  });
  await expect(page.locator('#nt-files .tool-item[title="f119.txt"]')).toBeVisible();
  expect(await page.locator('#nt-files .gh-tree-row').count()).toBeLessThan(90);

  await page.fill('#gh-file-filter', 'f060');
  await expect(page.locator('#nt-files .tool-item[title="f060.txt"]')).toHaveCount(1);
  await expect(page.locator('#nt-files .tool-item[title="f060.txt"]')).toBeVisible();
  await page.press('#gh-file-filter', 'Escape');
  await expect(page.locator('#nt-files .tool-item[title="f000.txt"]')).toHaveCount(1);
});
