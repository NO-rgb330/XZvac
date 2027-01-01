import { expect, test, type Page } from '@playwright/test';
import { boot, bufferText, importFiles, runOut, startCommand, textFile, waitIdle, wavFile } from './helpers';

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

test('Summariser partial checkpoints, restore one file and restore whole partial scope', async ({ page }) => {
  test.setTimeout(240_000);
  await boot(page);
  await importFiles(page, [textFile('a.txt', 'one\n'), textFile('b.txt', 'two\n')]);
  await runOut(page, 'commit -m "base"', 60_000);
  await editOverlay(page, 'a.txt', 'ONE\n');
  await editOverlay(page, 'b.txt', 'TWO\n');

  await runOut(page, 'launch newtab summariser', 60_000);
  await expect(page.locator('#tab-summariser')).toBeVisible();
  await expect(page.locator('#sm-scope option[value="a.txt"]')).toHaveCount(1);
  await page.selectOption('#sm-scope', 'a.txt');
  await page.locator('#sm-message').fill('partial a');
  await page.click('#sm-save');
  await expect(page.locator('#sm-msg')).toContainText('Partial checkpoint (a.txt)');
  await expect(page.locator('#sm-snaps')).toContainText('partial: a.txt');
  await page.click('#tab-btn-cmd');
  const log = await runOut(page, 'log --commits');
  expect(log).toContain('partial a');
  expect(log).toMatch(/1 file\s+partial a/);

  // Edit both again, then restore only the partial checkpoint (only a.txt).
  await page.click('#tab-btn-cmd');
  await editOverlay(page, 'a.txt', 'AAA\n');
  await editOverlay(page, 'b.txt', 'BBB\n');
  await runOut(page, 'launch newtab summariser', 60_000);
  await page.locator('#sm-restore-target').fill('');
  const restores = page.locator('.sm-restore-btn');
  await expect(restores).toHaveCount(2);
  await restores.nth(0).click(); // newest = partial a
  await expect(page.locator('#sm-msg')).toContainText('Restored a.txt from checkpoint');
  await expect(page.locator('#sm-msg')).toContainText('1 file written, 0 removed');
  await page.click('#tab-btn-cmd');
  expect(await runOut(page, 'type a.txt')).toContain('ONE');
  expect(await runOut(page, 'type b.txt')).toContain('BBB');

  // Restore only b.txt from the older full base checkpoint; a.txt stays at ONE.
  await runOut(page, 'launch newtab summariser', 60_000);
  await page.locator('#sm-restore-target').fill('b.txt');
  await page.locator('.sm-restore-btn').nth(1).click();
  await expect(page.locator('#sm-msg')).toContainText("Restored 'b.txt' from checkpoint");
  await page.click('#tab-btn-cmd');
  expect(await runOut(page, 'type b.txt')).toContain('two');
  expect(await runOut(page, 'type a.txt')).toContain('ONE');
});

test('Context Prompt Builder reverts one hunk and undoes it', async ({ page }) => {
  test.setTimeout(180_000);
  await boot(page);
  await importFiles(page, [textFile('note.txt', 'one\ntwo\nthree\n')]);
  await runOut(page, 'commit -m "base"', 60_000);
  await editOverlay(page, 'note.txt', 'one\nTWO\nthree\n');
  await runOut(page, 'prompt note.txt', 60_000);
  await page.waitForSelector('#xz-drawer', { state: 'visible', timeout: 20_000 });
  await page.waitForFunction(() => (document.getElementById('xz-prompt') as HTMLTextAreaElement).value.includes('+TWO'), undefined, { timeout: 20_000 });
  const revert = page.locator('#xz-diff-scroll .xz-revert');
  await expect(revert).toHaveCount(1);
  await revert.click();
  await expect(page.locator('#xz-status')).toContainText('Reverted hunk 1 of note.txt');
  await expect(page.locator('#xz-undo-revert')).toBeVisible();
  await expect(page.locator('#xz-diff-scroll .xz-revert')).toHaveCount(0);
  await page.click('#xz-undo-revert');
  await expect(page.locator('#xz-status')).toContainText('Undid the revert of note.txt');
  await expect(page.locator('#xz-diff-scroll .xz-revert')).toHaveCount(1);
  await page.click('#xz-close');
  await page.waitForSelector('#xz-drawer', { state: 'detached', timeout: 10_000 });
  expect(await runOut(page, 'type note.txt')).toContain('TWO');
});

