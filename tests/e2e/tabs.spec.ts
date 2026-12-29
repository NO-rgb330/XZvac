import { expect, test } from '@playwright/test';
import {
  boot,
  bufferText,
  importFiles,
  makeImage,
  run,
  runOut,
  textFile,
  wavFile,
} from './helpers';

test('tab strip: + dropdown adds Notepad, Media player and Summariser; the command tab cannot be closed', async ({ page }) => {
  test.setTimeout(120_000);
  await boot(page);
  await expect(page.locator('#tab-btn-cmd')).toHaveClass(/active/);
  expect(await page.evaluate(() => window.__xzvac!.tabs())).toEqual(['cmd']);
  // The command line tab has no close button and the workspace takes the whole tab.
  await expect(page.locator('#tab-btn-cmd .tab-x')).toHaveCount(0);
  const cmdBox = await page.locator('#tab-cmd').boundingBox();
  expect(cmdBox!.width).toBeGreaterThan(1200);
  expect(cmdBox!.height).toBeGreaterThan(700);

  // The + button opens a small dropdown with exactly the three addable tabs.
  await page.click('#tab-add');
  await expect(page.locator('#tab-menu')).toBeVisible();
  await expect(page.locator('#tab-menu button')).toHaveCount(3);
  await expect(page.locator('#tab-menu')).toContainText('Notepad');
  await expect(page.locator('#tab-menu')).toContainText('Media player');
  await expect(page.locator('#tab-menu')).toContainText('Summariser');
  await page.keyboard.press('Escape');
  await expect(page.locator('#tab-menu')).toBeHidden();

  // Add Notepad from the dropdown.
  await page.click('#tab-add');
  await page.click('#tab-menu button[data-tab="notepad"]');
  await expect(page.locator('#tab-menu')).toBeHidden();
  await expect(page.locator('#tab-notepad')).toBeVisible();
  await expect(page.locator('#tab-cmd')).toBeHidden();
  expect(await page.evaluate(() => window.__xzvac!.activeTab())).toBe('notepad');
  expect(await page.evaluate(() => window.__xzvac!.tabs())).toEqual(['cmd', 'notepad']);
  await expect(page.locator('.tab[data-tab="notepad"]')).toHaveClass(/active/);

  // Back to the command line: it takes the whole area again and accepts input.
  await page.click('#tab-btn-cmd');
  await expect(page.locator('#tab-cmd')).toBeVisible();
  await expect(page.locator('#tab-notepad')).toBeHidden();
  await run(page, 'echo back at the prompt');
  expect(await bufferText(page)).toContain('back at the prompt');

  // Add the other two tabs from the dropdown.
  await page.click('#tab-add');
  await page.click('#tab-menu button[data-tab="media"]');
  await expect(page.locator('#tab-media')).toBeVisible();
  await page.click('#tab-add');
  await page.click('#tab-menu button[data-tab="summariser"]');
  await expect(page.locator('#tab-summariser')).toBeVisible();
  expect(await page.evaluate(() => window.__xzvac!.tabs())).toEqual(['cmd', 'notepad', 'media', 'summariser']);

  // Choosing an already-open tool switches to its tab instead of duplicating it.
  await page.click('#tab-add');
  await page.click('#tab-menu button[data-tab="media"]');
  await expect(page.locator('#tab-media')).toBeVisible();
  expect(await page.evaluate(() => window.__xzvac!.tabs())).toEqual(['cmd', 'notepad', 'media', 'summariser']);

  // Close the active summariser tab with its own x; a remaining tab becomes active.
  await page.click('.tab[data-tab="summariser"] .tab-x');
  await expect(page.locator('#tab-summariser')).toBeHidden();
  expect(await page.evaluate(() => window.__xzvac!.tabs())).toEqual(['cmd', 'notepad', 'media']);
  expect(await page.evaluate(() => window.__xzvac!.activeTab())).toBe('media');

  // Close the rest; the command line tab is what remains and it was never closable.
  await page.click('.tab[data-tab="media"] .tab-x');
  await expect(page.locator('#tab-notepad')).toBeVisible();
  await page.click('.tab[data-tab="notepad"] .tab-x');
  await expect(page.locator('#tab-cmd')).toBeVisible();
  await expect(page.locator('#tab-btn-cmd')).toHaveClass(/active/);
  expect(await page.evaluate(() => window.__xzvac!.tabs())).toEqual(['cmd']);
});

