import type { Ctx } from '../shell/context';
import { CliError } from '../shell/errors';
import { formatBytes, sanitize } from '../shell/format';
import { perf } from '../shell/perf';
import { sleep } from '../lib/util';
import { formatMB } from '../boot/idle';
import { loadAllInodes } from '../vfs/idb';
import { Tree } from '../vfs/tree';
import { ROOT_ID, SYS_IDS, type Inode, type Op } from '../vfs/types';
import { readFirstLines } from './textutil';
import { buildTreeLines } from './tree';

interface Opts {
  cmd: string;
  files?: number;
  size?: number;
  workers?: number;
  chunk?: number;
  sweep: boolean;
  count?: number;
  maxDim?: number;
  quality?: number;
}

const MAX_CHUNK = 4 * 1024 * 1024;
const MIN_CHUNK = 16 * 1024;
const USAGE = 'bench write|read|image|cat|tree|memory|boot|diff [--files N] [--size 5MB] [--workers N] [--count N]';

function parseSize(text: string): number | undefined {
  const m = /^(\d+(?:\.\d+)?)\s*(b|kb|mb|gb)?$/i.exec(text.trim());
  if (!m) return undefined;
  const n = parseFloat(m[1]!);
  const unit = (m[2] ?? 'b').toLowerCase();
  const mul = unit === 'gb' ? 1024 ** 3 : unit === 'mb' ? 1024 ** 2 : unit === 'kb' ? 1024 : 1;
  const v = Math.round(n * mul);
  return Number.isFinite(v) && v > 0 ? v : undefined;
}

function intArg(raw: string, flag: string, lo: number, hi: number): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < lo || n > hi) {
    throw new CliError(`'${raw}' is not a whole number between ${lo} and ${hi} for ${flag}.`);
  }
  return n;
}

function expandTokens(tokens: string[]): string[] {
  const out: string[] = [];
  for (const t of tokens) {
    if (t.startsWith('--') && t.includes('=')) {
      const i = t.indexOf('=');
      out.push(t.slice(0, i), t.slice(i + 1));
    } else out.push(t);
  }
  return out;
}

function parseBench(rawTokens: string[]): Opts {
  const tokens = expandTokens(rawTokens);
  const cmd = (tokens[0] ?? '').toLowerCase();
  const o: Opts = { cmd, sweep: false };
  for (let i = 1; i < tokens.length; i++) {
    const t = tokens[i]!;
    const key = t.toLowerCase();
    const next = (): string => {
      const v = tokens[++i];
      if (v === undefined) throw new CliError(`Missing value after ${t}.`);
      return v;
    };
    if (key === '--sweep') o.sweep = true;
    else if (key === '--files') o.files = intArg(next(), t, 1, 1_000_000);
    else if (key === '--size') {
      const raw = next();
      const v = parseSize(raw);
      if (v === undefined) throw new CliError(`'${raw}' is not a size. Try 5MB or 256KB.`);
      o.size = v;
    } else if (key === '--workers') o.workers = intArg(next(), t, 1, 16);
    else if (key === '--chunk') {
      const raw = next();
      const v = parseSize(raw);
      if (v === undefined) throw new CliError(`'${raw}' is not a chunk size. Try 256KB.`);
      if (v < MIN_CHUNK || v > MAX_CHUNK) throw new CliError('Chunk size must be between 16 KB and 4 MB.');
      o.chunk = v;
    } else if (key === '--count') o.count = intArg(next(), t, 1, 1000);
    else if (key === '--max-dim') o.maxDim = intArg(next(), t, 16, 16384);
    else if (key === '--quality') {
      const raw = next();
      const v = Number(raw);
      if (!Number.isFinite(v) || v <= 0 || v > 1) throw new CliError(`'${raw}' is not a quality between 0 and 1 (try 0.75).`);
      o.quality = v;
    } else {
      throw new CliError(`I don't know the bench option '${t}'. Try: bench write --files 20 --size 1MB --workers 4`);
    }
  }
  return o;
}

function percentile(values: number[], p: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx]!;
}

