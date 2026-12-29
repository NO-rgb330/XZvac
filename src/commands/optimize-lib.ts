import type { Ctx } from '../shell/context';
import { CliError, XzError } from '../shell/errors';
import { formatBytes, sanitize } from '../shell/format';
import { basename } from '../shell/paths';
import { imageDimensions, imageEncode } from '../media/image-pool';
import { sniff } from '../media/sniff';
import { freeName, validName } from '../vfs/names';
import { SYS_IDS, type Inode, type Op } from '../vfs/types';
import { blobRefs, newBlobId } from '../vfs/vfs';

/** WebP settings used by optimize and the idle reclaimer (section 15.3/15.4). */
export const WEBP_QUALITY = 0.75;
/** Large enough that optimize never resizes: it only changes the encoding. */
export const WEBP_MAX_DIM = 16_384;
/** Skip rules from section 15.3. */
export const JPEG_MIN_BYTES = 300 * 1024;
export const WEBP_MIN_BYTES = 500 * 1024;
/** A result must be at least this much smaller, or the original is kept. */
export const MIN_SAVING = 0.1;

export interface Candidate {
  node: Inode;
  path: string;
  mime: string;
}

export interface ReclaimResult {
  before: Inode;
  after: Inode;
  saved: number;
}

function isCandidateMime(mime: string): boolean {
  return mime === 'image/jpeg' || mime === 'image/png' || mime === 'image/webp';
}

/** Animated PNGs carry an acTL chunk; animated WebPs carry an ANIM chunk. A canvas keeps one frame. */
function looksAnimated(mime: string, head: Uint8Array): boolean {
  const ascii = (from: number, text: string): boolean => {
    for (let i = from; i + text.length <= head.length; i++) {
      let ok = true;
      for (let j = 0; j < text.length; j++) {
        if (head[i + j] !== text.charCodeAt(j)) {
          ok = false;
          break;
        }
      }
      if (ok) return true;
    }
    return false;
  };
  if (mime === 'image/png') return ascii(8, 'acTL');
  if (mime === 'image/webp') return ascii(12, 'ANIM');
  return false;
}

interface Inspected {
  mime: string;
  head: Uint8Array;
}

async function inspect(ctx: Ctx, node: Inode): Promise<Inspected | undefined> {
  try {
    const file = await ctx.vfs.openBlob(node);
    const buf = await file.slice(0, 65_536).arrayBuffer();
    const head = new Uint8Array(buf);
    const mime = sniff(head) ?? (node.mime.startsWith('image/') ? node.mime : '');
    return { mime, head };
  } catch {
    return undefined;
  }
}

/** True when the file should be considered for WebP conversion under the section 15.3 skip rules. */
function eligible(node: Inode, info: Inspected): boolean {
  if (node.type !== 'file' || !node.blobId) return false;
  if (node.compressed) return false;
  if (!isCandidateMime(info.mime)) return false;
  if (info.mime === 'image/jpeg' && node.size < JPEG_MIN_BYTES) return false;
  if (info.mime === 'image/webp' && node.size < WEBP_MIN_BYTES) return false;
  if (looksAnimated(info.mime, info.head)) return false;
  return true;
}

/** Walk a folder and return the image files that could be converted to WebP. */
export async function collectCandidates(ctx: Ctx, folderPath: string): Promise<Candidate[]> {
  const root = ctx.vfs.tree.lookup(folderPath);
  if (!root) throw new XzError('notFound', folderPath);
  if (root.type !== 'dir') throw new XzError('notDir', folderPath);
  const all = ctx.vfs.tree.descendants(root.id);
  const out: Candidate[] = [];
  for (const node of all) {
    if (node.type !== 'file' || !node.blobId) continue;
    const name = node.name;
    const lower = name.toLowerCase();
    // Cheap extension filter before reading any header bytes.
    if (!/\.(jpe?g|jfif|png|webp)$/.test(lower) && !(node.mime === 'image/jpeg' || node.mime === 'image/png' || node.mime === 'image/webp')) continue;
    const info = await inspect(ctx, node);
    if (!info || !eligible(node, info)) continue;
    out.push({ node, path: ctx.vfs.tree.pathOf(node.id), mime: info.mime });
  }
  return out;
}