test('launch newtab opens tools from the command line; bad names are explained', async ({ page }) => {
  test.setTimeout(120_000);
  await boot(page);

  await run(page, 'launch newtab media player');
  expect(await page.evaluate(() => window.__xzvac!.activeTab())).toBe('media');
  expect(await page.evaluate(() => window.__xzvac!.tabs())).toEqual(['cmd', 'media']);
  await expect(page.locator('#tab-media')).toBeVisible();
  await page.click('#tab-btn-cmd');
  await expect(page.locator('#tab-cmd')).toBeVisible();
  expect(await bufferText(page)).toContain('Opened Media player in a new tab.');

  await run(page, 'launch newtab notepad');
  expect(await page.evaluate(() => window.__xzvac!.activeTab())).toBe('notepad');
  expect(await page.evaluate(() => window.__xzvac!.tabs())).toEqual(['cmd', 'media', 'notepad']);
  await expect(page.locator('#tab-notepad')).toBeVisible();
  await page.click('#tab-btn-cmd');

  await run(page, 'launch newtab summariser');
  expect(await page.evaluate(() => window.__xzvac!.activeTab())).toBe('summariser');
  await page.click('#tab-btn-cmd');

  // Launching an already open tool just brings it to the front.
  await run(page, 'launch newtab media player');
  await page.click('#tab-btn-cmd');
  expect(await bufferText(page)).toContain('Switched to the Media player tab.');
  expect(await page.evaluate(() => window.__xzvac!.tabs())).toEqual(['cmd', 'media', 'notepad', 'summariser']);

  await run(page, 'launch newtab calculator');
  expect(await bufferText(page)).toContain("I can open notepad, media player or summariser in a new tab, not 'calculator'.");
  await run(page, 'launch');
  expect(await bufferText(page)).toContain('Use: launch newtab <notepad | media player | summariser>');
  expect(await page.evaluate(() => window.__xzvac!.tabs())).toEqual(['cmd', 'media', 'notepad', 'summariser']);

  // The short help lists the command.
  const help = await runOut(page, 'help');
  expect(help).toContain('launch');
});

