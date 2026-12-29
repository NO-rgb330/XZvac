import { expect, test } from '@playwright/test';
import { boot, importFiles, makeImage, run, runOut, startCommand, waitForText } from './helpers';

test('images: import, probe, thumbnail, convert, ascii, rotate', async ({ page, context }) => {
  test.setTimeout(180_000);
  await boot(page);
  const jpg = await makeImage(context, 'photo.jpg', 640, 480, 'image/jpeg');
  const png = await makeImage(context, 'shot.png', 320, 240, 'image/png');
  expect(jpg.bytes).toBeGreaterThan(3000);
  expect(png.bytes).toBeGreaterThan(3000);
  const imported = await importFiles(page, [jpg.payload, png.payload]);
  expect(imported).toContain('Imported 2 files');

  const probe = await runOut(page, 'probe photo.jpg');
  expect(probe).toContain('image/jpeg');
  expect(probe).toContain('640 x 480');
  expect(probe).toContain('Header bytes only');

  const thumb = await runOut(page, 'thumbnail photo.jpg --size 64', 30_000);
  expect(thumb).toMatch(/Saved C:\\home\\user\\photo-thumb\.jpg/);
  expect(thumb).toContain('fits within 64 px');

  const conv = await runOut(page, 'convert photo.jpg photo-small.webp --format webp --quality 0.8 --max-dim 320', 30_000);
  expect(conv).toContain('Note: converting removes photo details');
  expect(conv).toMatch(/Converted photo\.jpg to C:\\home\\user\\photo-small\.webp/);
  expect(conv).toContain('->');

  const ascii = await runOut(page, 'ascii shot.png --cols 24', 30_000);
  const artLines = ascii.split('\n').filter((l) => /^[ .:\-=+*#%$]{10,}$/.test(l.trim()));
  expect(artLines.length).toBeGreaterThanOrEqual(8);

  const rot = await runOut(page, 'rotate shot.png 90', 30_000);
  expect(rot).toContain('Rotated shot.png by 90 degrees.');
  expect(rot).toContain('shot-rot90.png');
  const dir = await runOut(page, 'dir');
  expect(dir).toContain('photo-thumb.jpg');
  expect(dir).toContain('photo-small.webp');
  expect(dir).toContain('shot-rot90.png');
});

test('optimize: dry-run only estimates; -y converts, moves originals to trash and reports trash', async ({ page, context }) => {
  test.setTimeout(240_000);
  await boot(page);
  const jpg = await makeImage(context, 'photo.jpg', 1400, 1050, 'image/jpeg');
  const png = await makeImage(context, 'shot.png', 1200, 900, 'image/png');
  await importFiles(page, [jpg.payload, png.payload]);
  const beforeDir = await runOut(page, 'dir');
  expect(beforeDir).toContain('photo.jpg');
  expect(beforeDir).toContain('shot.png');

  const dry = await runOut(page, 'optimize --dry-run', 90_000);
  expect(dry).toMatch(/[12] images? could be converted to WebP\./);
  expect(dry).toContain('Now ');
  expect(dry).toContain('Estimate from encoding a random sample');
  expect(dry).toContain('photo details such as location and camera data would be removed.');
  expect(dry).toContain('Nothing was changed.');

  // Dry-run changed nothing.
  const stillDir = await runOut(page, 'dir');
  expect(stillDir).toContain('photo.jpg');
  expect(stillDir).not.toContain('photo.webp');

  const real = await runOut(page, 'optimize -y', 120_000);
  expect(real).toContain('Note: converting removes photo details such as location and camera data');
  expect(real).toMatch(/Converted [12] images?: .* -> .* \(saved /);
  expect(real).toContain('The originals are in the trash');
  expect(real).toContain("'trash empty' would free about");

  const afterDir = await runOut(page, 'dir');
  expect(afterDir).toContain('photo.webp');
  expect(afterDir).toContain('shot.webp');
  expect(afterDir).not.toContain('photo.jpg');
  expect(afterDir).not.toContain('shot.png');

  const trash = await runOut(page, 'trash');
  expect(trash).toContain('photo.jpg');
  expect(trash).toContain('shot.png');

  // trash empty removes the originals for good.
  await startCommand(page, 'trash empty');
  await waitForText(page, '(y/N)');
  await page.keyboard.press('y');
  await page.waitForFunction(() => window.__xzvac?.busy?.() === false);
  expect(await runOut(page, 'trash')).toContain('The trash is empty.');

  // Converting an already-WebP file is skipped honestly.
  const again = await runOut(page, 'optimize --dry-run', 60_000);
  expect(again).toContain('No images here could be converted to WebP.');
  expect(again).toContain('Nothing was changed.');
});

test('optimize --dry-run on a clean folder says nothing could be converted', async ({ page }) => {
  await boot(page);
  const out = await runOut(page, 'optimize --dry-run', 30_000);
  expect(out).toContain('No images here could be converted to WebP.');
  expect(out).toContain('Nothing was changed.');
});