/** Short "412 MB" style size for the dry-run sentence. */
export function mbText(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 10 * 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

export interface Encoded {
  out: Blob;
  srcWidth: number;
  srcHeight: number;
  width: number;
  height: number;
}

/** Encode one file to WebP without resizing it. */
export async function encodeWebp(ctx: Ctx, node: Inode): Promise<Encoded> {
  const file = await ctx.vfs.openBlob(node);
  const dims = await imageDimensions(file);
  const out = await imageEncode(file, 'image/webp', WEBP_QUALITY, WEBP_MAX_DIM, dims);
  if (out.type !== 'image/webp') throw new Error("This browser can't write WebP.");
  const scale = Math.min(1, WEBP_MAX_DIM / Math.max(dims.width, dims.height));
  return {
    out,
    srcWidth: dims.width,
    srcHeight: dims.height,
    width: Math.max(1, Math.round(dims.width * scale)),
    height: Math.max(1, Math.round(dims.height * scale)),
  };
}

function randomSample<T>(items: T[], count: number): T[] {
  const copy = [...items];
  const rand = new Uint32Array(1);
  for (let i = 0; i < count && i < copy.length; i++) {
    crypto.getRandomValues(rand);
    const j = i + (rand[0]! % (copy.length - i));
    const a = copy[i]!;
    copy[i] = copy[j]!;
    copy[j] = a;
  }
  return copy.slice(0, count);
}

export async function dryRun(ctx: Ctx, folderPath: string): Promise<number> {
  const candidates = await collectCandidates(ctx, folderPath);
  if (!candidates.length) {
    ctx.out('  No images here could be converted to WebP.\nNothing was changed.\n');
    return 0;
  }
  let totalBefore = 0;
  for (const c of candidates) totalBefore += c.node.size;

  const sample = randomSample(candidates, 6);
  let sampleBefore = 0;
  let sampleAfter = 0;
  let sampled = 0;
  for (const c of sample) {
    if (ctx.signal.aborted) break;
    try {
      const enc = await encodeWebp(ctx, c.node);
      sampleBefore += c.node.size;
      // A sample whose WebP copy is not smaller counts as "no saving".
      sampleAfter += Math.min(c.node.size, enc.out.size);
      sampled++;
    } catch {
      /* an image that cannot be encoded is skipped from the estimate */
    }
  }
  if (!sampled || sampleBefore === 0) {
    throw new CliError('I could not encode a single sample image, so there is no honest estimate to give. Nothing was changed.');
  }
  const ratio = sampleAfter / sampleBefore;
  const estAfter = Math.round(totalBefore * ratio);
  const estSaved = Math.max(0, totalBefore - estAfter);
  ctx.out(`  ${candidates.length} image${candidates.length === 1 ? '' : 's'} could be converted to WebP.\n`);
  ctx.out(`  Now ${mbText(totalBefore)}  ->  about ${mbText(estAfter)}  (saves about ${mbText(estSaved)})\n`);
  ctx.out(`  Estimate from encoding a random sample of ${sampled} image${sampled === 1 ? '' : 's'}; actual savings will differ.\n`);
  ctx.out('  Note: photo details such as location and camera data would be removed.\n');
  ctx.out('Nothing was changed.\n');
  return 0;
}

/**
 * Write the converted bytes and publish both changes in ONE journal record: the old inode is
 * copied to the trash (still pointing at the original blob) and the live inode is repointed at
 * the new WebP blob, renamed and marked compressed.
 */
async function commitConverted(ctx: Ctx, cand: Candidate, out: Blob): Promise<ReclaimResult> {
  const vfs = ctx.vfs;
  const trash = vfs.tree.get(SYS_IDS.trash) ?? vfs.tree.lookup('/system/trash');
  if (!trash || trash.type !== 'dir') throw new CliError('The trash folder is missing. Run fsck.');
  const release = vfs.quota.reserve(out.size);
  const blobId = newBlobId();
  let written = 0;
  let done = false;
  try {
    written = await vfs.io.write(blobId, out);
    if (written !== out.size) throw new Error('the converted image changed while it was being saved');
    const cur = vfs.tree.get(cand.node.id);
    if (!cur || cur.type !== 'file' || cur.blobId !== cand.node.blobId || !cur.parentId) {
      throw new CliError(`'${cand.node.name}' changed while it was being optimized. Left it alone.`);
    }
    const parentId = cur.parentId;
    const oldName = basename(cand.path) || cur.name;
    const dot = oldName.lastIndexOf('.');
    const stem = dot > 0 ? oldName.slice(0, dot) : oldName;
    const wanted = `${stem}.webp`;
    if (!validName(wanted)) throw new CliError(`'${wanted}' can't be used as a name.`);
    const newName = freeName(wanted, (n) => {
      const hit = vfs.tree.childByName(parentId, n);
      return hit !== undefined && hit.id !== cur.id;
    });
    const trashName = freeName(oldName, (n) => vfs.tree.has(trash.id, n));
    const now = Date.now();
    const trashed: Inode = {
      ...cur,
      id: crypto.randomUUID(),
      parentId: trash.id,
      name: trashName,
      createdAt: now,
      modifiedAt: now,
      trashedFrom: cand.path,
      trashedAt: now,
    };
    const next: Inode = {
      ...cur,
      name: newName,
      size: written,
      mime: 'image/webp',
      modifiedAt: now,
      blobId,
      compressed: true,
    };
    delete next.contentHash;
    const ops: Op[] = [
      { op: 'put', node: trashed },
      { op: 'put', node: next },
    ];
    await vfs.apply(ops);
    done = true;
    return { before: cur, after: next, saved: cur.size - written };
  } finally {
    release(done ? written : 0);
    if (!done) await vfs.io.remove(blobId).catch(() => undefined);
  }
}

/** Verify that a converted blob decodes to the dimensions we asked for (section 15.4 step 4). */
async function verified(enc: Encoded): Promise<boolean> {
  try {
    const dims = await imageDimensions(enc.out);
    return dims.width === enc.width && dims.height === enc.height;
  } catch {
    return false;
  }
}

export interface OptimizeOptions {
  yes: boolean;
}

export async function optimizeFolder(ctx: Ctx, folderPath: string, opts: OptimizeOptions): Promise<number> {
  const candidates = await collectCandidates(ctx, folderPath);
  if (!candidates.length) {
    ctx.out('  No images here could be converted to WebP.\nNothing was changed.\n');
    return 0;
  }
  candidates.sort((a, b) => b.node.size - a.node.size);
  let totalBefore = 0;
  for (const c of candidates) totalBefore += c.node.size;
  ctx.out('Note: converting removes photo details such as location and camera data, and may remove colour profiles and animation.\n');
  const ok = opts.yes
    ? true
    : await ctx.ui.confirm(
        `Convert ${candidates.length} image${candidates.length === 1 ? '' : 's'} to WebP? The originals move to the trash. (y/N)`,
      );
  if (!ok) {
    ctx.out('Nothing was changed.\n');
    return 0;
  }

  let converted = 0;
  let kept = 0;
  let failed = 0;
  let beforeSum = 0;
  let afterSum = 0;
  const lines: string[] = [];
  for (const cand of candidates) {
    if (ctx.signal.aborted) {
      ctx.out('Cancelled. Images converted so far are listed above.\n');
      break;
    }
    const cur = ctx.vfs.tree.get(cand.node.id);
    if (!cur || cur.type !== 'file' || cur.blobId !== cand.node.blobId) continue;
    let enc: Encoded;
    try {
      enc = await encodeWebp(ctx, cur);
    } catch (e) {
      failed++;
      ctx.out(`  ${sanitize(cur.name)}: skipped (${sanitize((e as Error)?.message ?? String(e))})\n`);
      continue;
    }
    if (enc.out.size >= cur.size * (1 - MIN_SAVING)) {
      kept++;
      continue;
    }
    if (!(await verified(enc))) {
      kept++;
      continue;
    }
    try {
      const res = await commitConverted(ctx, cand, enc.out);
      converted++;
      beforeSum += res.before.size;
      afterSum += res.after.size;
      lines.push(`  ${sanitize(res.before.name)}  ->  ${sanitize(res.after.name)}   ${formatBytes(res.before.size)} -> ${formatBytes(res.after.size)}\n`);
    } catch (e) {
      failed++;
      const msg = e instanceof CliError || e instanceof XzError ? e.message : `could not be saved (${(e as Error)?.message ?? String(e)})`;
      ctx.out(`  ${sanitize(cur.name)}: skipped (${sanitize(msg)})\n`);
      if (e instanceof XzError && e.kind === 'noSpace') break;
    }
  }
  if (lines.length) ctx.out(lines.join(''));
  if (converted === 0 && failed === 0) {
    ctx.out(`Nothing was converted. All ${kept} image${kept === 1 ? '' : 's'} were already as small as WebP would make them, or not at least 10% smaller.\n`);
    return 0;
  }
  if (converted > 0) {
    const saved = beforeSum - afterSum;
    ctx.out(
      `Converted ${converted} image${converted === 1 ? '' : 's'}: ${formatBytes(beforeSum)} -> ${formatBytes(afterSum)} (saved ${formatBytes(saved)}).\n`,
    );
  }
  if (kept > 0) ctx.out(`Kept ${kept} image${kept === 1 ? '' : 's'} as ${kept === 1 ? 'it was' : 'they were'} (the WebP copy was not at least 10% smaller).\n`);
  if (failed > 0) ctx.out(`${failed} image${failed === 1 ? '' : 's'} could not be converted.\n`);
  if (converted > 0) {
    const t = trashReport(ctx);
    if (t.total > 0) {
      ctx.out(
        `The originals are in the trash, which still holds ${formatBytes(t.total)}. 'trash empty' would free about ${formatBytes(t.freeable)} now` +
          (t.freeable < t.total ? ' (checkpoints that still use the same bytes keep the rest).\n' : '.\n'),
      );
    }
  }
  return 0;
}

/** What the trash holds and how much emptying it would actually free right now. */
export function trashReport(ctx: Ctx): { total: number; freeable: number } {
  const vfs = ctx.vfs;
  const trash = vfs.tree.get(SYS_IDS.trash);
  if (!trash) return { total: 0, freeable: 0 };
  const nodes = [trash, ...vfs.tree.descendants(trash.id)];
  let total = 0;
  for (const n of nodes) if (n.type === 'file') total += n.size;
  // References from live files outside the trash and from checkpoints keep a blob alive.
  const refs = blobRefs(vfs.tree.all(), vfs.snapshots);
  for (const n of nodes) {
    if (n.type !== 'file' || !n.blobId) continue;
    const c = (refs.get(n.blobId) ?? 0) - 1;
    if (c <= 0) refs.delete(n.blobId);
    else refs.set(n.blobId, c);
  }
  const seen = new Set<string>();
  let freeable = 0;
  for (const n of nodes) {
    if (n.type !== 'file' || !n.blobId || seen.has(n.blobId)) continue;
    if (refs.has(n.blobId)) continue;
    seen.add(n.blobId);
    freeable += n.size;
  }
  return { total, freeable };
}

/**
 * Idle reclaimer (optimize.auto = on): convert the largest eligible image under C:\home\user.
 * Returns undefined when there is nothing left to do.
 */
export async function reclaimOne(ctx: Ctx): Promise<ReclaimResult | undefined> {
  const home = ctx.vfs.tree.lookup('/home/user');
  if (!home) return undefined;
  let candidates: Candidate[];
  try {
    candidates = await collectCandidates(ctx, '/home/user');
  } catch {
    return undefined;
  }
  if (!candidates.length) return undefined;
  candidates.sort((a, b) => b.node.size - a.node.size);
  let tried = 0;
  for (const cand of candidates) {
    if (tried >= 3) break;
    const cur = ctx.vfs.tree.get(cand.node.id);
    if (!cur || cur.type !== 'file' || cur.blobId !== cand.node.blobId) continue;
    tried++;
    try {
      const enc = await encodeWebp(ctx, cur);
      if (enc.out.size >= cur.size * (1 - MIN_SAVING)) continue;
      if (!(await verified(enc))) continue;
      return await commitConverted(ctx, cand, enc.out);
    } catch {
      /* try the next largest image */
    }
  }
  return undefined;
}
