import { expect, test } from '@playwright/test';
import { boot, bufferText, run, runOut } from './helpers';

test('shows the skull splash, fades in the ANSI Shadow XZvac logo after 2 s, and ends at 5 s', async ({ page }) => {
  await page.goto('/');
  // The splash is plain HTML in index.html, so the skull is there before any module runs.
  await expect(page.locator('#splash')).toBeVisible();
  const art = await page.locator('#splash-art').innerText();
  const artLines = art.split('\n').filter((l) => l.trim().length > 0);
  expect(artLines).toHaveLength(16);
  expect(artLines[7]).toContain("j_ /$$7`°4$$$$7:iIS$$$$I'");
  expect(artLines[10]).toContain(",d._J$$$$S$$$L,_•'$$");
  expect(artLines[13]).toContain("j$k,i;/_,oSSI'");
  expect(Math.max(...artLines.map((l) => [...l].length))).toBeLessThanOrEqual(25);

  // The .go class starts the CSS animations together.
  await page.waitForFunction(() => document.getElementById('splash')?.classList.contains('go') === true, undefined, { timeout: 10_000 });
  const goAt = Date.now();
  const opacity = (id: string) =>
    page.evaluate((elId) => Number(getComputedStyle(document.getElementById(elId)!).opacity), id);

  // Just after the skull appears, the word is still fully hidden.
  await page.waitForTimeout(850);
  expect(await opacity('splash-word')).toBeLessThan(0.05);
  expect(await opacity('splash-art')).toBeGreaterThan(0.5);

  // Around 2.5 s after the skull appeared, the logo is part-way through its slow fade.
  await page.waitForTimeout(1600);
  const mid = await opacity('splash-word');
  expect(mid).toBeGreaterThan(0.01);
  expect(mid).toBeLessThan(0.9);

  // The logo is a 6-row ANSI Shadow style block wordmark made of full blocks and
  // double-line shadow characters, not the plain font word.
  const logo = await page.locator('#splash-word').textContent();
  const logoLines = (logo ?? '').split('\n');
  expect(logoLines).toHaveLength(6);
  expect(logoLines[0]).toContain('██╗  ██╗███████╗');
  expect(logoLines[1]).toContain('╚██╗██╔╝╚══███╔╝');
  expect(logoLines[3]).toContain('██╔══██║');
  expect(logoLines[5]).toContain('╚═╝  ╚═╝╚══════╝');
  expect(logoLines.join('')).toContain('██████╗');
  expect(Math.max(...logoLines.map((l) => [...l].length))).toBeLessThanOrEqual(41);

  // The logo is fully underneath the skull (never covered by it) and centred below it.
  const geom = await page.evaluate(() => {
    const word = document.getElementById('splash-word')!.getBoundingClientRect();
    const skull = document.getElementById('splash-art')!.getBoundingClientRect();
    return {
      overlapY: Math.min(word.bottom, skull.bottom) - Math.max(word.top, skull.top),
      gap: word.top - skull.bottom,
      wordCenter: (word.left + word.right) / 2,
      skullCenter: (skull.left + skull.right) / 2,
      wordWidth: word.width,
      skullWidth: skull.width,
      wordBottom: word.bottom,
    };
  });
  expect(geom.overlapY).toBeLessThanOrEqual(0);
  expect(geom.gap).toBeGreaterThan(4);
  expect(Math.abs(geom.wordCenter - geom.skullCenter)).toBeLessThan(2);
  expect(geom.wordWidth).toBeGreaterThan(geom.skullWidth * 0.9);
  expect(geom.wordBottom).toBeLessThan(800);

  // The fade keeps climbing towards full brightness, the same colour as the skull.
  await page.waitForTimeout(350);
  const late = await opacity('splash-word');
  expect(late).toBeGreaterThan(mid + 0.05);
  expect(
    await page.evaluate(() => getComputedStyle(document.getElementById('splash-word')!).color),
  ).toBe(await page.evaluate(() => getComputedStyle(document.getElementById('splash-art')!).color));
  const wordFinal = await page.evaluate(() => {
    for (const sheet of Array.from(document.styleSheets)) {
      let rules: CSSRuleList;
      try {
        rules = sheet.cssRules;
      } catch {
        continue;
      }
      for (const rule of Array.from(rules)) {
        if (rule instanceof CSSKeyframesRule && rule.name === 'word-in') {
          const last = rule.cssRules[rule.cssRules.length - 1];
          return last instanceof CSSKeyframeRule ? last.style.opacity : '';
        }
      }
    }
    return '';
  });
  expect(wordFinal === '1' || wordFinal === '0.92').toBe(true);

  // The glitch and scan bursts are finite (two cycles each), never an endless loop.
  expect(await page.evaluate(() => getComputedStyle(document.getElementById('splash-g1')!).animationIterationCount)).toBe('2');
  expect(await page.evaluate(() => getComputedStyle(document.getElementById('splash-g2')!).animationIterationCount)).toBe('2');
  expect(
    await page.evaluate(() => getComputedStyle(document.getElementById('splash-scan')!, '::before').animationIterationCount),
  ).toBe('2');

  // The whole intro is capped at 5 s: not before the reveal and not looping past it.
  await page.waitForFunction(() => window.__xzvac?.ready?.() === true, undefined, { timeout: 45_000 });
  const elapsed = Date.now() - goAt;
  expect(elapsed).toBeGreaterThan(4200);
  expect(elapsed).toBeLessThan(7000);
  await expect(page.locator('#splash')).toBeHidden();

  // There is no window title bar any more: the tab strip starts the full-tab workspace.
  expect(await page.locator('#titlebar').count()).toBe(0);
  expect(await page.locator('#btn-min, #btn-max, #btn-close, #taskbar').count()).toBe(0);
  await expect(page.locator('#tabbar')).toBeVisible();
  await expect(page.locator('#tab-btn-cmd')).toContainText('Command Prompt');
  await expect(page.locator('#tab-btn-cmd .tab-x')).toHaveCount(0);

  expect(await page.evaluate(() => self.crossOriginIsolated)).toBe(true);
  const text = await bufferText(page);
  expect(text).toContain('XZvac [Version 1.0.15]');
  expect(text).toMatch(/C:\\home\\user>/);
  expect(text.toLowerCase()).not.toContain('welcome');

  // Uploads are off per tab until asked for; the small badge stays in the tab strip.
  await expect(page.locator('#uploads-badge')).toBeHidden();
  await run(page, 'fileupload true');
  await expect(page.locator('#uploads-badge')).toBeVisible();
});

