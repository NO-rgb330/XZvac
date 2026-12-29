import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { readZipDirectory, readZipEntry } from '../../src/lib/zip';
import {
  boot,
  bufferText,
  importFiles,
  run,
  runOut,
  startCommand,
  textFile,
  waitForNewText,
  waitForText,
} from './helpers';

const NOTES = 'alpha\nbeta\nmilk\n';
const LONG = 'one\ntwo\nthree\nfour\n';

async function chooseZip(page: import('@playwright/test').Page, command: string, zipPath: string): Promise<void> {
  const chooser = page.waitForEvent('filechooser', { timeout: 10_000 });
  await startCommand(page, command);
  const fc = await chooser;
  await fc.setFiles(zipPath);
  await page.waitForTimeout(250);
}

test('commit, summary and log --commits work with the rule-based engine', async ({ page }) => {
  test.setTimeout(120_000);
  await boot(page);
  await importFiles(page, [textFile('notes.txt', NOTES)]);
  await run(page, 'commit -m "first checkpoint"', 60_000);
  const commitOut = await runOut(page, 'commit -m "second checkpoint"', 60_000);
  expect(commitOut).toMatch(/\[checkpoint [0-9a-f]{7}\] second checkpoint/);
  expect(commitOut).toContain('Saved.');
  expect(commitOut).toContain('checkpoints kept');

  const log = await runOut(page, 'log --commits');
  expect(log).toContain('second checkpoint');
  expect(log).toContain('first checkpoint');

  // Change an existing file in the overlay editor (a fresh import would keep both copies).
  await startCommand(page, 'notepad notes.txt');
  await expect(page.locator('#notepad')).toBeVisible();
  await page.locator('#np-text').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('eggs\n', { delay: 5 });
  await page.keyboard.press('Control+s');
  await expect(page.locator('#notepad')).toBeHidden();
  await page.waitForFunction(() => window.__xzvac?.busy?.() === false);
  await importFiles(page, [textFile('new.txt', 'brand new\n')]);
  const summary = await runOut(page, 'summary', 60_000);
  expect(summary).toMatch(/files? changed/);
  expect(summary).toContain('FILE');
  expect(summary).toContain('notes.txt');
  expect(summary).toContain('new.txt');
  expect(summary).toContain('Suggested commit');
  expect(summary).toContain('Possible issues');

  const one = await runOut(page, 'summary notes.txt', 60_000);
  expect(one).toContain('+1');
  expect(one).toContain('eggs');
});

