import type { Ctx } from '../shell/context';
import { changedFiles, diffLines, diffStat, blobMap, ruleSummary, fallbackMessage, unifiedDiff, type DiffStat, type FileChange } from '../lib/diff';
import { SYS_IDS } from '../vfs/types';

/** Text files bigger than this are summarised as binary/too large without a line diff. */
export const DIFF_TEXT_LIMIT = 2 * 1024 * 1024;

export interface ChangeRow {
  change: FileChange;
  display: string;
  stat: DiffStat | undefined;
  /** Short mechanical description of the change (never from a model). */
  what: string;
  /** Unified diff text when both sides are small text files. */
  diff: string | undefined;
  binary: boolean;
  tooLarge: boolean;
}

export interface SummaryData {
  rows: ChangeRow[];
  added: number;
  removed: number;
  before: Record<string, string>;
  after: Record<string, string>;
  /** Rule-based walkthrough lines (always available, model not needed). */
  walkthrough: string[];
  draftMessage: string;
  hasSnapshot: boolean;
  snapshotAt: number | undefined;
  complete: boolean;
}

function linesOfText(text: string): string[] {
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

/** Decode a blob as text for diffing. Returns undefined for binary or oversized blobs. */
export async function blobText(ctx: Ctx, blobId: string, size: number): Promise<{ text: string } | { binary: boolean; tooLarge: boolean } | undefined> {
  if (size > DIFF_TEXT_LIMIT) return { binary: false, tooLarge: true };
  let file: File;
  try {
    file = await ctx.vfs.io.open(blobId);
  } catch {
    return undefined;
  }
  const bytes = new Uint8Array(await file.slice(0, Math.min(size, 4096)).arrayBuffer());
  if (bytes.includes(0)) return { binary: true, tooLarge: false };
  const all = new Uint8Array(await file.arrayBuffer());
  return { text: new TextDecoder('utf-8', { fatal: false }).decode(all) };
}

export async function computeSummary(ctx: Ctx): Promise<SummaryData> {
  const vfs = ctx.vfs;
  const home = vfs.tree.get(SYS_IDS.user) ?? vfs.tree.lookup('/home/user');
  const after: Record<string, string> = {};
  const sizes = new Map<string, number>();
  if (home) {
    for (const n of [home, ...vfs.tree.descendants(home.id)]) {
      if (n.type !== 'file' || !n.blobId) continue;
      const path = vfs.tree.pathOf(n.id);
      after[path] = n.blobId;
      sizes.set(path, n.size);
    }
  }
  const snap = vfs.snapshots.at(-1);
  const before = snap ? blobMap(snap.files) : {};
  const changes = changedFiles(before, after);
  const rows: ChangeRow[] = [];
  let totalAdded = 0;
  let totalRemoved = 0;

  for (const change of changes) {
    const fromPath: string = (change.kind === 'renamed' ? change.from : change.path) ?? change.path;
    const oldBlob = change.kind === 'added' ? undefined : snap?.files[fromPath]?.blobId ?? before[fromPath];
    const oldSize = change.kind === 'added' ? 0 : snap?.files[fromPath]?.size ?? 0;
    const newBlob = change.kind === 'deleted' ? undefined : after[change.path];
    const newSize = change.kind === 'deleted' ? 0 : sizes.get(change.path) ?? 0;
    const oldRead = oldBlob ? await blobText(ctx, oldBlob, oldSize) : undefined;
    const newRead = newBlob ? await blobText(ctx, newBlob, newSize) : undefined;
    const oldUnreadable = oldBlob !== undefined && oldRead === undefined;
    const newUnreadable = newBlob !== undefined && newRead === undefined;
    let binary = false;
    let tooLarge = false;
    if (oldRead && 'binary' in oldRead) {
      binary ||= oldRead.binary;
      tooLarge ||= oldRead.tooLarge;
    }
    if (newRead && 'binary' in newRead) {
      binary ||= newRead.binary;
      tooLarge ||= newRead.tooLarge;
    }
    let stat: DiffStat | undefined;
    let what = '';
    let diff: string | undefined;
    const oldLines = oldRead && 'text' in oldRead ? linesOfText(oldRead.text) : undefined;
    const newLines = newRead && 'text' in newRead ? linesOfText(newRead.text) : undefined;
    const oldName = fromPath ?? change.path;
    const newName = change.path;
    if (change.kind === 'added') {
      what = oldUnreadable || newUnreadable ? 'Added (contents unavailable)' : binary ? 'New binary file' : tooLarge ? 'New large file' : 'New file';
      if (newLines) {
        stat = { added: newLines.length, removed: 0, ranges: newLines.length ? `1-${newLines.length}` : '' };
        diff = unifiedDiff('/dev/null', newName, [], newLines, 3);
      } else stat = { added: 0, removed: 0, ranges: '' };
    } else if (change.kind === 'deleted') {
      what = binary ? 'Binary file removed' : tooLarge ? 'Large file removed' : 'File removed';
      if (oldLines) {
        stat = { added: 0, removed: oldLines.length, ranges: oldLines.length ? `1-${oldLines.length}` : '' };
        diff = unifiedDiff(oldName, '/dev/null', oldLines, [], 3);
      } else stat = { added: 0, removed: 0, ranges: '' };
    } else if (oldLines && newLines) {
      const hunks = diffLines(oldLines, newLines);
      stat = diffStat(hunks);
      diff = unifiedDiff(oldName, newName, oldLines, newLines, 3);
      what = change.kind === 'renamed' ? `Renamed from ${fromPath}` : hunks.length ? 'Changed' : 'Renamed (same text)';
      if (hunks.length === 0) stat = { added: 0, removed: 0, ranges: '' };
    } else {
      stat = { added: 0, removed: 0, ranges: '' };
      what = binary ? 'Binary file changed' : tooLarge ? 'Large file changed' : 'Content changed (not text)';
    }
    totalAdded += stat.added;
    totalRemoved += stat.removed;
    rows.push({ change, display: change.path, stat, what, diff, binary, tooLarge });
  }

  const stats = new Map<string, DiffStat>();
  for (const r of rows) if (r.stat) stats.set(r.change.path, r.stat);
  return {
    rows,
    added: totalAdded,
    removed: totalRemoved,
    before,
    after,
    walkthrough: ruleSummary(changes, stats),
    draftMessage: fallbackMessage(changes.map((c) => ({ path: c.path, kind: c.kind }))),
    hasSnapshot: !!snap,
    snapshotAt: snap?.at,
    complete: true,
  };
}

/** Changed lines with one line of context, capped for a model prompt (~2,500 tokens). */
export function diffPrompt(rows: ChangeRow[], cap = 9000): string {
  let out = '';
  for (const r of rows) {
    if (!r.diff) {
      out += `--- ${r.change.kind}: ${r.display}${r.binary ? ' (binary)' : r.tooLarge ? ' (large)' : ''}\n`;
      continue;
    }
    const lines = r.diff.split('\n');
    let kept = 0;
    for (const line of lines) {
      const isChange = line.startsWith('+') || line.startsWith('-') || line.startsWith('@@') || line.startsWith('---') || line.startsWith('+++');
      if (!isChange && line.startsWith(' ')) {
        // Keep only one line of context: every second context line is dropped.
        kept++;
        if (kept % 2 === 0) continue;
      } else kept = 0;
      out += line + '\n';
      if (out.length > cap) return out.slice(0, cap) + '\n[diff truncated]\n';
    }
  }
  return out;
}