test('Notepad tab opens, edits and saves files, creates new ones, and guards unsaved changes', async ({ page }) => {
  test.setTimeout(150_000);
  await boot(page);
  await importFiles(page, [textFile('notes.txt', 'alpha\nbeta\n'), textFile('todo.md', '# list\n')]);
  await run(page, 'launch newtab notepad');
  await expect(page.locator('#tab-notepad')).toBeVisible();

  await expect(page.locator('#nt-files .tool-item')).toHaveCount(2);
  await expect(page.locator('#nt-files')).toContainText('notes.txt');
  await expect(page.locator('#nt-files')).toContainText('todo.md');

  // Open notes.txt from the sidebar.
  await page.locator('#nt-files .tool-item', { hasText: 'notes.txt' }).click();
  await expect(page.locator('#nt-text')).toHaveValue('alpha\nbeta\n');
  await expect(page.locator('#nt-name')).toHaveValue('notes.txt');
  await expect(page.locator('#nt-state')).toHaveText('Saved');

  // Edit, see Modified, save with Ctrl+S.
  await page.locator('#nt-text').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('gamma\n', { delay: 5 });
  await expect(page.locator('#nt-state')).toHaveText('Modified');
  await page.keyboard.press('Control+s');
  await expect(page.locator('#nt-msg')).toContainText('Saved notes.txt');
  await expect(page.locator('#nt-state')).toHaveText('Saved');

  // The command line sees the saved content.
  await page.click('#tab-btn-cmd');
  const out = await runOut(page, 'type notes.txt');
  expect(out).toContain('gamma');
  expect(out).toContain('beta');

  // Create a new file in the tab.
  await page.click('.tab[data-tab="notepad"] .tab-main');
  await page.click('#nt-new');
  await expect(page.locator('#nt-state')).toHaveText('New file');
  await page.locator('#nt-name').fill('from-tab.txt');
  await page.locator('#nt-text').click();
  await page.keyboard.type('written in the notepad tab\n', { delay: 3 });
  await page.click('#nt-save');
  await expect(page.locator('#nt-msg')).toContainText('Saved from-tab.txt');
  await expect(page.locator('#nt-state')).toHaveText('Saved');
  await expect(page.locator('#nt-files')).toContainText('from-tab.txt');

  // A second new file with the same name is refused honestly.
  await page.click('#nt-new');
  await page.locator('#nt-name').fill('from-tab.txt');
  await page.locator('#nt-text').click();
  await page.keyboard.type('x', { delay: 3 });
  await page.click('#nt-save');
  await expect(page.locator('#nt-msg')).toContainText("A file called 'from-tab.txt' already exists.");

  // Closing with unsaved changes asks first; Cancel keeps the tab and the text.
  page.once('dialog', (d) => void d.dismiss());
  await page.click('.tab[data-tab="notepad"] .tab-x');
  await expect(page.locator('#tab-notepad')).toBeVisible();
  await expect(page.locator('#nt-text')).toHaveValue('x');

  // Accepting discards and returns to the command line.
  page.once('dialog', (d) => void d.accept());
  await page.click('.tab[data-tab="notepad"] .tab-x');
  await expect(page.locator('#tab-notepad')).toBeHidden();
  expect(await page.evaluate(() => window.__xzvac!.activeTab())).toBe('cmd');
  const out2 = await runOut(page, 'type from-tab.txt');
  expect(out2).toContain('written in the notepad tab');
});

test('Media player tab lists audio, video and images, plays audio from the vault and resets on close', async ({ page, context }) => {
  test.setTimeout(150_000);
  await boot(page);
  const wav = wavFile('tone.wav');
  const png = await makeImage(context, 'cover.png', 200, 150, 'image/png');
  await importFiles(page, [wav, png.payload, textFile('notes.txt', 'not media\n')]);
  await run(page, 'launch newtab media player');
  await expect(page.locator('#tab-media')).toBeVisible();

  await expect(page.locator('#mp-files .tool-item')).toHaveCount(2);
  await expect(page.locator('#mp-files')).toContainText('tone.wav');
  await expect(page.locator('#mp-files')).toContainText('cover.png');
  await expect(page.locator('#mp-files')).not.toContainText('notes.txt');

  // Play the WAV: an audio element fed from a blob URL.
  await page.locator('#mp-files .tool-item', { hasText: 'tone.wav' }).click();
  await expect(page.locator('#mp-audio')).toBeVisible();
  await expect(page.locator('#mp-video')).toBeHidden();
  await expect(page.locator('#mp-image')).toBeHidden();
  await expect(page.locator('#mp-title')).toHaveText('tone.wav');
  await expect(page.locator('#mp-info')).toContainText('audio');
  await expect(page.locator('#mp-audio')).toHaveAttribute('src', /^blob:/);
  await expect(page.locator('#mp-status')).toContainText(/Playing audio|Ready\. Press play/);
  // Let the short clip finish (it auto-advances to the next item in the list).
  await expect(page.locator('#mp-image')).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('#mp-title')).toHaveText('cover.png');
  await expect(page.locator('#mp-image')).toHaveAttribute('src', /^blob:/);
  await expect.poll(() => page.evaluate(() => (document.getElementById('mp-image') as HTMLImageElement).naturalWidth)).toBe(200);
  await expect(page.locator('#mp-info')).toContainText('image');

  // Prev goes back to the audio file; leaving the tab pauses it.
  await page.click('#mp-prev');
  await expect(page.locator('#mp-audio')).toBeVisible();
  await page.click('#tab-btn-cmd');
  await expect(page.locator('#tab-media')).toBeHidden();
  expect(await page.evaluate(() => (document.getElementById('mp-audio') as HTMLAudioElement).paused)).toBe(true);

  // Closing the media tab clears the player; reopening starts empty.
  await page.click('.tab[data-tab="media"] .tab-x');
  await expect(page.locator('#tab-media')).toBeHidden();
  await run(page, 'launch newtab media player');
  await expect(page.locator('#tab-media')).toBeVisible();
  await expect(page.locator('#mp-title')).toHaveText('Nothing playing');
  await expect(page.locator('#mp-audio')).toBeHidden();
  await expect(page.locator('#mp-image')).toBeHidden();
  await expect(page.locator('#mp-files .tool-item')).toHaveCount(2);
});