function mean(values: number[]): number {
  if (!values.length) return 0;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

/** Compact size label for table cells: 64 KB, 256 KB, 1 MB, 5 MB. */
function sizeLabel(bytes: number): string {
  if (bytes >= 1024 ** 3) {
    const g = bytes / 1024 ** 3;
    return `${Number.isInteger(g) ? g : g.toFixed(1)} GB`;
  }
  if (bytes >= 1024 ** 2) {
    const m = bytes / 1024 ** 2;
    return `${Number.isInteger(m) ? m : m.toFixed(1)} MB`;
  }
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function chromeVersion(): string {
  return /Chrome\/([\d.]+)/.exec(navigator.userAgent)?.[1] ?? 'Chrome (version not reported)';
}

function stampNow(): string {
  return new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
}

function randomBytes(n: number): Uint8Array {
  const out = new Uint8Array(n);
  for (let off = 0; off < n; off += 65536) {
    crypto.getRandomValues(out.subarray(off, Math.min(n, off + 65536)));
  }
  return out;
}

/** Random data (so compression cannot flatter results) built from a random pool. */
function makeBlob(size: number, pool: Uint8Array, start: number): Blob {
  const parts: BlobPart[] = [];
  let left = size;
  let pos = pool.length ? start % pool.length : 0;
  while (left > 0 && pool.length) {
    const take = Math.min(left, pool.length - pos);
    parts.push(pool.slice(pos, pos + take) as unknown as BlobPart);
    left -= take;
    pos = 0;
  }
  return new Blob(parts, { type: 'application/octet-stream' });
}

async function benchDir(ctx: Ctx): Promise<Inode> {
  const dir = ctx.vfs.tree.get(SYS_IDS.bench) ?? ctx.vfs.tree.lookup('/system/bench');
  if (dir && dir.type === 'dir') return dir;
  return ctx.vfs.mkdirs('/system/bench');
}

async function cleanBench(ctx: Ctx): Promise<void> {
  const dir = ctx.vfs.tree.get(SYS_IDS.bench) ?? ctx.vfs.tree.lookup('/system/bench');
  if (!dir) return;
  const children = ctx.vfs.tree.children(dir.id);
  if (!children.length) return;
  const ops: Op[] = [];
  for (const c of children) ops.push(...ctx.vfs.deleteOps(c));
  await ctx.vfs.apply(ops);
  await ctx.vfs.flush().catch(() => undefined);
}

// ----------------------------------------------------------------------------- write / read

interface WriteRun {
  files: number;
  bytes: number;
  ms: number;
  times: number[];
}

async function measureWrites(
  ctx: Ctx,
  dir: Inode,
  o: { files: number; size: number; workers: number; chunk: number; pool: Uint8Array; prefix: string },
): Promise<WriteRun> {
  let next = 0;
  let created = 0;
  const times: number[] = [];
  const lanes = Math.max(1, Math.min(o.workers, o.files));
  const runOne = async (): Promise<void> => {
    while (!ctx.signal.aborted) {
      const idx = next++;
      if (idx >= o.files) return;
      const blob = makeBlob(o.size, o.pool, idx * 104729);
      const t0 = performance.now();
      await ctx.vfs.writeNewFile({
        dirId: dir.id,
        name: `${o.prefix}-${idx}.bin`,
        source: blob,
        mime: 'application/octet-stream',
        chunk: o.chunk,
      });
      times.push(performance.now() - t0);
      created++;
    }
  };
  const t0 = performance.now();
  await Promise.all(Array.from({ length: lanes }, () => runOne()));
  const ms = performance.now() - t0;
  return { files: created, bytes: created * o.size, ms, times };
}

function writeRow(r: WriteRun, chunk: number, workers: number): string {
  const sec = Math.max(r.ms / 1000, 1e-6);
  const filesPerSec = r.files / sec;
  const mbPerSec = r.bytes / 1024 ** 2 / sec;
  const p50 = percentile(r.times, 50);
  const p99 = percentile(r.times, 99);
  return (
    `${sizeLabel(chunk).padStart(7)} ${String(workers).padStart(10)} ` +
    `${filesPerSec.toFixed(1).padStart(10)} ${mbPerSec.toFixed(1).padStart(7)} ` +
    `${p50.toFixed(2).padStart(9)} ${p99.toFixed(2).padStart(9)}`
  );
}

async function runWrite(ctx: Ctx, o: Opts): Promise<number> {
  const files = o.files ?? (o.sweep ? 10 : 20);
  const size = o.size ?? (o.sweep ? 1024 * 1024 : 5 * 1024 * 1024);
  const chunk = o.chunk ?? 256 * 1024;
  const workers = o.workers ?? Math.max(1, Math.min(navigator.hardwareConcurrency || 4, 4));
  const dir = await benchDir(ctx);
  await cleanBench(ctx);
  await ctx.vfs.quota.refresh();
  const need = files * size;
  if (need + 1024 * 1024 > ctx.vfs.quota.free) {
    throw new CliError(
      `Not enough free space for the bench: it writes ${formatBytes(need)} at a time and ${formatBytes(ctx.vfs.quota.free)} is free. Try fewer --files or a smaller --size.`,
    );
  }
  const pool = randomBytes(Math.min(Math.max(size, 64 * 1024), 4 * 1024 * 1024));
  const chrome = chromeVersion();
  const when = stampNow();
  const combos = o.sweep
    ? [64 * 1024, 256 * 1024, 1024 * 1024].flatMap((ch) => [1, 2, 4].map((w) => ({ chunk: ch, workers: w })))
    : [{ chunk, workers }];
  const rows: string[] = [];
  let cancelled = false;
  const header = ' chunk    workers   files/s    MB/s    p50 ms    p99 ms';
  // The table header comes first, then the measured rows.
  ctx.out(header + '\n');
  try {
    for (const c of combos) {
      if (ctx.signal.aborted) {
        cancelled = true;
        break;
      }
      ctx.vfs.io.resize?.(c.workers);
      try {
        // One warm-up file of the same size and chunk size: discarded.
        await ctx.vfs.writeNewFile({
          dirId: dir.id,
          name: 'warmup.bin',
          source: makeBlob(size, pool, 0),
          mime: 'application/octet-stream',
          chunk: c.chunk,
        });
        await cleanBench(ctx);
        const r = await measureWrites(ctx, dir, {
          files,
          size,
          workers: c.workers,
          chunk: c.chunk,
          pool,
          prefix: `w-${c.chunk}-${c.workers}`,
        });
        if (ctx.signal.aborted) {
          cancelled = true;
          break;
        }
        const row = writeRow(r, c.chunk, c.workers);
        rows.push(row);
        ctx.out(row + '\n');
      } finally {
        await cleanBench(ctx);
      }
    }
  } finally {
    await cleanBench(ctx).catch(() => undefined);
    if (o.sweep) ctx.vfs.io.resize?.(Math.max(1, Math.min(navigator.hardwareConcurrency || 4, 8)));
  }
  if (cancelled) {
    ctx.out('Cancelled. Temporary bench files were removed.\n');
    return 130;
  }
  const footer =
    `  ${o.sweep ? `Sweep: ${files} files x ${sizeLabel(size)} per row.` : `Write: ${files} files x ${sizeLabel(size)}.`} Random data, warm-up discarded, temporary files removed.\n` +
    `  Chrome ${chrome} Â· ${when}`;
  perf.bench = { name: 'write', at: Date.now(), lines: [header, ...rows, ...footer.split('\n')] };
  ctx.out(`\n${footer}\n`);
  return 0;
}

async function runRead(ctx: Ctx, o: Opts): Promise<number> {
  const files = o.files ?? 20;
  const size = o.size ?? 1024 * 1024;
  const workers = o.workers ?? 1;
  const chunk = o.chunk ?? 256 * 1024;
  const dir = await benchDir(ctx);
  await cleanBench(ctx);
  await ctx.vfs.quota.refresh();
  const need = files * size;
  if (need + 1024 * 1024 > ctx.vfs.quota.free) {
    throw new CliError(
      `Not enough free space to prepare the read bench (${formatBytes(need)} needed, ${formatBytes(ctx.vfs.quota.free)} free).`,
    );
  }
  const pool = randomBytes(Math.min(Math.max(size, 64 * 1024), 4 * 1024 * 1024));
  const nodes: Inode[] = [];
  try {
    // Creating the files is setup, not part of the read timing.
    for (let i = 0; i < files; i++) {
      if (ctx.signal.aborted) return 130;
      nodes.push(
        await ctx.vfs.writeNewFile({
          dirId: dir.id,
          name: `r-${i}.bin`,
          source: makeBlob(size, pool, i * 7919),
          mime: 'application/octet-stream',
          chunk,
        }),
      );
    }
    if (ctx.signal.aborted) return 130;
    await ctx.vfs.flush();
    if (nodes[0]) {
      // Warm-up read, discarded.
      const warm = await ctx.vfs.openBlob(nodes[0]);
      await warm.arrayBuffer();
    }
    let next = 0;
    let readBytes = 0;
    let read = 0;
    const times: number[] = [];
    const runOne = async (): Promise<void> => {
      while (!ctx.signal.aborted) {
        const idx = next++;
        const node = nodes[idx];
        if (!node) return;
        const t0 = performance.now();
        const file = await ctx.vfs.openBlob(node);
        const buf = await file.arrayBuffer();
        times.push(performance.now() - t0);
        readBytes += buf.byteLength;
        read++;
      }
    };
    const t0 = performance.now();
    await Promise.all(Array.from({ length: Math.max(1, Math.min(workers, files)) }, () => runOne()));
    const ms = performance.now() - t0;
    if (ctx.signal.aborted) {
      ctx.out('Cancelled. Temporary bench files were removed.\n');
      return 130;
    }
    if (read !== files || readBytes !== files * size) {
      throw new CliError(`The read check came back short: read ${formatBytes(readBytes)} of ${formatBytes(files * size)}.`);
    }
    const sec = Math.max(ms / 1000, 1e-6);
    const chrome = chromeVersion();
    const when = stampNow();
    const header = '  files/s    MB/s    p50 ms    p99 ms';
    const row =
      `${(read / sec).toFixed(1).padStart(9)} ${(readBytes / 1024 ** 2 / sec).toFixed(1).padStart(7)} ` +
      `${percentile(times, 50).toFixed(2).padStart(9)} ${percentile(times, 99).toFixed(2).padStart(9)}`;
    ctx.out(`Read ${files} files x ${sizeLabel(size)} (chunk ${sizeLabel(chunk)}, ${workers} worker${workers === 1 ? '' : 's'})\n`);
    ctx.out(header + '\n' + row + '\n');
    ctx.out(
      `  Files were created first (not timed); one warm-up read was discarded; all output removed afterwards.\n` +
        `  Chrome ${chrome} Â· ${when}\n`,
    );
    perf.bench = { name: 'read', at: Date.now(), lines: [`read ${files} x ${sizeLabel(size)} chunk ${sizeLabel(chunk)} workers ${workers} Chrome ${chrome} ${when}`, header, row] };
    return 0;
  } finally {
    await cleanBench(ctx).catch(() => undefined);
  }
}

// ----------------------------------------------------------------------------- image

async function runImage(ctx: Ctx, o: Opts): Promise<number> {
  const count = o.count ?? 20;
  const maxDim = o.maxDim ?? 1920;
  const quality = o.quality ?? 0.75;
  const workers = o.workers ?? Math.max(1, Math.min(navigator.hardwareConcurrency || 4, 4));
  const dir = await benchDir(ctx);
  await cleanBench(ctx);
  await ctx.vfs.quota.refresh();
  const reserve = count * 512 * 1024;
  if (ctx.vfs.quota.free < reserve) {
    throw new CliError(`Not enough free space for the image bench (${formatBytes(reserve)} may be needed, ${formatBytes(ctx.vfs.quota.free)} free).`);
  }

  // Synthetic source images drawn in memory: real pixels, decoded for real.
  const srcW = Math.min(2560, Math.max(640, maxDim));
  const srcH = Math.round((srcW * 9) / 16);
  const sources: Blob[] = [];
  for (let k = 0; k < 4; k++) {
    const canvas = new OffscreenCanvas(srcW, srcH);
    const g = canvas.getContext('2d');
    if (!g) throw new CliError('This browser did not provide a 2D canvas.');
    const grad = g.createLinearGradient(0, 0, srcW, srcH);
    const starts = ['#204080', '#802040', '#208040', '#804020'];
    const ends = ['#f0c060', '#60c0f0', '#c060f0', '#60f0c0'];
    grad.addColorStop(0, starts[k]!);
    grad.addColorStop(1, ends[k]!);
    g.fillStyle = grad;
    g.fillRect(0, 0, srcW, srcH);
    for (let j = 0; j < 48; j++) {
      g.fillStyle = `hsl(${(j * 37 + k * 90) % 360} 70% 55%)`;
      g.fillRect((j * 97 + k * 53) % srcW, (j * 61 + k * 29) % srcH, 140, 80);
      g.beginPath();
      g.arc((j * 131 + k * 17) % srcW, (j * 89 + k * 43) % srcH, 34, 0, Math.PI * 2);
      g.fill();
    }
    // A few flat white blocks add detail without drawing any text (no font needed).
    g.fillStyle = '#ffffff';
    g.fillRect(40, 40, 280, 28);
    g.fillRect(40, 80, 160, 12);
    sources.push(await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 }));
  }

  const decodeMs: number[] = [];
  const drawMs: number[] = [];
  const encodeMs: number[] = [];
  const writeMs: number[] = [];
  const totalMs: number[] = [];
  let outBytes = 0;
  let outPixels = 0;
  let next = 0;
  let done = 0;
  let failed = false;

  const runOne = async (): Promise<void> => {
    while (!ctx.signal.aborted) {
      const idx = next++;
      if (idx >= count) return;
      const src = sources[idx % sources.length]!;
      try {
        const t0 = performance.now();
        const bmp = await createImageBitmap(src);
        const t1 = performance.now();
        try {
          const scale = Math.min(1, maxDim / Math.max(bmp.width, bmp.height));
          const w = Math.max(1, Math.round(bmp.width * scale));
          const h = Math.max(1, Math.round(bmp.height * scale));
          const canvas = new OffscreenCanvas(w, h);
          const g = canvas.getContext('2d');
          if (!g) throw new Error('This browser did not provide a 2D canvas.');
          g.imageSmoothingQuality = 'high';
          g.drawImage(bmp, 0, 0, w, h);
          const t2 = performance.now();
          const out = await canvas.convertToBlob({ type: 'image/webp', quality });
          const t3 = performance.now();
          const node = await ctx.vfs.writeNewFile({ dirId: dir.id, name: `img-${idx}.bin`, source: out, mime: 'image/webp' });
          const t4 = performance.now();
          decodeMs.push(t1 - t0);
          drawMs.push(t2 - t1);
          encodeMs.push(t3 - t2);
          writeMs.push(t4 - t3);
          totalMs.push(t4 - t0);
          outBytes += node.size;
          outPixels += w * h;
          done++;
        } finally {
          bmp.close();
        }
      } catch (e) {
        if ((e as Error)?.name === 'AbortError') return;
        failed = true;
        throw e;
      }
    }
  };

  const chrome = chromeVersion();
  const when = stampNow();
  try {
    const tAll = performance.now();
    await Promise.all(Array.from({ length: Math.max(1, Math.min(workers, count)) }, () => runOne()));
    const allMs = performance.now() - tAll;
    if (ctx.signal.aborted) {
      ctx.out('Cancelled. Temporary bench files were removed.\n');
      return 130;
    }
    if (!done) throw new CliError('No images finished; the benchmark did not run.');
    const sec = Math.max(allMs / 1000, 1e-6);
    const header = ' decode ms/img   draw ms/img   encode ms/img   write ms/img   total p50   total p99';
    const line =
      `${mean(decodeMs).toFixed(2).padStart(12)} ${mean(drawMs).toFixed(2).padStart(14)} ` +
      `${mean(encodeMs).toFixed(2).padStart(15)} ${mean(writeMs).toFixed(2).padStart(14)} ` +
      `${percentile(totalMs, 50).toFixed(2).padStart(11)} ${percentile(totalMs, 99).toFixed(2).padStart(11)}`;
    ctx.out(
      `Image benchmark: ${done} image${done === 1 ? '' : 's'} (source ${srcW}x${srcH}, max ${maxDim}, WebP quality ${quality}, ${Math.min(workers, count)} worker${Math.min(workers, count) === 1 ? '' : 's'})\n`,
    );
    ctx.out(header + '\n' + line + '\n');
    ctx.out(
      `  ${(done / sec).toFixed(1)} images/s Â· ${(outBytes / 1024 ** 2 / sec).toFixed(2)} MB/s written Â· average output ${formatBytes(outBytes / done)} (${Math.round(outPixels / done / 1000)}k pixels)\n` +
        `  Synthetic source images drawn in memory; webp files went to C:\\system\\bench and were removed. Warm-up was not skipped here because the first image includes real decoder setup.\n` +
        `  Chrome ${chrome} Â· ${when}\n`,
    );
    perf.bench = { name: 'image', at: Date.now(), lines: [`image ${done} x webp q${quality} max ${maxDim} workers ${workers} Chrome ${chrome} ${when}`, header, line] };
    return 0;
  } finally {
    if (failed) ctx.out('The image benchmark stopped because the browser could not finish an image.\n');
    await cleanBench(ctx).catch(() => undefined);
  }
}

