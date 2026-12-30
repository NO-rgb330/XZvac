import { expect, test } from '@playwright/test';
import { appended, boot, bufferText, run, runOut, startCommand, waitForText } from './helpers';

test('eval is gated by debug on, confirms once per session and keeps quotes', async ({ page }) => {
  test.setTimeout(120_000);
  await boot(page);

  const gated = await runOut(page, 'eval 1 + 1');
  expect(gated).toContain("'eval' is a developer command. Type 'debug on' first.");
  expect(await runOut(page, 'debug on')).toContain('Developer mode is on.');

  const before = await bufferText(page);
  await startCommand(page, 'eval 1 + 2 * 3');
  await waitForText(page, 'Run it? (y/N)');
  await page.keyboard.press('y');
  await page.waitForTimeout(200);
  await page.waitForFunction(() => window.__xzvac?.busy?.() === false);
  const first = appended(before, await bufferText(page));
  expect(first).toContain('7');

  // Second run in the same session does not ask again.
  const second = await runOut(page, 'eval "a" + "b"');
  expect(second).not.toContain('Run it?');
  expect(second).toContain('ab');

  // Quotes and spacing are preserved for the code itself.
  const json = await runOut(page, 'eval JSON.stringify({a: "x y"})');
  expect(json).toContain('{"a":"x y"}');

  // It runs in a worker: no DOM, and fetch exists but is blocked by the worker CSP.
  const ctx = await runOut(page, 'eval typeof document + " " + typeof fetch');
  expect(ctx).toContain('undefined function');
  // The worker's own CSP (served by the service worker) is what blocks the request.
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null, undefined, { timeout: 30_000 });
  const blocked = await runOut(page, 'eval fetch("/").then(r => "allowed " + r.status).catch(() => "blocked")', 30_000);
  expect(blocked).toContain('blocked');

  const err = await runOut(page, 'eval throw new Error("boom")');
  expect(err).toContain('Error: boom');
});

test('trace, bios --quick, sysinfo, log and fsck produce real reports', async ({ page }) => {
  test.setTimeout(120_000);
  await boot(page);

  const trace = await runOut(page, 'trace echo "hi there"');
  expect(trace).toContain('hi there');
  expect(trace).toContain('trace: echo "hi there"');
  expect(trace).toContain('exit code        0');

  const bios = await runOut(page, 'bios --quick', 60_000);
  expect(bios).toContain('XZvac BIOS v1.0.15');
  expect(bios).toContain('(simulated firmware for your browser)');
  expect(bios).toContain('OPFS');
  expect(bios).toMatch(/\d+ passed, \d+ warnings?, \d+ failed/);

  const sysinfo = await runOut(page, 'sysinfo');
  expect(sysinfo).toContain('Browser');
  expect(sysinfo).toContain('Isolated');
  expect(sysinfo).toContain('Quota used');

  const mount = await runOut(page, 'mount');
  expect(mount).toContain('OPFS');
  expect(mount).toContain('IndexedDB');

  const fsck = await runOut(page, 'fsck', 30_000);
  expect(fsck).toMatch(/Checking \d+ files? and \d+ blobs?/);

  const net = await runOut(page, 'net');
  expect(net).toContain('Online');
  expect(net).toContain('XZvac itself works offline');

  await run(page, 'eval 1');
  // (eval is not enabled here; just confirms the command finishes)
  const log = await runOut(page, 'log --tail 5');
  expect(log.length).toBeGreaterThan(0);
});