test('Context Prompt Builder reverts a hunk into the unsaved IDE buffer with undo', async ({ page }) => {
  test.setTimeout(180_000);
  await boot(page);
  await importFiles(page, [textFile('notes.txt', 'alpha\nbeta\n')]);
  await runOut(page, 'commit -m "base"', 60_000);
  await runOut(page, 'launch newtab notepad', 60_000);
  await expect(page.locator('#tab-notepad')).toBeVisible();
  await page.locator('#nt-files .tool-item', { hasText: 'notes.txt' }).click();
  await expect(page.locator('#nt-name')).toHaveValue('notes.txt');
  await page.locator('#nt-text').click();
  await page.keyboard.press('Control+a');
  await page.keyboard.type('alpha\nBETA\n', { delay: 1 });
  await expect(page.locator('#nt-text')).toHaveValue('alpha\nBETA\n');
  await page.click('#tab-add');
  await page.click('#tab-menu button[data-tab="summariser"]');
  await expect(page.locator('#tab-summariser')).toBeVisible();
  await page.click('#sm-prompt');
  await page.waitForSelector('#xz-drawer', { state: 'visible', timeout: 20_000 });
  await expect(page.locator('#xz-target')).toHaveValue('buffer');
  await expect(page.locator('#xz-diff-scroll .xz-revert')).toHaveCount(1);
  await page.locator('#xz-diff-scroll .xz-revert').click();
  await expect(page.locator('#xz-status')).toContainText('in the IDE buffer');
  await expect(page.locator('#nt-text')).toHaveValue('alpha\nbeta\n');
  await page.click('#xz-undo-revert');
  await expect(page.locator('#xz-status')).toContainText('in the IDE buffer');
  await expect(page.locator('#nt-text')).toHaveValue('alpha\nBETA\n');
});

test('verify --deep hashes every referenced blob and checks snapshot consistency', async ({ page }) => {
  test.setTimeout(180_000);
  await boot(page);
  await importFiles(page, [textFile('keep.txt', 'keep me\n')]);
  await runOut(page, 'commit -m "snap"', 60_000);
  const deep = await runOut(page, 'verify --deep', 120_000);
  expect(deep).toContain('All blob hashes');
  expect(deep).toContain('hashed byte-for-byte');
  expect(deep).toContain('all referenced blobs present and consistent');
  expect(deep).not.toContain('[FAIL]');
});

test('BIOS command filter, alias export and alias import work', async ({ page }) => {
  test.setTimeout(180_000);
  await boot(page);
  await page.keyboard.type('bios', { delay: 1 });
  await page.keyboard.press('Enter');
  await page.waitForSelector('#bios-full', { state: 'visible', timeout: 15_000 });
  await page.waitForFunction(() => document.getElementById('bios-full')?.innerText.includes('XZvac BIOS SETUP UTILITY') === true);
  const bio = (): Promise<string> => page.locator('#bios-full').innerText();
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => document.getElementById('bios-full')?.innerText.includes('User aliases') === true);
  await page.keyboard.press('n');
  await page.waitForFunction(() => document.getElementById('bios-full')?.innerText.includes('New alias: name') === true);
  await page.keyboard.type('hi');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.getElementById('bios-full')?.innerText.includes("Command for alias 'hi'") === true);
  await page.keyboard.type('echo hello');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.getElementById('bios-full')?.innerText.includes("Alias 'hi' saved") === true);

  const dlPromise = page.waitForEvent('download', { timeout: 10_000 });
  await page.keyboard.press('e');
  const dl = await dlPromise;
  expect(dl.suggestedFilename()).toBe('xzvac-bios-lists.json');
  const path = await dl.path();
  expect(path).toBeTruthy();
  const { readFileSync } = await import('node:fs');
  const exported = JSON.parse(readFileSync(path!, 'utf8'));
  expect(exported.format).toBe('xzvac-bios-lists');
  expect(exported.aliases.hi).toBe('echo hello');

  const fcPromise = page.waitForEvent('filechooser', { timeout: 10_000 });
  await page.keyboard.press('i');
  const fc = await fcPromise;
  await fc.setFiles({
    name: 'lists.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ format: 'xzvac-bios-lists', version: 1, aliases: { hi2: 'echo imported' }, disabled: ['title'] })),
  });
  await page.waitForFunction(() => document.getElementById('bios-full')?.innerText.includes('Imported 1 new'), undefined, { timeout: 10_000 });
  expect(await bio()).toContain('disabled');

  await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => document.getElementById('bios-full')?.innerText.includes('Commands:') === true);
  await page.keyboard.press('/');
  await page.waitForFunction(() => document.getElementById('bios-full')?.innerText.includes('Filter commands') === true);
  await page.keyboard.type('hash');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.getElementById('bios-full')?.innerText.includes('[filter: hash]') === true);
  expect(await bio()).toContain('hash');
  await page.keyboard.press('Escape');
  await page.waitForSelector('#bios-full', { state: 'hidden', timeout: 10_000 });
  await page.waitForFunction(() => window.__xzvac?.busy?.() === false);
  expect(await runOut(page, 'hi2')).toContain('imported');
});