// ----------------------------------------------------------------------------- cat

function catSample(lines: number): string {
  const parts: string[] = [];
  for (let i = 0; i < lines; i++) {
    parts.push(`Line ${String(i + 1).padStart(5, '0')}: the quick brown fox jumps over the lazy dog, again and again.`);
  }
  return parts.join('\n') + '\n';
}

async function runCat(ctx: Ctx): Promise<number> {
  const counts = [20, 100, 500, 10_000];
  const dir = await benchDir(ctx);
  await cleanBench(ctx);
  const rows: string[] = ['  lines       bytes   cold ms   warm ms'];
  const chrome = chromeVersion();
  const when = stampNow();
  try {
    for (const n of counts) {
      if (ctx.signal.aborted) break;
      const blob = new Blob([catSample(n)], { type: 'text/plain' });
      const node = await ctx.vfs.writeNewFile({ dirId: dir.id, name: `cat-${n}.txt`, source: blob, mime: 'text/plain' });
      await ctx.vfs.flush();
      const file = await ctx.vfs.openBlob(node);
      const t0 = performance.now();
      const cold = await readFirstLines(file, 5001);
      const coldMs = performance.now() - t0;
      const t1 = performance.now();
      const warm = await readFirstLines(file, 5001);
      const warmMs = performance.now() - t1;
      const want = Math.min(n, 5001);
      if (cold.lines.length !== want || warm.lines.length !== want) {
        throw new CliError(`The cat check read ${cold.lines.length} lines of ${n}; expected ${want}.`);
      }
      rows.push(`${String(n).padStart(7)} ${String(node.size).padStart(11)} ${coldMs.toFixed(2).padStart(9)} ${warmMs.toFixed(2).padStart(9)}`);
    }
  } finally {
    await cleanBench(ctx).catch(() => undefined);
  }
  if (ctx.signal.aborted) {
    ctx.out('Cancelled. Temporary bench files were removed.\n');
    return 130;
  }
  ctx.out('cat path: readFirstLines, the same function cat/type uses (5,000-line print limit, 64 KB -> 4 MB slice growth)\n');
  ctx.out(rows.join('\n') + '\n');
  ctx.out(`  "Cold" is the first read of a freshly written file; "warm" repeats the same read. Chrome ${chrome} Â· ${when}\n`);
  perf.bench = { name: 'cat', at: Date.now(), lines: [...rows, `Chrome ${chrome} ${when}`] };
  return 0;
}

