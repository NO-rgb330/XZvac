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

test('tab strip: + dropdown adds IDE, Media player, Summariser, Hex Analyser and Toolkit; the command tab cannot be closed', async ({ page }) => {
  test.setTimeout(120_000);
  await boot(page);
  await expect(page.locator('#tab-btn-cmd')).toHaveClass(/active/);
  expect(await page.evaluate(() => window.__xzvac!.tabs())).toEqual(['cmd']);
  // The command line tab has no close button and the workspace takes the whole tab.
  await expect(page.locator('#tab-btn-cmd .tab-x')).toHaveCount(0);
  const cmdBox = await page.locator('#tab-cmd').boundingBox();
  expect(cmdBox!.width).toBeGreaterThan(1200);
  expect(cmdBox!.height).toBeGreaterThan(700);
  // The + button is not crammed against the Command Prompt tab.
  const tabBox = (await page.locator('#tab-btn-cmd').boundingBox())!;
  const addBox = (await page.locator('#tab-add').boundingBox())!;
  expect(addBox.x - (tabBox.x + tabBox.width)).toBeGreaterThanOrEqual(12);
  // The command tab logo and label have clear breathing room (not crammed together).
  const icoBox = (await page.locator('#tab-btn-cmd .tab-ico').boundingBox())!;
  const labelBox = (await page.locator('#tab-btn-cmd .tab-label').boundingBox())!;
  expect(labelBox.x - (icoBox.x + icoBox.width)).toBeGreaterThanOrEqual(6);
  // Browser tab title is just "XZvac".
  expect(await page.title()).toBe('XZvac');

  // The + button opens a small dropdown with exactly the five addable tabs.
  await page.click('#tab-add');
  await expect(page.locator('#tab-menu')).toBeVisible();
  await expect(page.locator('#tab-menu button')).toHaveCount(5);
  await expect(page.locator('#tab-menu')).toContainText('IDE');
  await expect(page.locator('#tab-menu')).not.toContainText('Notepad');
  await expect(page.locator('#tab-menu')).toContainText('Media player');
  await expect(page.locator('#tab-menu')).toContainText('Summariser');
  await expect(page.locator('#tab-menu')).toContainText('Hex Analyser');
  await expect(page.locator('#tab-menu')).toContainText('Toolkit');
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

  await run(page, 'launch newtab ide');
  expect(await page.evaluate(() => window.__xzvac!.activeTab())).toBe('notepad');
  expect(await page.evaluate(() => window.__xzvac!.tabs())).toEqual(['cmd', 'media', 'notepad']);
  await expect(page.locator('#tab-notepad')).toBeVisible();
  await expect(page.locator('.tab[data-tab="notepad"] .tab-main')).toHaveText('IDE');
  await page.click('#tab-btn-cmd');

  await run(page, 'launch newtab summariser');
  expect(await page.evaluate(() => window.__xzvac!.activeTab())).toBe('summariser');
  await page.click('#tab-btn-cmd');

  // Launching an already open tool just brings it to the front.
  await run(page, 'launch newtab media player');
  await page.click('#tab-btn-cmd');
  expect(await bufferText(page)).toContain('Switched to the Media player tab.');
  expect(await page.evaluate(() => window.__xzvac!.tabs())).toEqual(['cmd', 'media', 'notepad', 'summariser']);

  await run(page, 'launch newtab hex analyser');
  expect(await page.evaluate(() => window.__xzvac!.activeTab())).toBe('hex');
  await expect(page.locator('#tab-hex')).toBeVisible();
  await expect(page.locator('.tab[data-tab="hex"] .tab-main')).toHaveText('Hex Analyser');
  await page.click('#tab-btn-cmd');

  await run(page, 'launch newtab calculator');
  expect(await bufferText(page)).toContain("I can open IDE, media player, summariser, hex analyser or toolkit in a new tab, not 'calculator'.");
  await run(page, 'launch');
  expect(await bufferText(page)).toContain('Use: launch newtab <ide | media player | summariser | hex analyser | toolkit>');
  expect(await page.evaluate(() => window.__xzvac!.tabs())).toEqual(['cmd', 'media', 'notepad', 'summariser', 'hex']);

  // The short help lists the command.
  const help = await runOut(page, 'help');
  expect(help).toContain('launch');
});