test('the one-time service-worker isolation reload does not replay the 5 s intro', async ({ page }) => {
  await page.addInitScript(() => {
    try {
      sessionStorage.setItem('xz-reloaded', '1');
    } catch {
      /* ignore */
    }
  });
  const started = Date.now();
  await page.goto('/');
  await page.waitForFunction(() => window.__xzvac?.ready?.() === true, undefined, { timeout: 15_000 });
  const elapsed = Date.now() - started;
  // No intro on this pass: the prompt is ready after boot, far sooner than the 5 s reveal.
  expect(elapsed).toBeLessThan(4000);
  await expect(page.locator('#splash')).toBeHidden();
  await expect.poll(async () => bufferText(page), { timeout: 5000 }).toContain('XZvac [Version 1.0.15]');
  await expect.poll(async () => bufferText(page), { timeout: 5000 }).toMatch(/C:\\home\\user>/);
});

test('needs a recent Chrome: a missing API gives a plain message', async ({ page }) => {
  await page.addInitScript(() => {
    try {
      Object.defineProperty(window, 'OffscreenCanvas', { value: undefined, configurable: true });
    } catch {
      /* ignore */
    }
  });
  await page.goto('/');
  await expect(page.locator('#splash-msg')).toContainText('XZvac needs a recent version of Google Chrome.');
  await expect(page.locator('#splash-msg')).toContainText('Missing: OffscreenCanvas');
  // The splash stays up with the message; no terminal was started behind it.
  await expect(page.locator('#splash')).toBeVisible();
  await expect(page.locator('#splash-art')).toBeHidden();
  expect(await page.evaluate(() => typeof window.__xzvac)).toBe('undefined');
});

test('boot leaves a clean journal and a passing check', async ({ page }) => {
  await boot(page);
  const out = await runOut(page, 'check', 60_000);
  expect(out).toContain('Journal');
  expect(out).toContain('no pending records');
  expect(out).toMatch(/0 failed/);
  expect(out).not.toContain('[FAIL]');
});