test('Summariser tab shows rule-based changes and issues, saves checkpoints and lists them', async ({ page }) => {
  test.setTimeout(150_000);
  await boot(page);
  await importFiles(page, [textFile('notes.txt', 'alpha\n'), textFile('todo.txt', 'TODO: first item\n')]);
  await run(page, 'launch newtab summariser');
  await expect(page.locator('#tab-summariser')).toBeVisible();

  await expect(page.locator('#sm-text')).toContainText('No checkpoint yet');
  await expect(page.locator('#sm-text')).toContainText('notes.txt');
  await expect(page.locator('#sm-text')).toContainText('todo.txt');
  await expect(page.locator('#sm-text')).toContainText('Possible issues');
  await expect(page.locator('#sm-text')).toContainText('TODO/FIXME');
  await expect(page.locator('#sm-text')).toContainText('Suggested checkpoint message');
  await expect(page.locator('#sm-meta')).toHaveText('2 files changed, +2 -0');
  const draft = await page.locator('#sm-message').inputValue();
  expect(draft.length).toBeGreaterThan(0);

  // Save a custom checkpoint message from the tab.
  await page.locator('#sm-message').fill('first tab checkpoint');
  await page.click('#sm-save');
  await expect(page.locator('#sm-msg')).toContainText('[checkpoint ');
  await expect(page.locator('#sm-msg')).toContainText('first tab checkpoint');
  await expect(page.locator('#sm-text')).toContainText('Nothing changed since the last checkpoint');
  await expect(page.locator('#sm-meta')).toHaveText('No changes');
  await expect(page.locator('#sm-snaps .tool-item')).toHaveCount(1);
  await expect(page.locator('#sm-snaps')).toContainText('first tab checkpoint');

  // The command line sees the checkpoint too.
  await page.click('#tab-btn-cmd');
  const log = await runOut(page, 'log --commits');
  expect(log).toContain('first tab checkpoint');

  // A new change shows up when the tab is opened again; the checkpoint list stays.
  await importFiles(page, [textFile('later.txt', 'later\n')]);
  await page.click('.tab[data-tab="summariser"] .tab-main');
  await expect(page.locator('#sm-text')).toContainText('later.txt');
  await expect(page.locator('#sm-meta')).toHaveText('1 file changed, +1 -0');
  await expect(page.locator('#sm-snaps .tool-item')).toHaveCount(1);
  // Clicking a checkpoint puts its message back in the box.
  await page.locator('#sm-snaps .tool-item').first().click();
  await expect(page.locator('#sm-message')).toHaveValue('first tab checkpoint');
  await expect(page.locator('#sm-msg')).toContainText('Checkpoint');
});
