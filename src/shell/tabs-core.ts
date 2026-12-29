/**
 * Core-side helpers for the Notepad, Media player and Summariser tabs. Loaded lazily
 * from the core worker so these features do not grow the core worker bundle.
 */
import type { Ctx } from './context';
import type {
  TabCommitResult,
  TabMediaFile,
  TabOpenMedia,
  TabReadText,
  TabSnapshotInfo,
  TabSummaryResult,
  TabTextFile,
  TabWriteText,
} from './protocol';
import type { Vfs } from '../vfs/vfs';
import type { Inode } from '../vfs/types';
import { SYS_IDS } from '../vfs/types';
import { validName } from '../vfs/names';
import { loadText } from '../commands/textutil';

const HOME_DIR = '/home/user';
const TAB_TEXT_LIMIT = 8 * 1024 * 1024;
const TAB_READ_ONLY_OVER = 2 * 1024 * 1024;
const TEXT_EXT = /\.(txt|text|md|markdown|json|jsonc|csv|tsv|log|ini|cfg|conf|yml|yaml|toml|xml|html?|css|scss|less|js|mjs|cjs|ts|tsx|jsx|py|rb|go|rs|c|h|cc|cpp|hpp|java|kt|swift|php|sh|bash|zsh|bat|cmd|ps1|sql|srt|vtt|xzc)$/i;
const TEXT_MIME = /^(text\/|application\/(json|xml|javascript|x-sh|toml|yaml|x-yaml|sql))/i;
const AUDIO_EXT = /\.(mp3|wav|wave|ogg|oga|m4a|aac|flac|opus|weba?)$/i;
const VIDEO_EXT = /\.(mp4|m4v|webm|ogv|mov|mkv)$/i;
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|avif|svg|ico)$/i;
const KIND_MIME: Record<string, string> = {
  mp3: 'audio/mpeg', wav: 'audio/wav', wave: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', m4a: 'audio/mp4', aac: 'audio/aac',
  flac: 'audio/flac', opus: 'audio/ogg', weba: 'audio/webm', webm: 'video/webm', mp4: 'video/mp4', m4v: 'video/mp4',
  ogv: 'video/ogg', mov: 'video/quicktime', mkv: 'video/x-matroska', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', avif: 'image/avif', svg: 'image/svg+xml', ico: 'image/x-icon',
};

type MediaKind = 'audio' | 'video' | 'image';

function mediaKind(node: Inode): MediaKind | undefined {
  const mime = (node.mime || '').toLowerCase();
  if (mime.startsWith('video/') || VIDEO_EXT.test(node.name)) return 'video';
  if (mime.startsWith('audio/') || AUDIO_EXT.test(node.name)) return 'audio';
  if (mime.startsWith('image/') || IMAGE_EXT.test(node.name)) return 'image';
  return undefined;
}

function mediaMime(node: Inode, kind: MediaKind): string {
  if (node.mime && node.mime !== 'application/octet-stream') return node.mime;
  const ext = node.name.slice(node.name.lastIndexOf('.') + 1).toLowerCase();
  return KIND_MIME[ext] ?? `${kind}/unknown`;
}

/** Resolve a path sent by a tool tab: only real files/folders under /home/user. */
function tabNode(vfs: Vfs, path: string): Inode | undefined {
  if (!vfs || typeof path !== 'string' || !path.startsWith(HOME_DIR + '/')) return undefined;
  if (path.includes('..') || path.includes('\\') || path.includes('\0')) return undefined;
  return vfs.tree.lookup(path) ?? undefined;
}

function homeDir(vfs: Vfs): Inode | undefined {
  return vfs.tree.get(SYS_IDS.user) ?? vfs.tree.lookup(HOME_DIR);
}

function encodeTabText(text: string, eol: '\n' | '\r\n', bom: boolean): Uint8Array {
  const normalised = text.replace(/\r\n/g, '\n');
  const body = new TextEncoder().encode(eol === '\r\n' ? normalised.replaceAll('\n', '\r\n') : normalised);
  if (!bom) return body;
  const out = new Uint8Array(body.length + 3);
  out.set([0xef, 0xbb, 0xbf], 0);
  out.set(body, 3);
  return out;
}

function tabSnapshotList(vfs: Vfs): TabSnapshotInfo[] {
  return vfs.snapshots
    .slice(-20)
    .reverse()
    .map((s) => ({ id: s.id, message: s.message, at: s.at, files: Object.keys(s.files).length }));
}

export async function tabListText(vfs: Vfs | null): Promise<TabTextFile[]> {
  if (!vfs) return [];
  const home = homeDir(vfs);
  if (!home) return [];
  const out: TabTextFile[] = [];
  for (const n of vfs.tree.descendants(home.id)) {
    if (n.type !== 'file') continue;
    if (!TEXT_EXT.test(n.name) && !TEXT_MIME.test(n.mime || '')) continue;
    out.push({ path: vfs.tree.pathOf(n.id), name: n.name, size: n.size, readOnly: n.size > TAB_READ_ONLY_OVER });
  }
  out.sort((a, b) => a.path.localeCompare(b.path));
  return out.slice(0, 500);
}

