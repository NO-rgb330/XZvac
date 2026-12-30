import { expect, type BrowserContext, type Page } from '@playwright/test';

/** Same shape as Playwright's setFiles payload; declared here so it does not depend on its internal type name. */
export interface FilePayload {
  name: string;
  mimeType: string;
  buffer: Buffer;
}

/** The read-only test hook exposed by src/main.ts. */
export interface XzHook {
  ready(): boolean;
  busy(): boolean;
  text(): string;
  screen(): string;
  alt(): boolean;
  activeTab(): string;
  tabs(): string[];
}

declare global {
  interface Window {
    __xzvac?: XzHook;
  }
}

export async function boot(page: Page): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(() => window.__xzvac?.ready?.() === true, undefined, { timeout: 45_000 });
  await waitIdle(page);
  await page.waitForTimeout(100);
}

export async function waitIdle(page: Page, timeout = 60_000): Promise<void> {
  await page.waitForFunction(() => window.__xzvac?.busy?.() === false, undefined, { timeout });
}

export async function bufferText(page: Page): Promise<string> {
  return page.evaluate(() => window.__xzvac!.text());
}

export async function screenText(page: Page): Promise<string> {
  return page.evaluate(() => window.__xzvac!.screen());
}

export async function altScreen(page: Page): Promise<boolean> {
  return page.evaluate(() => window.__xzvac!.alt());
}

/** Make sure keyboard input goes to the terminal, even after a dialog or file picker. */
export async function focusTerminal(page: Page): Promise<void> {
  const ta = page.locator('.xterm-helper-textarea');
  if ((await ta.count()) > 0) await ta.first().focus();
}

/** Wait until the renderer has painted text queued by the line editor. */
async function flushFrames(page: Page): Promise<void> {
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  );
}

/** Type a command, press Enter and wait until the prompt is idle again. */
export async function run(page: Page, cmd: string, timeout = 90_000): Promise<void> {
  await waitIdle(page);
  await focusTerminal(page);
  await page.keyboard.type(cmd, { delay: 1 });
  await page.keyboard.press('Enter');
  // Give the terminal a moment to submit the line before checking idle state;
  // under load the worker wake-up can take longer than one frame.
  await page.waitForTimeout(120);
  await waitIdle(page, timeout);
  // Let queued output and the redrawn prompt reach the xterm buffer before reading it.
  await flushFrames(page);
}

/**
 * Text added to the buffer. Compares against the previous snapshot rather than
 * offsets, because a full screen scrolls older lines away and stays aligned only
 * on the common prefix.
 */
export function appended(before: string, after: string): string {
  const n = Math.min(before.length, after.length);
  let i = 0;
  while (i < n && before[i] === after[i]) i++;
  return after.slice(i);
}

/** Run a command and return the output it produced. */
export async function runOut(page: Page, cmd: string, timeout = 90_000): Promise<string> {
  const before = await bufferText(page);
  await run(page, cmd, timeout);
  const after = await bufferText(page);
  return appended(before, after);
}

