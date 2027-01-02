/**
 * Core-side helpers for the IDE, Media player, Summariser and Hex Analyser tabs. Loaded lazily
 * from the core worker so these features do not grow the core worker bundle.
 */
import type {
  TabCommitResult,
  TabRestoreResult,
  TabFileEntry,
  TabMediaFile,
  TabOpenBinary,
  TabOpenMedia,
  TabReadText,
  TabSaveBinary,
  TabSaveBatch,
  TabTextFile,
  TabWriteText,
} from './protocol';
import type { Vfs } from '../vfs/vfs';
import type { Inode } from '../vfs/types';
import { SYS_IDS } from '../vfs/types';
import { validName } from '../vfs/names';
import { loadText } from '../commands/textutil';
import { detectLanguage } from '../lib/languages';

const HOME_DIR = '/home/user';
/** The Notepad tab handles big files; cap only at 64 MB to keep memory bounded. */
const TAB_TEXT_LIMIT = 64 * 1024 * 1024;
const LANGUAGE_SAMPLE = 8192;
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

export async function tabListText(vfs: Vfs | null): Promise<TabTextFile[]> {
  if (!vfs) return [];
  const home = homeDir(vfs);
  if (!home) return [];
  const out: TabTextFile[] = [];
  for (const n of vfs.tree.descendants(home.id)) {
    if (n.type !== 'file') continue;
    if (!TEXT_EXT.test(n.name) && !TEXT_MIME.test(n.mime || '')) continue;
    out.push({
      path: vfs.tree.pathOf(n.id),
      name: n.name,
      size: n.size,
      readOnly: false,
      language: detectLanguage(n.name).id,
    });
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
    return { ok: false, error: `'${node.name}' is too big to edit here (over 64 MB). Use 'more ${node.name}' in the command line.` };
  }
  try {
    const tf = await loadText(vfs, node, { maxBytes: TAB_TEXT_LIMIT });
    const language = detectLanguage(node.name, tf.text.slice(0, LANGUAGE_SAMPLE)).id;
    return { ok: true, path, name: node.name, text: tf.text, eol: tf.eol, bom: tf.bom, readOnly: false, size: node.size, language };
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
  dirPath?: string,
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
      if (blob.size > TAB_TEXT_LIMIT) {
        return { ok: false, error: `'${node.name}' is over 64 MB, so it cannot be saved from the IDE tab.` };
      }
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
    let targetDir = home;
    if (dirPath) {
      if (typeof dirPath !== 'string' || !dirPath.startsWith(HOME_DIR) || dirPath.includes('..') || dirPath.includes('\\') || dirPath.includes('\0')) {
        return { ok: false, error: 'That folder is outside your home folder.' };
      }
      const dirNode = dirPath === HOME_DIR ? home : vfs.tree.lookup(dirPath);
      if (!dirNode) return { ok: false, error: `No folder called '${dirPath.replace(/^\/home\/user\/?/, '')}'.` };
      if (dirNode.type !== 'dir') return { ok: false, error: `'${dirNode.name}' is a file, not a folder.` };
      targetDir = dirNode;
    }
    if (vfs.tree.childByName(targetDir.id, clean)) {
      return { ok: false, error: `A file called '${clean}' already exists. Open it from the list instead.` };
    }
    const created = await vfs.writeNewFile({ dirId: targetDir.id, name: clean, source: blob, mime: 'text/plain' });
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

/** Every file under /home/user, for the Hex Analyser's in-tab file picker. */
export async function tabListFiles(vfs: Vfs | null): Promise<TabFileEntry[]> {
  if (!vfs) return [];
  const home = homeDir(vfs);
  if (!home) return [];
  const out: TabFileEntry[] = [];
  for (const n of vfs.tree.descendants(home.id)) {
    if (n.type !== 'file') continue;
    out.push({ path: vfs.tree.pathOf(n.id), name: n.name, size: n.size, mime: n.mime || 'application/octet-stream' });
  }
  out.sort((a, b) => a.path.localeCompare(b.path));
  return out.slice(0, 2000);
}

/** Read any file as a Blob reference (no full copy); the Hex tab streams slices. */
export async function tabOpenBinary(vfs: Vfs | null, path: string): Promise<TabOpenBinary> {
  if (!vfs) return { ok: false, error: 'XZvac storage is not open.' };
  const node = tabNode(vfs, path);
  if (!node) return { ok: false, error: `No file called '${path.replace(/^\/home\/user\//, '')}'.` };
  if (node.type !== 'file') return { ok: false, error: `'${node.name}' is a folder.` };
  try {
    const blob = await vfs.openBlob(node);
    return {
      ok: true,
      path,
      name: node.name,
      size: blob.size,
      mime: node.mime || blob.type || 'application/octet-stream',
      blob,
    };
  } catch (e) {
    return { ok: false, error: (e as Error)?.message ?? 'The file could not be opened.' };
  }
}

/** Save a replacement Blob over an existing file; guarded() wraps this in the core worker. */
export async function tabSaveBinary(vfs: Vfs | null, path: string, blob: Blob): Promise<TabSaveBinary> {
  if (!vfs) return { ok: false, error: 'XZvac storage is not open.' };
  const node = tabNode(vfs, path);
  if (!node) return { ok: false, error: `No file called '${path.replace(/^\/home\/user\//, '')}'.` };
  if (node.type !== 'file') return { ok: false, error: `'${node.name}' is a folder.` };
  if (!(blob instanceof Blob)) return { ok: false, error: 'The new file content is not readable.' };
  try {
    const updated = await vfs.replaceContent(node, blob, { mime: node.mime || blob.type || 'application/octet-stream' });
    await vfs.flush().catch(() => undefined);
    return { ok: true, path: vfs.tree.pathOf(updated.id), name: updated.name, size: updated.size };
  } catch (e) {
    return { ok: false, error: (e as Error)?.message ?? 'The file could not be saved.' };
  }
}

/** Create a new file in XZvac from a Blob; never overwrites an existing file. */
export async function tabSaveBinaryAs(
  vfs: Vfs | null,
  dirPath: string | undefined,
  name: string,
  blob: Blob,
): Promise<TabSaveBinary> {
  if (!vfs) return { ok: false, error: 'XZvac storage is not open.' };
  if (!(blob instanceof Blob)) return { ok: false, error: 'The new file content is not readable.' };
  const clean = (name ?? '').trim();
  if (!clean) return { ok: false, error: 'Type a file name first.' };
  if (!validName(clean)) {
    return { ok: false, error: "That name can't be used. Avoid \\ / : * ? \" < > | and keep it under 255 characters." };
  }
  const home = homeDir(vfs);
  if (!home) return { ok: false, error: 'The home folder is missing.' };
  let targetDir = home;
  if (dirPath) {
    if (typeof dirPath !== 'string' || !dirPath.startsWith(HOME_DIR) || dirPath.includes('..') || dirPath.includes('\\') || dirPath.includes('\0')) {
      return { ok: false, error: 'That folder is outside your home folder.' };
    }
    const dirNode = dirPath === HOME_DIR ? home : vfs.tree.lookup(dirPath);
    if (!dirNode) return { ok: false, error: `No folder called '${dirPath.replace(/^\/home\/user\/?/, '')}'.` };
    if (dirNode.type !== 'dir') return { ok: false, error: `'${dirNode.name}' is a file, not a folder.` };
    targetDir = dirNode;
  }
  if (vfs.tree.childByName(targetDir.id, clean)) {
    return { ok: false, error: `A file called '${clean}' already exists. Choose another name to keep the original.` };
  }
  try {
    const created = await vfs.writeNewFile({
      dirId: targetDir.id,
      name: clean,
      source: blob,
      mime: blob.type || 'application/octet-stream',
    });
    await vfs.flush().catch(() => undefined);
    return { ok: true, path: vfs.tree.pathOf(created.id), name: created.name, size: created.size };
  } catch (e) {
    return { ok: false, error: (e as Error)?.message ?? 'The file could not be saved.' };
  }
}

/** Save several extracted files into a fresh unique folder under /home/user. */
export async function tabSaveBinaryBatch(
  vfs: Vfs | null,
  folderName: string,
  files: Array<{ name: string; blob: Blob }>,
): Promise<TabSaveBatch> {
  if (!vfs) return { ok: false, error: 'XZvac storage is not open.' };
  if (!Array.isArray(files) || files.length === 0) return { ok: false, error: 'There are no files to save.' };
  if (files.length > 1000) return { ok: false, error: 'Too many files in one extraction (limit 1000).' };
  const cleanFolder = (folderName ?? '').trim().slice(0, 80);
  if (!cleanFolder || !validName(cleanFolder)) return { ok: false, error: 'That recovery folder name is not valid.' };
  const home = homeDir(vfs);
  if (!home) return { ok: false, error: 'The home folder is missing.' };
  let total = 0;
  for (const f of files) {
    if (!(f.blob instanceof Blob)) return { ok: false, error: `'${f.name}' is not readable.` };
    total += f.blob.size;
    if (total > 128 * 1024 * 1024) return { ok: false, error: 'The extracted files exceed the 128 MB batch limit.' };
  }
  try {
    let folder = cleanFolder;
    let existing = vfs.tree.lookup(`${HOME_DIR}/${folder}`);
    for (let n = 2; existing && n <= 999; n++) {
      folder = `${cleanFolder}-${n}`;
      existing = vfs.tree.lookup(`${HOME_DIR}/${folder}`);
    }
    if (existing) return { ok: false, error: 'Could not choose a free recovery folder name.' };
    const dir = await vfs.mkdirs(`${HOME_DIR}/${folder}`);
    const used = new Set<string>();
    let saved = 0;
    let skipped = 0;
    const errors: string[] = [];
    for (const f of files) {
      let name = (f.name ?? '').trim().slice(0, 120) || 'entry';
      name = name.replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, '_').replace(/^\.+/, '_') || 'entry';
      if (!validName(name)) {
        skipped++;
        errors.push('skipped an entry with an invalid name');
        continue;
      }
      let candidate = name;
      if (used.has(candidate.toLowerCase()) || vfs.tree.childByName(dir.id, candidate)) {
        const dot = name.lastIndexOf('.');
        const stem = dot > 0 ? name.slice(0, dot) : name;
        const ext = dot > 0 ? name.slice(dot) : '';
        let n = 2;
        while (used.has(candidate.toLowerCase()) || vfs.tree.childByName(dir.id, candidate)) {
          candidate = `${stem}-${n}${ext}`;
          n++;
          if (n > 999) break;
        }
      }
      used.add(candidate.toLowerCase());
      try {
        await vfs.writeNewFile({ dirId: dir.id, name: candidate, source: f.blob, mime: f.blob.type || 'application/octet-stream' });
        saved++;
      } catch (e) {
        skipped++;
        errors.push(`${candidate}: ${(e as Error)?.message ?? String(e)}`);
      }
    }
    await vfs.flush().catch(() => undefined);
    if (!saved) return { ok: false, error: errors[0] ?? 'None of the entries could be saved.' };
    return { ok: true, path: vfs.tree.pathOf(dir.id), saved, skipped, errors: errors.slice(0, 20) };
  } catch (e) {
    return { ok: false, error: (e as Error)?.message ?? 'The recovery folder could not be created.' };
  }
}

export async function tabCommit(vfs: Vfs | null, message: string, scope?: string): Promise<TabCommitResult> {
  if (!vfs) return { ok: false, error: 'XZvac storage is not open.' };
  const msg = (message ?? '').replace(/\s+/g, ' ').trim();
  if (!msg) return { ok: false, error: 'Type a message for the checkpoint.' };
  if (msg.length > 200) return { ok: false, error: 'Keep the message under 200 characters.' };
  let include: string[] | undefined;
  if (typeof scope === 'string' && scope.trim()) {
    let p = scope.trim().replace(/\\/g, '/');
    if (!p.startsWith('/')) p = `${HOME_DIR}/${p.replace(/^\.?\//, '')}`;
    p = p.replace(/\/+/g, '/').replace(/\/+$/, '') || '/';
    if (p !== HOME_DIR && !p.startsWith(HOME_DIR + '/')) return { ok: false, error: 'Partial checkpoints must stay inside /home/user.' };
    if (p.split('/').some((part) => part === '..' || part === '.')) return { ok: false, error: 'That path is not allowed.' };
    const live = vfs.tree.lookup(p);
    const hasUnder = [...vfs.tree.all()].some((n) => {
      if (n.type !== 'file') return false;
      const path = vfs.tree.pathOf(n.id);
      return path === p || path.startsWith(p + '/');
    });
    if (!live && !hasUnder) return { ok: false, error: `No file or folder called '${scope.trim()}'.` };
    include = [p];
  }
  try {
    const snap = await vfs.saveSnapshot(msg, include);
    await vfs.flush().catch(() => undefined);
    return {
      ok: true,
      id: snap.id,
      message: msg,
      files: Object.keys(snap.files).length,
      kept: vfs.snapshots.length,
      ...(snap.scope ? { scope: [...snap.scope] } : {}),
    };
  } catch (e) {
    return { ok: false, error: (e as Error)?.message ?? 'The checkpoint could not be saved.' };
  }
}

export async function tabRestore(vfs: Vfs | null, snapshotId: string, target?: string): Promise<TabRestoreResult> {
  if (!vfs) return { ok: false, error: 'XZvac storage is not open.' };
  try {
    const { resolveSnapshot } = await import('./prompt-core');
    const res = resolveSnapshot(vfs, snapshotId);
    if ('error' in res) return { ok: false, error: res.error };
    const out = await vfs.restoreSnapshot(res.snap, target);
    await vfs.flush().catch(() => undefined);
    return { ok: true, snapshotId: res.snap.id, ...out };
  } catch (e) {
    return { ok: false, error: (e as Error)?.message ?? 'The checkpoint could not be restored.' };
  }
}