test('Notepad overlay keeps multiple document tabs and saves a new tab', async ({ page }) => {
  test.setTimeout(180_000);
  await boot(page);
  await importFiles(page, [textFile('notes.txt', 'alpha\n'), textFile('other.txt', 'beta\n')]);
  await startCommand(page, 'notepad notes.txt');
  await expect(page.locator('#notepad')).toBeVisible();
  await expect(page.locator('#np-tabs .np-tab')).toHaveCount(1);

  await page.click('#np-tabs .np-tab-add');
  await expect(page.locator('#np-tabs .np-tab')).toHaveCount(2);
  await page.locator('#np-text').click();
  await page.keyboard.type('draft body\n', { delay: 1 });

  await page.click('#np-tabs .np-tab-open');
  await expect(page.locator('#np-ask')).toBeVisible();
  await page.locator('#np-ask-input').fill('other.txt');
  await page.locator('#np-ask-a').click();
  await expect(page.locator('#np-tabs .np-tab')).toHaveCount(3);
  await expect(page.locator('#np-text')).toHaveValue('beta\n');

  // Switch back to the unsaved tab; its text is preserved.
  await page.locator('#np-tabs .np-tab-main', { hasText: 'Untitled' }).click();
  await expect(page.locator('#np-text')).toHaveValue('draft body\n');

  // Save the new tab as a file in XZvac; the overlay stays open.
  await page.keyboard.press('Control+s');
  await expect(page.locator('#np-ask')).toBeVisible();
  await page.locator('#np-ask-input').fill('saved.txt');
  await page.locator('#np-ask-a').click();
  await expect(page.locator('#np-tabs')).toContainText('saved.txt');
  await expect(page.locator('#notepad')).toBeVisible();

  // Close all three tabs, then confirm the file reached the VFS.
  for (let i = 0; i < 3; i++) {
    if (await page.locator('#notepad').isVisible()) await page.click('#np-close');
  }
  await expect(page.locator('#notepad')).toBeHidden();
  expect(await runOut(page, 'type saved.txt')).toContain('draft body');
});

test('Media player imports and exports playlist files', async ({ page }) => {
  test.setTimeout(180_000);
  await boot(page);
  await importFiles(page, [wavFile('tone.wav', 0.1)]);
  await runOut(page, 'launch newtab media player', 60_000);
  await expect(page.locator('#tab-media')).toBeVisible();
  await page.locator('#mp-import-file').setInputFiles({
    name: 'road.m3u',
    mimeType: 'audio/x-mpegurl',
    buffer: Buffer.from('#EXTM3U\n#PLAYLIST:Road\ntone.wav\nmissing.mp3\n'),
  });
  await expect(page.locator('#mp-status')).toContainText("Imported 'Road'");
  await expect(page.locator('#mp-status')).toContainText('1 not in your library');
  await expect(page.locator('#mp-sets')).toContainText('Playlist - Road (1)');

  const dlSet = page.waitForEvent('download', { timeout: 10_000 });
  await page.click('#mp-export-pl');
  const setDl = await dlSet;
  expect(setDl.suggestedFilename()).toBe('xzvac-playlists.json');
  const { readFileSync } = await import('node:fs');
  const setPath = await setDl.path();
  const setsJson = JSON.parse(readFileSync(setPath!, 'utf8'));
  expect(setsJson.format).toBe('xzvac-media-sets');
  expect(setsJson.sets[0]).toMatchObject({ name: 'Road', kind: 'playlist' });
  expect(setsJson.sets[0].paths).toEqual(['/home/user/tone.wav']);

  await page.locator('#mp-files .mp-add').first().click();
  await expect(page.locator('#mp-queue-count')).toHaveText('1');
  const dlM3u = page.waitForEvent('download', { timeout: 10_000 });
  await page.click('#mp-export-m3u');
  const m3uDl = await dlM3u;
  expect(m3uDl.suggestedFilename()).toBe('xzvac-queue.m3u');
  const m3uPath = await m3uDl.path();
  const m3u = readFileSync(m3uPath!, 'utf8');
  expect(m3u).toContain('#EXTM3U');
  expect(m3u).toContain('#EXTINF:-1,tone.wav');
  expect(m3u).toContain('/home/user/tone.wav');
});

test('offline asset freshness badge appears after boot', async ({ page }) => {
  test.setTimeout(90_000);
  await boot(page);
  await expect(page.locator('#offline-badge')).toBeVisible({ timeout: 25_000 });
  await expect(page.locator('#offline-badge')).toContainText('Offline:');
});