export async function tabReadText(vfs: Vfs | null, path: string): Promise<TabReadText> {
  if (!vfs) return { ok: false, error: 'XZvac storage is not open.' };
  const node = tabNode(vfs, path);
  if (!node) return { ok: false, error: `No file called '${path.replace(/^\/home\/user\//, '')}'.` };
  if (node.type !== 'file') return { ok: false, error: `'${node.name}' is a folder.` };
  if (node.size > TAB_TEXT_LIMIT) {
    return { ok: false, error: `'${node.name}' is too big to edit here (over 8 MB). Use 'more ${node.name}' in the command line.` };
  }
  try {
    const tf = await loadText(vfs, node, { maxBytes: TAB_TEXT_LIMIT });
    return { ok: true, path, name: node.name, text: tf.text, eol: tf.eol, bom: tf.bom, readOnly: node.size > TAB_READ_ONLY_OVER, size: node.size };
  } catch (e) {
    return { ok: false, error: (e as Error)?.message ?? String(e) };
  }
}

export async function tabWriteText(
  vfs: Vfs | null,
  path: string | null,
  name: string,
  text: string,
  eol: '\n' | '\r\n',
  bom: boolean,
): Promise<TabWriteText> {
  if (!vfs) return { ok: false, error: 'XZvac storage is not open.' };
  const safeEol: '\n' | '\r\n' = eol === '\r\n' ? '\r\n' : '\n';
  let blob: Blob;
  try {
    const bytes = encodeTabText(text, safeEol, bom);
    blob = new Blob([bytes as unknown as BlobPart], { type: 'text/plain' });
  } catch (e) {
    return { ok: false, error: (e as Error)?.message ?? String(e) };
  }
  try {
    if (path) {
      const node = tabNode(vfs, path);
      if (!node) return { ok: false, error: `No file called '${path.replace(/^\/home\/user\//, '')}'.` };
      if (node.type !== 'file') return { ok: false, error: `'${node.name}' is a folder.` };
      if (node.size > TAB_READ_ONLY_OVER) return { ok: false, error: `'${node.name}' is over 2 MB, so it opens read-only.` };
      const updated = await vfs.replaceContent(node, blob, { mime: 'text/plain' });
      await vfs.flush().catch(() => undefined);
      return { ok: true, path: vfs.tree.pathOf(updated.id), name: updated.name, size: updated.size };
    }
    const clean = (name ?? '').trim();
    if (!clean) return { ok: false, error: 'Type a file name first.' };
    if (!validName(clean)) {
      return { ok: false, error: "That name can't be used. Avoid \\ / : * ? \" < > | and keep it under 255 characters." };
    }
    const home = homeDir(vfs);
    if (!home) return { ok: false, error: 'The home folder is missing.' };
    if (vfs.tree.lookup(`${HOME_DIR}/${clean}`)) {
      return { ok: false, error: `A file called '${clean}' already exists. Open it from the list instead.` };
    }
    const created = await vfs.writeNewFile({ dirId: home.id, name: clean, source: blob, mime: 'text/plain' });
    await vfs.flush().catch(() => undefined);
    return { ok: true, path: vfs.tree.pathOf(created.id), name: created.name, size: created.size };
  } catch (e) {
    return { ok: false, error: (e as Error)?.message ?? 'The file could not be saved.' };
  }
}

export async function tabListMedia(vfs: Vfs | null): Promise<TabMediaFile[]> {
  if (!vfs) return [];
  const home = homeDir(vfs);
  if (!home) return [];
  const out: TabMediaFile[] = [];
  for (const n of vfs.tree.descendants(home.id)) {
    if (n.type !== 'file') continue;
    const kind = mediaKind(n);
    if (!kind) continue;
    out.push({ path: vfs.tree.pathOf(n.id), name: n.name, size: n.size, mime: mediaMime(n, kind), kind });
  }
  out.sort((a, b) => a.path.localeCompare(b.path));
  return out.slice(0, 500);
}

export async function tabOpenMedia(vfs: Vfs | null, path: string): Promise<TabOpenMedia> {
  if (!vfs) return { ok: false, error: 'XZvac storage is not open.' };
  const node = tabNode(vfs, path);
  if (!node || node.type !== 'file') return { ok: false, error: `No media file called '${path.replace(/^\/home\/user\//, '')}'.` };
  const kind = mediaKind(node);
  if (!kind) return { ok: false, error: `'${node.name}' is not audio, video or an image.` };
  try {
    const blob = await vfs.openBlob(node);
    return { ok: true, name: node.name, mime: mediaMime(node, kind), kind, blob };
  } catch (e) {
    return { ok: false, error: (e as Error)?.message ?? 'The file could not be opened.' };
  }
}