/** Start a command that stays busy (screen, prompt or picker) without waiting for idle. */
export async function startCommand(page: Page, cmd: string): Promise<void> {
  await waitIdle(page);
  await focusTerminal(page);
  await page.keyboard.type(cmd, { delay: 1 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(120);
}

export async function startScreen(page: Page, cmd: string): Promise<void> {
  await startCommand(page, cmd);
  await page.waitForFunction(() => window.__xzvac?.alt?.() === true, undefined, { timeout: 10_000 });
  await page.waitForTimeout(120);
}

/** Poll the terminal buffer until it matches. */
export async function waitForText(page: Page, match: string | RegExp, timeout = 30_000): Promise<string> {
  const started = Date.now();
  for (;;) {
    const text = await bufferText(page);
    const ok = typeof match === 'string' ? text.includes(match) : match.test(text);
    if (ok) return text;
    if (Date.now() - started > timeout) throw new Error(`Timed out waiting for terminal text: ${String(match)}`);
    await page.waitForTimeout(100);
  }
}

/** Like waitForText, but only looks at output produced after the given snapshot. */
export async function waitForNewText(
  page: Page,
  from: string,
  match: string | RegExp,
  timeout = 30_000,
): Promise<string> {
  const started = Date.now();
  for (;;) {
    const text = appended(from, await bufferText(page));
    const ok = typeof match === 'string' ? text.includes(match) : match.test(text);
    if (ok) return text;
    if (Date.now() - started > timeout) throw new Error(`Timed out waiting for new terminal text: ${String(match)}`);
    await page.waitForTimeout(100);
  }
}

/** Answer the standard (y/N) question shown by an interactive command. */
export async function answer(page: Page, keys: string): Promise<void> {
  await page.keyboard.type(keys, { delay: 5 });
  await page.waitForTimeout(80);
  await waitIdle(page);
}

export async function enableUploads(page: Page): Promise<void> {
  if (!(await page.locator('#uploads-badge').isVisible())) await run(page, 'fileupload true');
  await expect(page.locator('#uploads-badge')).toBeVisible();
}

/** Turn uploads on and import the given files through the real file chooser. */
export async function importFiles(page: Page, files: FilePayload[]): Promise<string> {
  await enableUploads(page);
  const before = await bufferText(page);
  const chooser = page.waitForEvent('filechooser', { timeout: 10_000 });
  await waitIdle(page);
  await focusTerminal(page);
  await page.keyboard.type('import', { delay: 1 });
  await page.keyboard.press('Enter');
  const fc = await chooser;
  await fc.setFiles(files);
  await page.waitForTimeout(150);
  await waitIdle(page);
  await focusTerminal(page);
  await flushFrames(page);
  const after = await bufferText(page);
  return appended(before, after);
}

export function textFile(name: string, text: string): FilePayload {
  return { name, mimeType: 'text/plain', buffer: Buffer.from(text, 'utf8') };
}

/** A tiny valid PCM WAV file (mono, 8 kHz, 16-bit) for the media player tab. */
export function wavFile(name: string, seconds = 0.25, hz = 440): FilePayload {
  const rate = 8000;
  const samples = Math.floor(rate * seconds);
  const buf = Buffer.alloc(44 + samples * 2);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + samples * 2, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) {
    buf.writeInt16LE(Math.round(Math.sin((2 * Math.PI * hz * i) / rate) * 8000), 44 + i * 2);
  }
  return { name, mimeType: 'audio/wav', buffer: buf };
}

export async function sha256Hex(text: string): Promise<string> {
  const data = new TextEncoder().encode(text);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data as unknown as BufferSource));
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export interface MadeImage {
  payload: FilePayload;
  bytes: number;
}

/**
 * Draw a noisy real image in Chrome (via a throwaway page in the same context) and
 * return it as a file payload. The noise makes JPEG/PNG big enough for `optimize`.
 */
export async function makeImage(
  context: BrowserContext,
  name: string,
  width: number,
  height: number,
  type: 'image/jpeg' | 'image/png',
): Promise<MadeImage> {
  const helper = await context.newPage();
  await helper.goto('about:blank');
  const b64 = await helper.evaluate(
    async ({ w, h, kind, label }) => {
      const c = new OffscreenCanvas(w, h);
      const g = c.getContext('2d')!;
      const grad = g.createLinearGradient(0, 0, w, h);
      grad.addColorStop(0, '#203a80');
      grad.addColorStop(1, '#f0c060');
      g.fillStyle = grad;
      g.fillRect(0, 0, w, h);
      let seed = 424242;
      const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
      const shapes = Math.round((w * h) / 70);
      for (let i = 0; i < shapes; i++) {
        g.fillStyle = `hsl(${Math.floor(rnd() * 360)} 70% ${40 + Math.floor(rnd() * 40)}%)`;
        g.beginPath();
        g.arc(rnd() * w, rnd() * h, 1 + rnd() * 18, 0, Math.PI * 2);
        g.fill();
      }
      g.fillStyle = '#fff';
      g.font = 'bold 64px sans-serif';
      g.fillText(label, 48, 96);
      const blob = await c.convertToBlob({ type: kind, quality: 0.95 });
      const u = new Uint8Array(await blob.arrayBuffer());
      let s = '';
      for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
      return btoa(s);
    },
    { w: width, h: height, kind: type, label: name },
  );
  await helper.close();
  const buffer = Buffer.from(b64, 'base64');
  return { payload: { name, mimeType: type, buffer }, bytes: buffer.length };
}