// ----------------------------------------------------------------------------- tree

async function runTree(ctx: Ctx, o: Opts): Promise<number> {
  const wanted = o.files;
  let tree: Tree;
  let rootId: string;
  let label: string;
  let buildMs = 0;
  if (!wanted) {
    const home = ctx.vfs.tree.lookup('/home/user');
    if (!home) throw new CliError('There is no home folder to measure.');
    tree = ctx.vfs.tree;
    rootId = home.id;
    label = 'the live C:\\home\\user tree';
  } else {
    const t0 = performance.now();
    tree = new Tree('bench-root');
    tree.put({ id: 'bench-root', parentId: null, name: '', type: 'dir', size: 0, mime: '', createdAt: 0, modifiedAt: 0, compressed: false });
    const dirCount = Math.min(250, Math.max(1, Math.floor(wanted / 100)));
    const dirIds: string[] = [];
    for (let d = 0; d < dirCount; d++) {
      const id = `bench-dir-${d}`;
      tree.put({
        id,
        parentId: 'bench-root',
        name: `folder-${String(d).padStart(3, '0')}`,
        type: 'dir',
        size: 0,
        mime: '',
        createdAt: 0,
        modifiedAt: 0,
        compressed: false,
      });
      dirIds.push(id);
    }
    for (let i = 0; i < wanted; i++) {
      tree.put({
        id: `bench-file-${i}`,
        parentId: dirIds[i % dirCount]!,
        name: `file-${String(i).padStart(6, '0')}.txt`,
        type: 'file',
        size: 123,
        mime: 'text/plain',
        createdAt: 0,
        modifiedAt: 0,
        compressed: false,
      });
    }
    buildMs = performance.now() - t0;
    rootId = 'bench-root';
    label = `an in-memory tree of ${wanted.toLocaleString('en-US')} entries (same Tree class and walker; no disk reads are involved)`;
  }
  const fakeCtx = { vfs: { tree } } as unknown as Ctx;
  // Warm-up walk, discarded.
  buildTreeLines(fakeCtx, rootId, Infinity);
  const t0 = performance.now();
  const built = buildTreeLines(fakeCtx, rootId, Infinity);
  const ms = performance.now() - t0;
  const t1 = performance.now();
  const firstScreen = built.lines.slice(0, 40).map((l) => sanitize(l)).join('\n') + '\n';
  const screenMs = performance.now() - t1;
  if (!firstScreen.length && built.lines.length) throw new CliError('The tree walk produced no first screen.');
  const chrome = chromeVersion();
  const when = stampNow();
  ctx.out(`Tree: ${label}\n`);
  ctx.out(`  ${built.lines.length.toLocaleString('en-US')} lines, ${built.files.toLocaleString('en-US')} files, ${built.dirs.toLocaleString('en-US')} folders\n`);
  ctx.out(`  walk ${ms.toFixed(1)} ms (warm-up discarded) Â· first screen ${screenMs.toFixed(2)} ms Â· budget: first screen under 500 ms\n`);
  ctx.out('  The 5,000-line viewer limit and the terminal writer are not part of this number.\n');
  if (wanted) ctx.out(`  Building the in-memory tree itself took ${buildMs.toFixed(1)} ms (not counted).\n`);
  ctx.out(`  Chrome ${chrome} Â· ${when}\n`);
  perf.bench = {
    name: 'tree',
    at: Date.now(),
    lines: [`tree ${built.lines.length} lines (files ${built.files}, folders ${built.dirs}) walk ${ms.toFixed(1)} ms first screen ${screenMs.toFixed(2)} ms Chrome ${chrome} ${when}`],
  };
  return 0;
}