export async function tabSummary(vfs: Vfs | null, makeCtx: () => Ctx): Promise<TabSummaryResult> {
  const empty: TabSummaryResult = {
    ok: false, text: '', draft: '', hasChanges: false, hasSnapshot: false, filesChanged: 0, added: 0, removed: 0,
    walkthrough: [], issues: [], snapshots: [], at: Date.now(),
  };
  if (!vfs) return { ...empty, text: 'XZvac storage is not open.\n' };
  try {
    const [{ computeSummary }, { possibleIssues, formatCounts }] = await Promise.all([
      import('../commands/summary-lib'),
      import('../lib/diff'),
    ]);
    const data = await computeSummary(makeCtx());
    const pad = (s: string, n: number): string => (s.length >= n ? s.slice(0, n - 1) + '~' : s.padEnd(n));
    const shown = (p: string): string => p.replace(/^\/home\/user\/?/, '').replaceAll('/', '\\') || '(home)';
    const snaps = tabSnapshotList(vfs);
    if (!data.rows.length) {
      const lines: string[] = [];
      if (!data.hasSnapshot) lines.push('No checkpoint yet. Saving one will make later summaries compare against it.', '');
      lines.push('Nothing changed since the last checkpoint. Working tree matches it.');
      return { ...empty, ok: true, text: lines.join('\n') + '\n', hasChanges: false, hasSnapshot: data.hasSnapshot, snapshots: snaps, at: Date.now() };
    }
    const lines: string[] = [];
    if (!data.hasSnapshot) lines.push('No checkpoint yet, so every file counts as new.', '');
    lines.push(`${data.rows.length} file${data.rows.length === 1 ? '' : 's'} changed, ${formatCounts({ added: data.added, removed: data.removed })}`, '');
    lines.push(`  ${pad('FILE', 26)} ${pad('CHANGE', 10)} ${pad('LINES', 21)} WHAT`);
    for (const r of data.rows.slice(0, 200)) {
      const st = r.stat;
      let linesCell = '(not counted)';
      if (st) {
        if (r.binary || r.tooLarge) linesCell = r.binary ? '(binary)' : '(large file)';
        else {
          const counts = formatCounts(st);
          if (r.change.kind === 'added') linesCell = `1-${Math.max(1, st.added)} (${counts})`;
          else if (r.change.kind === 'deleted') linesCell = `1-${Math.max(1, st.removed)} (${counts})`;
          else linesCell = `${st.ranges || '-'} (${counts})`;
        }
      }
      lines.push(`  ${pad(shown(r.change.path), 26)} ${pad(r.change.kind, 10)} ${pad(linesCell, 21)} ${r.what}`);
    }
    if (data.rows.length > 200) lines.push(`  ...and ${data.rows.length - 200} more files.`);
    const issues = possibleIssues(
      data.rows.map((r) => ({
        path: r.change.path,
        kind: r.change.kind,
        ...(r.change.from !== undefined ? { from: r.change.from } : {}),
        ...(r.diff !== undefined ? { diff: r.diff } : {}),
        binary: r.binary,
        tooLarge: r.tooLarge,
      })),
    );
    lines.push('', 'Walkthrough (rule-based suggestion; may be wrong)');
    if (data.walkthrough.length) for (const w of data.walkthrough) lines.push(`  ${w}`);
    else lines.push('  (no words for this change)');
    lines.push('', 'Possible issues (rule-based hint; may be wrong)');
    if (issues.length) for (const issue of issues) lines.push(`  ${issue}`);
    else lines.push('  none found by the simple rule check');
    lines.push('', 'Suggested checkpoint message', `  ${data.draftMessage}`);
    return {
      ok: true,
      text: lines.join('\n') + '\n',
      draft: data.draftMessage,
      hasChanges: true,
      hasSnapshot: data.hasSnapshot,
      filesChanged: data.rows.length,
      added: data.added,
      removed: data.removed,
      walkthrough: data.walkthrough,
      issues,
      snapshots: snaps,
      at: Date.now(),
    };
  } catch (e) {
    return { ...empty, text: `The summariser could not read your files: ${(e as Error)?.message ?? String(e)}\n` };
  }
}

export async function tabCommit(vfs: Vfs | null, message: string): Promise<TabCommitResult> {
  if (!vfs) return { ok: false, error: 'XZvac storage is not open.' };
  const msg = (message ?? '').replace(/\s+/g, ' ').trim();
  if (!msg) return { ok: false, error: 'Type a message for the checkpoint.' };
  if (msg.length > 200) return { ok: false, error: 'Keep the message under 200 characters.' };
  try {
    const snap = await vfs.saveSnapshot(msg);
    await vfs.flush().catch(() => undefined);
    return { ok: true, id: snap.id, message: msg, files: Object.keys(snap.files).length, kept: vfs.snapshots.length };
  } catch (e) {
    return { ok: false, error: (e as Error)?.message ?? 'The checkpoint could not be saved.' };
  }
}
