import { expect, test } from '@playwright/test';
import {
  appended,
  boot,
  bufferText,
  importFiles,
  run,
  runOut,
  sha256Hex,
  startCommand,
  textFile,
  waitForNewText,
  waitForText,
} from './helpers';

const NOTES = 'alpha\nbeta\nmilk\ngamma\n';

test('shell basics: echo, calc, folders, unsupported redirect and help text', async ({ page }) => {
  await boot(page);

  expect(await runOut(page, 'echo hello world')).toContain('hello world');
  expect(await runOut(page, 'calc 12*7+3')).toMatch(/^[\s\S]*\b87\b/);
  const redir = await runOut(page, 'echo hi > a.txt');
  expect(redir).toContain("doesn't support '>'");

  await run(page, 'md work');
  await run(page, 'cd work');
  expect(await runOut(page, 'pwd')).toContain('C:\\home\\user\\work');
  await run(page, 'cd ..');

  const help = await runOut(page, 'help');
  expect(help).toContain('FILES');
  expect(help).toContain("Type 'help <command>' for details, or 'help --all' for more.");
  expect(help).toMatch(/IN AND OUT/);
  expect(help).toMatch(/SYSTEM/);
  expect(help).toMatch(/TERMINAL/);
});

test('import, type, dir, findstr, hash, wc, head, tail and copy/rename', async ({ page }) => {
  await boot(page);
  const imported = await importFiles(page, [textFile('notes.txt', NOTES), textFile('long.txt', 'one\ntwo\nthree\nfour\nfive\n')]);
  expect(imported).toContain('Imported 2 files');
  await expect(page.locator('#uploads-badge')).toBeVisible();

  const typeOut = await runOut(page, 'type notes.txt');
  expect(typeOut).toContain('alpha');
  expect(typeOut).toContain('milk');

  const dir = await runOut(page, 'dir');
  expect(dir).toContain('notes.txt');
  expect(dir).toContain('long.txt');

  expect(await runOut(page, 'findstr milk notes.txt')).toContain('milk');
  const miss = await runOut(page, 'findstr zzz notes.txt');
  expect(miss).toContain("No lines contain 'zzz'.");

  const hash = await runOut(page, 'hash notes.txt');
  expect(hash).toContain(`${await sha256Hex(NOTES)}  notes.txt`);

  const wc = await runOut(page, 'wc notes.txt');
  expect(wc).toMatch(/4\s+4\s+22\s+notes\.txt/);

  expect(await runOut(page, 'head -n 2 notes.txt')).toMatch(/alpha[\s\S]*beta/);
  const tail = await runOut(page, 'tail -n 2 notes.txt');
  expect(tail).toContain('milk');
  expect(tail).toContain('gamma');
  expect(tail).not.toContain('alpha');

  expect(await runOut(page, 'copy notes.txt copy.txt')).toContain('copy.txt');
  expect(await runOut(page, 'ren copy.txt renamed.txt')).toContain('renamed.txt');
  expect(await runOut(page, 'type renamed.txt')).toContain('milk');

  expect(await runOut(page, 'which tree')).toContain('tree: built in (core worker)');
  expect(await runOut(page, 'which bench')).toContain('bench: lazy chunk');
  expect(await runOut(page, 'which nope')).toContain('nope: not found');
});

test('space shows browser quota and the XZvac cap separately', async ({ page }) => {
  await boot(page);
  const out = await runOut(page, 'space');
  expect(out).toMatch(/Browser quota\s*:/);
  expect(out).toMatch(/XZvac cap\s*:/);
  expect(out).toContain('20.0 GB');
});

test('reset ignores -y and asks for ERASE; declining deletes nothing', async ({ page }) => {
  await boot(page);
  await importFiles(page, [textFile('notes.txt', NOTES)]);
  const before = await bufferText(page);
  await startCommand(page, 'reset -y');
  await waitForText(page, 'Type ERASE to continue:');
  const prompt = appended(before, await bufferText(page));
  expect(prompt).toContain('This permanently deletes ALL 1 files');
  expect(prompt).toContain("Tip: run 'backup' first.");
  expect(prompt).toContain('Type ERASE to continue:');

  // -y does not bypass the typed word; anything else declines.
  await page.keyboard.type('no', { delay: 5 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(150);
  await page.waitForFunction(() => window.__xzvac?.busy?.() === false);
  expect(await waitForNewText(page, before, 'Nothing was deleted.')).toContain('Nothing was deleted.');
  expect(await runOut(page, 'type notes.txt')).toContain('milk');
});

test('more pages a long text file on the alternate screen and q returns', async ({ page }) => {
  await boot(page);
  const lines = Array.from({ length: 180 }, (_, i) => `line ${i + 1}: the quick brown fox`).join('\n') + '\n';
  await importFiles(page, [textFile('long.txt', lines)]);

  await startCommand(page, 'more long.txt');
  await page.waitForFunction(() => window.__xzvac?.alt?.() === true);
  const screen = await page.evaluate(() => window.__xzvac!.screen());
  expect(screen).toContain('line 1:');
  expect(screen).toContain('of 180');
  expect(screen).toContain('q quit');

  await page.keyboard.press('Space');
  await page.waitForTimeout(150);
  await page.keyboard.press('q');
  await page.waitForFunction(() => window.__xzvac?.alt?.() === false && window.__xzvac?.busy?.() === false);
  await waitForText(page, 'C:\\home\\user>');
});

test('start guide opens the full user guide in the pager and open guide is an alias', async ({ page }) => {
  await boot(page);
  await startCommand(page, 'start guide');
  await page.waitForFunction(() => window.__xzvac?.alt?.() === true, undefined, { timeout: 10_000 });
  const firstScreen = () => page.evaluate(() => window.__xzvac!.screen());
  await expect.poll(firstScreen).toContain('XZvac USER GUIDE');
  await expect.poll(firstScreen).toContain('HOW TO READ THIS GUIDE');

  // Search jumps to a later section; q closes the pager.
  await page.keyboard.type('/6. THE IDE TAB');
  await page.keyboard.press('Enter');
  await expect.poll(firstScreen).toContain('6. THE IDE TAB: A LOCAL GITHUB-STYLE WORKSPACE');
  await page.keyboard.press('q');
  await page.waitForFunction(() => window.__xzvac?.alt?.() === false && window.__xzvac?.busy?.() === false);
  await waitForText(page, 'C:\\home\\user>');

  // 'open' is an alias for 'start'.
  await startCommand(page, 'open guide');
  await page.waitForFunction(() => window.__xzvac?.alt?.() === true, undefined, { timeout: 10_000 });
  await expect.poll(firstScreen).toContain('XZvac USER GUIDE');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => window.__xzvac?.alt?.() === false && window.__xzvac?.busy?.() === false);
});

test('ping times same-origin HTTPS requests and says it is not ICMP', async ({ page }) => {
  await boot(page);
  const out = await runOut(page, 'ping -c 2', 30_000);
  expect(out).toContain('(not an ICMP ping)');
  expect(out).toContain('Reply: status=200 time=');
  expect(out).toContain('Sent = 2, Received = 2, Lost = 0 (0% loss)');
  expect(out).not.toMatch(/\bTTL\b/i);
});