// ----------------------------------------------------------------------------- memory / boot

async function addFolders(ctx: Ctx, dir: Inode, count: number): Promise<number> {
  const BATCH = 1000;
  let added = 0;
  for (let start = 0; start < count; start += BATCH) {
    if (ctx.signal.aborted) break;
    const ops: Op[] = [];
    const end = Math.min(count, start + BATCH);
    for (let i = start; i < end; i++) {
      const ts = Date.now();
      ops.push({
        op: 'put',
        node: {
          id: crypto.randomUUID(),
          parentId: dir.id,
          name: `entry-${i}`,
          type: 'dir',
          size: 0,
          mime: '',
          createdAt: ts,
          modifiedAt: ts,
          compressed: false,
        },
      });
    }
    await ctx.vfs.apply(ops);
    added += end - start;
  }
  return added;
}

interface ChromeMemory {
  usedJSHeapSize?: number;
  jsHeapSizeLimit?: number;
}

function coreHeapMB(): number | undefined {
  const m = (performance as Performance & { memory?: ChromeMemory }).memory;
  return typeof m?.usedJSHeapSize === 'number' ? m.usedJSHeapSize / 1024 ** 2 : undefined;
}

async function runMemory(ctx: Ctx, o: Opts): Promise<number> {
  const count = o.files ?? 10_000;
  const dir = await benchDir(ctx);
  await cleanBench(ctx);
  const chrome = chromeVersion();
  const when = stampNow();
  let added = 0;
  let createMs = 0;
  try {
    const t0 = performance.now();
    added = await addFolders(ctx, dir, count);
    await ctx.vfs.flush();
    createMs = performance.now() - t0;
    if (ctx.signal.aborted) {
      ctx.out('Cancelled. Temporary bench entries were removed.\n');
      return 130;
    }
    // Let the browser settle before sampling.
    await sleep(1500);
    // measureUserAgentSpecificMemory is called from the page, which is cross-origin
    // isolated and covers the page and every worker of the origin.
    const isoMB = await ctx.ui.measureMemory();
    const heap = coreHeapMB();
    const main = await ctx.ui.getPerf();
    ctx.out(`Memory benchmark: added ${added.toLocaleString('en-US')} entries (folders, so no blobs were written) under C:\\system\\bench in ${createMs.toFixed(0)} ms\n`);
    ctx.out(
      `  Whole origin (page + workers) ${isoMB !== undefined ? formatMB(isoMB) + ' (measureUserAgentSpecificMemory, measured now)' : 'unavailable in this browser context'}\n`,
    );
    ctx.out(`  Core JS heap                  ${heap !== undefined ? formatMB(heap) + ' (performance.memory, rounded by Chrome)' : 'unavailable in this worker'}\n`);
    if (isoMB === undefined) {
      ctx.out(
        `  Page and workers, last sample ${main.memoryMB !== undefined ? formatMB(main.memoryMB) + ' (background sample)' : 'not measured yet'}\n`,
      );
    }
    ctx.out(`  Idle memory (30 s after the last command) is sampled by the page; type 'memory' then for the official figure.\n`);
    ctx.out(`  Chrome ${chrome} Â· ${when}\n`);
    perf.bench = {
      name: 'memory',
      at: Date.now(),
      lines: [
        `memory entries ${added} createMs ${createMs.toFixed(0)} origin ${isoMB !== undefined ? formatMB(isoMB) : 'unavailable'} heap ${heap !== undefined ? formatMB(heap) : 'unavailable'} main ${main.memoryMB !== undefined ? formatMB(main.memoryMB) : 'not sampled'}`,
      ],
    };
    return 0;
  } finally {
    await cleanBench(ctx).catch(() => undefined);
  }
}