test('backup downloads a real zip; restore puts files back in a dated folder and --in-place renames clashes', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  await boot(page);
  await importFiles(page, [textFile('notes.txt', NOTES), textFile('long.txt', LONG)]);

  const downloadPromise = page.waitForEvent('download', { timeout: 30_000 });
  await run(page, 'backup', 60_000);
  const download = await downloadPromise;
  const zipPath = testInfo.outputPath(download.suggestedFilename());
  await download.saveAs(zipPath);
  expect(download.suggestedFilename()).toMatch(/^xzvac-backup-\d{4}-\d{2}-\d{2}\.zip$/);
  const backupText = (await bufferText(page)).slice(-800);
  expect(backupText).toContain('Restore it any time with: restore');

  // The archive is a real ZIP with a manifest and both files.
  const zipBlob = new Blob([readFileSync(zipPath)], { type: 'application/zip' });
  const entries = await readZipDirectory(zipBlob);
  const names = entries.map((e) => e.name);
  expect(names).toContain('xzvac-manifest.json');
  const notesEntry = entries.find((e) => e.name.endsWith('notes.txt'));
  expect(notesEntry).toBeTruthy();
  const restoredBytes = await readZipEntry(zipBlob, notesEntry!);
  expect(new TextDecoder().decode(restoredBytes)).toBe(NOTES);
  const manifest = JSON.parse(new TextDecoder().decode(await readZipEntry(zipBlob, entries.find((e) => e.name === 'xzvac-manifest.json')!))) as {
    format?: string;
    files?: Array<{ path: string }>;
  };
  expect(JSON.stringify(manifest)).toContain('notes.txt');

  // Change the state, then restore into the default restored-YYYY-MM-DD folder.
  await run(page, 'del -y notes.txt');
  await run(page, 'ren long.txt renamed.txt');

  const restoreMark = await bufferText(page);
  await chooseZip(page, 'restore', zipPath);
  await waitForText(page, /Restore 2 files into .*\(y\/N\)/);
  const summaryText = (await waitForNewText(page, restoreMark, 'Backup:'));
  expect(summaryText).toMatch(/Backup: .*\.zip/);
  expect(summaryText).toMatch(/Files to restore\s+2/);
  expect(summaryText).toMatch(/Into\s+C:\\home\\user\\restored-\d{4}-\d{2}-\d{2}/);

  await page.keyboard.press('y');
  const doneText = await waitForNewText(page, restoreMark, /Restored 2 files \(.*\) into C:\\home\\user\\restored-\d{4}-\d{2}-\d{2}\./);
  expect(doneText).toContain('Restored 2 files');
  await page.waitForTimeout(150);
  await page.waitForFunction(() => window.__xzvac?.busy?.() === false, undefined, { timeout: 30_000 });

  const dir = await runOut(page, 'dir');
  expect(dir).toContain('restored-');
  const restoredDir = /restored-\d{4}-\d{2}-\d{2}/.exec(dir)?.[0];
  expect(restoredDir).toBeTruthy();
  expect(await runOut(page, `type ${restoredDir}/notes.txt`)).toContain('milk');
  expect(await runOut(page, `type ${restoredDir}/long.txt`)).toContain('four');

  // In-place restore merges, keeping existing files and renaming collisions.
  await run(page, `copy ${restoredDir}/notes.txt notes.txt`);
  const inPlaceMark = await bufferText(page);
  await chooseZip(page, 'restore --in-place -y', zipPath);
  const inPlaceText = await waitForNewText(page, inPlaceMark, /Restored 2 files/, 40_000);
  await page.waitForFunction(() => window.__xzvac?.busy?.() === false, undefined, { timeout: 30_000 });
  expect(inPlaceText).toContain('Restored 2 files');
  expect(inPlaceText).toContain('Renamed on collision');
  expect(inPlaceText).toContain('Renamed on collision: 1');
  expect(inPlaceText).toContain('notes (2).txt');
  const after = await runOut(page, 'dir');
  expect(after).toContain('notes (2).txt');
  expect(after).toContain('notes.txt');
  expect(after).toContain('long.txt');
  expect(after).toContain('renamed.txt');
});

test('download copies a file (and a file from a folder) to the computer', async ({ page }) => {
  await boot(page);
  await importFiles(page, [textFile('notes.txt', NOTES), textFile('other.txt', 'other\n')]);
  const first = page.waitForEvent('download', { timeout: 15_000 });
  const out1 = await runOut(page, 'download notes.txt');
  const d1 = await first;
  expect(d1.suggestedFilename()).toBe('notes.txt');
  expect(out1).toContain('notes.txt');

  // "at <folder>" names the folder the file is in; without it the current folder is searched.
  await run(page, 'md docs');
  await run(page, 'copy notes.txt docs/notes.txt');
  const second = page.waitForEvent('download', { timeout: 15_000 });
  const out2 = await runOut(page, 'download notes.txt at docs');
  const d2 = await second;
  expect(d2.suggestedFilename()).toBe('notes.txt');
  expect(out2).toContain('Saved notes.txt');

  // user/ is shorthand for C:\home\user, from any folder.
  await run(page, 'cd docs');
  const third = page.waitForEvent('download', { timeout: 15_000 });
  const out3 = await runOut(page, 'download notes.txt at user/docs');
  const d3 = await third;
  expect(d3.suggestedFilename()).toBe('notes.txt');
  expect(out3).toContain('Saved notes.txt');

  // A file missing from the named folder gets a suggestion with the right folder.
  const miss = await runOut(page, 'download other.txt at user/docs');
  expect(miss).toContain("No file called 'other.txt' in C:\\home\\user\\docs.");
  expect(miss).toContain('Found it in C:\\home\\user. Try: download other.txt at user');
  await run(page, 'cd ..');

  // A folder is zipped as <folder>.zip.
  const fourth = page.waitForEvent('download', { timeout: 20_000 });
  const out4 = await runOut(page, 'download docs');
  const d4 = await fourth;
  expect(d4.suggestedFilename()).toBe('docs.zip');
  expect(out4).toContain('Saved docs.zip');
});