test('IDE tab opens, edits and saves files, creates new ones, and guards unsaved changes', async ({ page }) => {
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

test('custom Media player: queue, transport, speed, loop, A-B, 300% volume boost and image slideshow', async ({ page, context }) => {
  test.setTimeout(180_000);
  await boot(page);
  const one = wavFile('one.wav', 0.6, 440);
  const two = wavFile('two.wav', 0.6, 660);
  const cover = await makeImage(context, 'cover.png', 200, 150, 'image/png');
  const second = await makeImage(context, 'second.png', 300, 200, 'image/png');
  await importFiles(page, [one, two, cover.payload, second.payload, textFile('notes.txt', 'not media\n')]);
  await run(page, 'launch newtab media player');
  await expect(page.locator('#tab-media')).toBeVisible();
  const wrap = page.locator('#mp-files').locator('xpath=ancestor::div[contains(@class,"mp-wrap")]');

  // Library lists media only, and the filters narrow it.
  await expect(page.locator('#mp-files .mp-item')).toHaveCount(4);
  await expect(page.locator('#mp-files')).toContainText('one.wav');
  await expect(page.locator('#mp-files')).toContainText('cover.png');
  await expect(page.locator('#mp-files')).not.toContainText('notes.txt');
  await page.click('.mp-filter[data-filter="audio"]');
  await expect(page.locator('#mp-files .mp-item')).toHaveCount(2);
  await expect(page.locator('#mp-files')).not.toContainText('cover.png');
  await page.click('.mp-filter[data-filter="image"]');
  await expect(page.locator('#mp-files .mp-item')).toHaveCount(2);
  await expect(page.locator('#mp-files')).toContainText('cover.png');
  await page.click('.mp-filter[data-filter="audio"]');

  // Play list queues the visible files and starts the first one.
  await page.click('#mp-play-list');
  await expect(page.locator('#mp-queue .mp-q-item')).toHaveCount(2);
  await expect(page.locator('#mp-queue-count')).toHaveText('2');
  await expect(page.locator('#mp-title')).toHaveText('one.wav');
  await expect(wrap).toHaveAttribute('data-kind', 'audio');
  await expect(page.locator('#mp-video')).toBeVisible();
  await expect(page.locator('#mp-audio-card')).toBeVisible();
  await expect(page.locator('#mp-audio-name')).toHaveText('one.wav');
  await expect(page.locator('#mp-image')).toBeHidden();
  await expect(page.locator('#mp-video')).toHaveAttribute('src', /^blob:/);
  await expect(page.locator('#mp-info')).toContainText('audio');
  await expect(page.locator('#mp-status')).toContainText('Playing audio.');
  await expect.poll(() => page.evaluate(() => !(document.getElementById('mp-video') as HTMLVideoElement).paused)).toBe(true);

  // Pause while checking the controls so the short clip does not run away.
  await page.click('#mp-play');
  await expect(page.locator('#mp-play')).toHaveText('Play');
  await expect(page.locator('#mp-status')).toHaveText('Paused.');
  await expect(page.locator('#mp-queue .mp-q-item').first()).toHaveClass(/active/);

  // Custom volume: up to 300% through a Web Audio gain node, mute, and real playbackRate.
  await page.locator('#mp-volume').evaluate((el) => {
    const input = el as HTMLInputElement;
    input.value = '300';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await expect(page.locator('#mp-volume-label')).toHaveText('300% boost');
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('xzvac:media:prefs') ?? '{}').volume)).toBe(300);
  await expect.poll(() => page.evaluate(() => (document.getElementById('mp-video') as HTMLVideoElement).volume)).toBe(1);
  await page.click('#mp-mute');
  await expect(page.locator('#mp-mute')).toHaveText('Mute: on');
  await expect(page.locator('#mp-volume-label')).toHaveText('Muted');
  await page.click('#mp-mute');
  await expect(page.locator('#mp-mute')).toHaveText('Mute: off');
  await expect(page.locator('#mp-volume-label')).toHaveText('300% boost');
  await page.click('#mp-speed');
  await expect(page.locator('#mp-speed')).toHaveText('1.25x');
  await expect.poll(() => page.evaluate(() => Number((document.getElementById('mp-video') as HTMLVideoElement).playbackRate.toFixed(2)))).toBe(1.25);

  // Loops cycle off -> all -> one -> off; shuffle toggles.
  await page.click('#mp-loop');
  await expect(page.locator('#mp-loop')).toHaveText('Loop: all');
  await page.click('#mp-loop');
  await expect(page.locator('#mp-loop')).toHaveText('Loop: one');
  await page.click('#mp-loop');
  await expect(page.locator('#mp-loop')).toHaveText('Loop: off');
  await page.click('#mp-shuffle');
  await expect(page.locator('#mp-shuffle')).toHaveText('Shuffle: on');
  await page.click('#mp-shuffle');
  await expect(page.locator('#mp-shuffle')).toHaveText('Shuffle: off');

  // A-B loop markers.
  await page.evaluate(() => {
    (document.getElementById('mp-video') as HTMLVideoElement).currentTime = 0.1;
  });
  await expect.poll(() => page.evaluate(() => (document.getElementById('mp-video') as HTMLVideoElement).currentTime)).toBeGreaterThan(0.05);
  await page.click('#mp-ab-a');
  await expect(page.locator('#mp-ab-label')).toHaveText('A 0:00');
  await page.evaluate(() => {
    (document.getElementById('mp-video') as HTMLVideoElement).currentTime = 0.35;
  });
  await expect.poll(() => page.evaluate(() => (document.getElementById('mp-video') as HTMLVideoElement).currentTime)).toBeGreaterThan(0.3);
  await page.click('#mp-ab-b');
  await expect(page.locator('#mp-ab-label')).toContainText('A-B 0:00-0:00');
  await expect(page.locator('#mp-status')).toContainText('Looping A-B.');
  await page.click('#mp-ab-clear');
  await expect(page.locator('#mp-ab-label')).toHaveText('A-B off');

  // Resume: the first clip ends, the queue advances to two.wav, then finishes with loop off.
  await page.click('#mp-play');
  await expect(page.locator('#mp-title')).toHaveText('two.wav', { timeout: 6000 });
  await expect(page.locator('#mp-queue .mp-q-item').nth(1)).toHaveClass(/active/);
  await expect(page.locator('#mp-status')).toHaveText('Finished.', { timeout: 6000 });
  await expect(page.locator('#mp-play')).toHaveText('Play');
  await expect(page.locator('#mp-title')).toHaveText('two.wav');

  // Queue editing: add from the library (+), reorder with up, remove with x.
  await page.click('.mp-filter[data-filter="image"]');
  await page.locator('#mp-files .mp-item', { hasText: 'cover.png' }).locator('.mp-add').click();
  await page.locator('#mp-files .mp-item', { hasText: 'second.png' }).locator('.mp-add').click();
  await expect(page.locator('#mp-queue .mp-q-item')).toHaveCount(4);
  await expect(page.locator('#mp-queue')).toContainText('cover.png');
  await expect(page.locator('#mp-queue')).toContainText('second.png');
  await page.locator('#mp-queue .mp-q-item').nth(3).locator('[data-qact="up"]').click();
  await expect(page.locator('#mp-queue .mp-q-item').nth(2)).toContainText('second.png');
  await page.locator('#mp-queue .mp-q-item').nth(3).locator('[data-qact="rm"]').click();
  await expect(page.locator('#mp-queue .mp-q-item')).toHaveCount(3);

  // Image viewer: image set from the visible list, slideshow with 1 s interval and loop all, zoom, rotate, fit.
  await page.click('#mp-loop'); // off -> all
  await expect(page.locator('#mp-loop')).toHaveText('Loop: all');
  await page.click('#mp-play-list');
  await expect(page.locator('#mp-title')).toHaveText('cover.png');
  await expect(wrap).toHaveAttribute('data-kind', 'image');
  await expect(page.locator('#mp-image')).toBeVisible();
  await expect(page.locator('#mp-video')).toBeHidden();
  await expect(page.locator('#mp-image')).toHaveAttribute('src', /^blob:/);
  await expect.poll(() => page.evaluate(() => (document.getElementById('mp-image') as HTMLImageElement).naturalWidth)).toBe(200);
  await expect(page.locator('#mp-info')).toContainText('image | 200 x 150');
  // Interval cycles 3s -> 5s -> 10s -> 1s.
  await page.click('#mp-interval');
  await expect(page.locator('#mp-interval')).toHaveText('Slide: 5s');
  await page.click('#mp-interval');
  await page.click('#mp-interval');
  await expect(page.locator('#mp-interval')).toHaveText('Slide: 1s');
  // Zoom, rotate and fit controls.
  await page.click('#mp-zoom-in');
  await expect(page.locator('#mp-image')).toHaveAttribute('style', /scale\(1\.25\)/);
  await page.click('#mp-rot-r');
  await expect(page.locator('#mp-image')).toHaveAttribute('style', /rotate\(90deg\)/);
  await page.click('#mp-fit');
  await expect(page.locator('#mp-fit')).toHaveText('Fit: off');
  await page.click('#mp-fit');
  await expect(page.locator('#mp-fit')).toHaveText('Fit: on');
  // Start the slideshow: 1 s later the second image, then it wraps because loop is all.
  await page.click('#mp-play');
  await expect(page.locator('#mp-play')).toHaveText('Pause');
  await expect(page.locator('#mp-title')).toHaveText('second.png', { timeout: 5000 });
  await expect(page.locator('#mp-title')).toHaveText('cover.png', { timeout: 5000 });
  await page.click('#mp-play');
  await expect(page.locator('#mp-play')).toHaveText('Play');
  await expect(page.locator('#mp-status')).toHaveText('Slideshow paused.');

  // Previous wraps to the last image.
  await page.click('#mp-prev');
  await expect(page.locator('#mp-title')).toHaveText('second.png');

  // Leaving the tab pauses media; closing resets the player and keeps preferences and library.
  await page.click('.mp-filter[data-filter="audio"]');
  await page.locator('#mp-files .mp-item', { hasText: 'one.wav' }).locator('.mp-item-main').click();
  await expect.poll(() => page.evaluate(() => !(document.getElementById('mp-video') as HTMLVideoElement).paused)).toBe(true);
  await page.click('#tab-btn-cmd');
  await expect(page.locator('#tab-media')).toBeHidden();
  await expect.poll(() => page.evaluate(() => (document.getElementById('mp-video') as HTMLVideoElement).paused)).toBe(true);
  await page.click('.tab[data-tab="media"] .tab-x');
  await expect(page.locator('#tab-media')).toBeHidden();
  await run(page, 'launch newtab media player');
  await expect(page.locator('#tab-media')).toBeVisible();
  await expect(page.locator('#mp-title')).toHaveText('Nothing loaded');
  await expect(page.locator('#mp-video')).toBeHidden();
  await expect(page.locator('#mp-image')).toBeHidden();
  await expect(page.locator('#mp-queue .mp-q-item')).toHaveCount(0);
  await expect(page.locator('#mp-files .mp-item')).toHaveCount(4); // closing reset the filter to All
});

test('Media player set maker: playlists, image sets and video sets are built, played, saved, edited and deleted', async ({ page, context }) => {
  test.setTimeout(180_000);
  await boot(page);
  const one = wavFile('one.wav', 0.6, 440);
  const two = wavFile('two.wav', 0.6, 660);
  const cover = await makeImage(context, 'cover.png', 200, 150, 'image/png');
  const second = await makeImage(context, 'second.png', 240, 180, 'image/png');
  const clip = {
    name: 'clip.mp4',
    mimeType: 'video/mp4',
    buffer: Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0, 0, 0, 0]),
  };
  await importFiles(page, [one, two, cover.payload, second.payload, clip]);
  await run(page, 'launch newtab media player');
  await expect(page.locator('#tab-media')).toBeVisible();
  await expect(page.locator('#mp-files .mp-item')).toHaveCount(5);
  await expect(page.locator('#mp-sets .mp-set-item')).toHaveCount(0);
  await expect(page.locator('#mp-sets-empty')).toBeVisible();

  // --- Playlist maker (audio + video candidates only) ---
  await page.click('#mp-new-set');
  await expect(page.locator('#mp-maker')).toBeVisible();
  await expect(page.locator('#mp-maker-title')).toHaveText('New set');
  await expect(page.locator('.mp-kind[data-kind="playlist"]')).toHaveClass(/active/);
  await expect(page.locator('#mp-maker-files .mp-maker-item')).toHaveCount(3); // one, two, clip
  await expect(page.locator('#mp-maker-files')).not.toContainText('cover.png');
  await expect(page.locator('#mp-maker-name')).toHaveValue('Playlist 1');
  await page.click('#mp-maker-save');
  await expect(page.locator('#mp-maker-msg')).toHaveText('Choose at least one file.');
  await page.fill('#mp-maker-name', '   ');
  await page.click('#mp-maker-save');
  await expect(page.locator('#mp-maker-msg')).toHaveText('Give the set a name.');
  await page.fill('#mp-maker-name', 'Road trip');
  await page.locator('#mp-maker-files .mp-maker-item', { hasText: 'one.wav' }).locator('input').check();
  await page.locator('#mp-maker-files .mp-maker-item', { hasText: 'two.wav' }).locator('input').check();
  await expect(page.locator('#mp-maker-count')).toHaveText('2 of 3 selected');
  await page.click('#mp-maker-save');
  await expect(page.locator('#mp-maker')).toBeHidden();
  await expect(page.locator('#mp-sets .mp-set-item')).toHaveCount(1);
  await expect(page.locator('#mp-sets')).toContainText('Playlist - Road trip (2)');
  await expect(page.locator('#mp-status')).toContainText("Saved playlist 'Road trip' (2 files).");

  // --- Image set maker ---
  await page.click('#mp-new-set');
  await page.click('.mp-kind[data-kind="images"]');
  await expect(page.locator('#mp-maker-files .mp-maker-item')).toHaveCount(2);
  await expect(page.locator('#mp-maker-files')).toContainText('cover.png');
  await expect(page.locator('#mp-maker-files')).not.toContainText('one.wav');
  await page.fill('#mp-maker-name', 'Holiday');
  const imgChecks = page.locator('#mp-maker-files .mp-maker-item input');
  await imgChecks.nth(0).check();
  await imgChecks.nth(1).check();
  await page.click('#mp-maker-save');
  await expect(page.locator('#mp-sets .mp-set-item')).toHaveCount(2);
  await expect(page.locator('#mp-sets')).toContainText('Image set - Holiday (2)');

  // --- Video set maker ---
  await page.click('#mp-new-set');
  await page.click('.mp-kind[data-kind="videos"]');
  await expect(page.locator('#mp-maker-files .mp-maker-item')).toHaveCount(1);
  await expect(page.locator('#mp-maker-files')).toContainText('clip.mp4');
  await page.fill('#mp-maker-name', 'Clips');
  await page.locator('#mp-maker-files .mp-maker-item input').nth(0).check();
  await page.click('#mp-maker-save');
  await expect(page.locator('#mp-sets .mp-set-item')).toHaveCount(3);
  await expect(page.locator('#mp-sets')).toContainText('Video set - Clips (1)');

  // Escape closes the maker without creating anything.
  await page.click('#mp-new-set');
  await expect(page.locator('#mp-maker')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#mp-maker')).toBeHidden();
  await expect(page.locator('#mp-sets .mp-set-item')).toHaveCount(3);

  // --- Play the image set: loads the queue as a slideshow with one image visible ---
  await page.locator('#mp-sets .mp-set-item', { hasText: 'Holiday' }).locator('[data-sact="play"]').click();
  await expect(page.locator('#mp-title')).toHaveText('cover.png');
  await expect(page.locator('#mp-image')).toBeVisible();
  await expect(page.locator('#mp-video')).toBeHidden();
  await expect(page.locator('#mp-queue .mp-q-item')).toHaveCount(2);
  await expect(page.locator('#mp-play')).toHaveText('Pause');
  await page.click('#mp-play'); // pause the slideshow
  await expect(page.locator('#mp-play')).toHaveText('Play');

  // --- Play the playlist: audio queue, keyboard Right skips to the next track ---
  await page.locator('#mp-sets .mp-set-item', { hasText: 'Road trip' }).locator('[data-sact="play"]').click();
  await expect(page.locator('#mp-title')).toHaveText('one.wav');
  await expect(page.locator('#mp-queue .mp-q-item')).toHaveCount(2);
  await expect(page.locator('#mp-video')).toBeVisible();
  await expect.poll(() => page.evaluate(() => !(document.getElementById('mp-video') as HTMLVideoElement).paused)).toBe(true);
  await page.locator('#mp-play').focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#mp-title')).toHaveText('two.wav');
  await page.click('#mp-play'); // pause
  await expect(page.locator('#mp-play')).toHaveText('Play');

  // --- Save the current queue as a playlist from the Queue header ---
  await page.click('#mp-save-queue');
  await expect(page.locator('#mp-maker')).toBeVisible();
  await expect(page.locator('#mp-maker-name')).toHaveValue('Playlist 2');
  await expect(page.locator('#mp-maker-files .mp-maker-item input:checked')).toHaveCount(2);
  await page.click('#mp-maker-save');
  await expect(page.locator('#mp-sets .mp-set-item')).toHaveCount(4);
  await expect(page.locator('#mp-sets')).toContainText('Playlist - Playlist 2 (2)');

  // --- Exit and return: saved sets and preferences persist; queue starts clean ---
  await page.click('#tab-btn-cmd');
  await expect(page.locator('#tab-media')).toBeHidden();
  await page.click('.tab[data-tab="media"] .tab-main');
  await expect(page.locator('#tab-media')).toBeVisible();
  await expect(page.locator('#mp-sets .mp-set-item')).toHaveCount(4);
  await expect(page.locator('#mp-queue .mp-q-item')).toHaveCount(2); // queue survives switching tabs
  await page.click('#tab-btn-cmd');
  await page.click('.tab[data-tab="media"] .tab-x');
  await expect(page.locator('#tab-media')).toBeHidden();
  await run(page, 'launch newtab media player');
  await expect(page.locator('#mp-sets .mp-set-item')).toHaveCount(4); // persisted in localStorage
  await expect(page.locator('#mp-queue .mp-q-item')).toHaveCount(0); // a fresh open starts empty
  await expect(page.locator('#mp-title')).toHaveText('Nothing loaded');

  // --- Edit an existing set: drop one image and rename ---
  await page.locator('#mp-sets .mp-set-item', { hasText: 'Holiday' }).locator('[data-sact="edit"]').click();
  await expect(page.locator('#mp-maker')).toBeVisible();
  await expect(page.locator('#mp-maker-title')).toHaveText('Edit image set');
  await expect(page.locator('.mp-kind[data-kind="images"]')).toHaveClass(/active/);
  await expect(page.locator('#mp-maker-name')).toHaveValue('Holiday');
  await expect(page.locator('#mp-maker-files .mp-maker-item input:checked')).toHaveCount(2);
  await page.locator('#mp-maker-files .mp-maker-item input').nth(1).uncheck();
  await page.fill('#mp-maker-name', 'Holiday best');
  await page.click('#mp-maker-save');
  await expect(page.locator('#mp-sets')).toContainText('Image set - Holiday best (1)');
  await expect(page.locator('#mp-sets')).not.toContainText('Holiday (2)');

  // --- Delete a set after confirming ---
  page.once('dialog', (d) => void d.accept());
  await page.locator('#mp-sets .mp-set-item', { hasText: 'Clips' }).locator('[data-sact="del"]').click();
  await expect(page.locator('#mp-sets .mp-set-item')).toHaveCount(3);
  await expect(page.locator('#mp-sets')).not.toContainText('Clips');

  // --- Saved sets survive a full reload of the tab ---
  await page.reload();
  await page.waitForFunction(() => window.__xzvac?.ready?.() === true, undefined, { timeout: 45000 });
  await run(page, 'launch newtab media player');
  await expect(page.locator('#mp-sets .mp-set-item')).toHaveCount(3);
  await expect(page.locator('#mp-sets')).toContainText('Road trip');
  await expect(page.locator('#mp-sets')).toContainText('Holiday best');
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
  await expect(page.locator('#sm-text')).toContainText('TODO marker');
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