async function runBoot(ctx: Ctx, o: Opts): Promise<number> {
  const count = o.files ?? 1000;
  const dir = await benchDir(ctx);
  await cleanBench(ctx);
  const chrome = chromeVersion();
  const when = stampNow();
  let rows = 0;
  let loadMs = 0;
  let treeMs = 0;
  let added = 0;
  try {
    added = await addFolders(ctx, dir, count);
    await ctx.vfs.flush();
    if (ctx.signal.aborted) {
      ctx.out('Cancelled. Temporary bench entries were removed.\n');
      return 130;
    }
    const t0 = performance.now();
    const all = await loadAllInodes(ctx.vfs.db);
    const t1 = performance.now();
    const tree = new Tree(ROOT_ID);
    tree.load(all);
    const t2 = performance.now();
    rows = all.length;
    loadMs = t1 - t0;
    treeMs = t2 - t1;
    void tree;
  } finally {
    await cleanBench(ctx).catch(() => undefined);
  }
  const total = loadMs + treeMs;
  ctx.out(`Boot index benchmark: ${added.toLocaleString('en-US')} extra entries were added (folders, no blobs), then the boot index load was timed\n`);
  ctx.out(`  IndexedDB read (loadAllInodes)  ${loadMs.toFixed(1)} ms  (${rows.toLocaleString('en-US')} inodes)\n`);
  ctx.out(`  Tree.load (sorted children)      ${treeMs.toFixed(1)} ms\n`);
  ctx.out(`  Total                            ${total.toFixed(1)} ms\n`);
  ctx.out('  This is the index part of boot only: worker start, OPFS journal replay, font load and first paint are not included.\n');
  ctx.out(`  Chrome ${chrome} Â· ${when}\n`);
  perf.bench = {
    name: 'boot',
    at: Date.now(),
    lines: [`boot inodes ${rows} loadAllInodes ${loadMs.toFixed(1)} ms Tree.load ${treeMs.toFixed(1)} ms total ${total.toFixed(1)} ms Chrome ${chrome} ${when}`],
  };
  return 0;
}

// ----------------------------------------------------------------------------- diff engine

async function runDiff(ctx: Ctx, o: Opts): Promise<number> {
  const [{ diffOps }, { annotate }, { coalesce }, { buildSymbolMap }] = await Promise.all([
    import('../engine/diff'),
    import('../engine/intraline'),
    import('../engine/hunks'),
    import('../engine/symbols'),
  ]);
  const runs = Math.max(1, Math.min(50, o.count ?? 20));
  const suite = (label: string, make: () => () => string): { label: string; times: number[]; note: string } => {
    make()(); // warm-up
    const times: number[] = [];
    let note = '';
    for (let i = 0; i < runs; i++) {
      const fn = make();
      const t0 = performance.now();
      note = fn();
      times.push(performance.now() - t0);
    }
    return { label, times, note };
  };
  const edited = (n: number, count: number): string[] => {
    const src = Array.from({ length: n }, (_, i) => `const v${i} = compute(${i % 50});`);
    for (let i = 0; i < count; i++) src[(i * 37) % n] = `const v${(i * 37) % n} = derive(${i});`;
    return src;
  };
  const benchDiff = (a: string[], b: string[]) => (): string => {
    const d = diffOps(a, b);
    annotate(d.ops);
    const hunks = coalesce(d.ops, 3);
    return `${hunks.length} hunk${hunks.length === 1 ? '' : 's'}${d.approximate ? ' (approximate)' : ''}`;
  };
  const cases = [
    suite('500 lines, 10 edits', () => benchDiff(edited(500, 0), edited(500, 10))),
    suite('2,000 lines, 50 edits', () => benchDiff(edited(2000, 0), edited(2000, 50))),
    suite('2,000 lines, rewritten', () => {
      const a = Array.from({ length: 2000 }, (_, i) => `const old${i} = one(${i});`);
      const b = Array.from({ length: 2000 }, (_, i) => `let fresh${i} = two(${i});`);
      return benchDiff(a, b);
    }),
    suite('symbol map, 2,000 lines', () => {
      const src = Array.from({ length: 400 }, (_, i) => `export function fn${i}(a: number, b: string) {\n  const x = a + ${i};\n  return b + x;\n}\n`).join('\n');
      return (): string => {
        const map = buildSymbolMap(src, 'typescript');
        return `${map.symbols.length} symbols`;
      };
    }),
  ];
  if (ctx.signal.aborted) {
    ctx.out('Cancelled. Nothing was measured.\n');
    return 130;
  }
  const chrome = chromeVersion();
  const when = stampNow();
  ctx.out(`Diff engine in the core worker (${runs} run${runs === 1 ? '' : 's'} each, warm-up discarded)\n`);
  ctx.out('  case                       median     worst     result\n');
  for (const c of cases) {
    const sorted = [...c.times].sort((a, b) => a - b);
    const med = sorted[Math.floor(sorted.length / 2)]!;
    ctx.out(`  ${c.label.padEnd(26)} ${med.toFixed(2).padStart(7)} ms ${sorted[sorted.length - 1]!.toFixed(2).padStart(7)} ms   ${c.note}\n`);
  }
  const worst = Math.max(...cases.map((c) => Math.max(...c.times)));
  ctx.out(`\n  Chrome ${chrome} · ${when}\n`);
  ctx.out('  Budgets (section 4): 500-line diff+intra-line+hunks 10 ms; 2,000 lines with 50 edits 50 ms; symbol map 15 ms.\n');
  perf.bench = { name: 'diff', at: Date.now(), lines: [`diff engine runs ${runs} worst ${worst.toFixed(2)} ms Chrome ${chrome} ${when}`] };
  return 0;
}

// ----------------------------------------------------------------------------- entry

export default {
  async run(ctx: Ctx): Promise<number> {
    const o = parseBench(ctx.rawTokens);
    switch (o.cmd) {
      case 'write':
        return runWrite(ctx, o);
      case 'read':
        return runRead(ctx, o);
      case 'image':
        return runImage(ctx, o);
      case 'cat':
        return runCat(ctx);
      case 'tree':
        return runTree(ctx, o);
      case 'memory':
        return runMemory(ctx, o);
      case 'boot':
        return runBoot(ctx, o);
      case 'diff':
        return runDiff(ctx, o);
      default:
        throw new CliError(`Say what to measure: ${USAGE}`);
    }
  },
};
