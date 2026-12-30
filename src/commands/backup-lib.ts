import type { Ctx } from '../shell/context';
import { formatBytes } from '../shell/format';
import { CliError, XzError } from '../shell/errors';
import { methodFor, writeZip, type ZipInput, type ZipSink } from '../lib/zip';
import { SYS_IDS, type Inode } from '../vfs/types';

export const MANIFEST_NAME = 'xzvac-manifest.json';

async function tmpDir(create: boolean): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  const app = await root.getDirectoryHandle('xzvac', { create: true });
  return app.getDirectoryHandle('tmp', { create });
}

export interface TmpFile {
  name: string;
  handle: FileSystemFileHandle;
  write: (chunk: Uint8Array) => Promise<void>;
  finish: () => Promise<File>;
  abort: () => Promise<void>;
}

/** Stream ZIP output to a real file under the OPFS xzvac/tmp folder, so RAM stays flat. */
export async function openTmpFile(name: string): Promise<TmpFile> {
  const dir = await tmpDir(true);
  const handle = await dir.getFileHandle(name, { create: true });
  const stream = await (
    handle as FileSystemFileHandle & {
      createWritable(opts?: { keepExistingData?: boolean }): Promise<FileSystemWritableFileStream>;
    }
  ).createWritable({ keepExistingData: false });
  let open = true;
  return {
    name,
    handle,
    async write(chunk: Uint8Array) {
      if (!open) throw new Error('The temporary file is closed.');
      await stream.write(chunk as unknown as BufferSource);
    },
    async finish() {
      if (open) {
        open = false;
        await stream.close();
      }
      return handle.getFile();
    },
    async abort() {
      try {
        if (open) {
          open = false;
          await stream.abort();
        }
      } catch {
        /* already aborted */
      }
      try {
        await dir.removeEntry(name);
      } catch {
        /* nothing to remove */
      }
    },
  };
}

/** Remove a temporary file after the browser has had time to start the download. */
export function releaseTmpLater(name: string, ms = 120_000): void {
  setTimeout(() => {
    void (async () => {
      try {
        const dir = await tmpDir(false);
        await dir.removeEntry(name);
      } catch {
        /* the boot-time cleanup will remove it next time */
      }
    })();
  }, ms);
}

export interface ZipBuildResult {
  file: File;
  tmpName: string;
  entries: number;
  bytes: number;
  zipBytes: number;
}

/** Write entries through writeZip into a temporary OPFS file and return its disk-backed File. */
export async function zipToTmp(
  tmpName: string,
  entries: ZipInput[],
  opts: { signal?: AbortSignal; label?: string; onProgress?: (done: number, total: number) => void } = {},
): Promise<ZipBuildResult> {
  const tmp = await openTmpFile(tmpName);
  let bytes = 0;
  const sink: ZipSink = async (chunk) => {
    bytes += chunk.length;
    await tmp.write(chunk);
  };
  try {
    await writeZip(entries, sink, {
      ...(opts.signal ? { signal: opts.signal } : {}),
      onProgress: (done, total) => {
        opts.onProgress?.(done, total);
      },
    });
    const file = await tmp.finish();
    return { file, tmpName, entries: entries.length, bytes, zipBytes: file.size };
  } catch (e) {
    await tmp.abort();
    throw e;
  }
}

export function zipName(prefix: string, d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${prefix}-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.zip`;
}

/** Safe file name for a download: strips characters Windows and browsers dislike. */
export function safeDownloadName(name: string): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_')
    .replace(/^\.+/, '_')
    .replace(/[. ]+$/, '')
    .trim();
  return cleaned || 'download';
}

function homeDir(ctx: Ctx): Inode {
  const home = ctx.vfs.tree.get(SYS_IDS.user) ?? ctx.vfs.tree.lookup('/home/user');
  if (!home) throw new XzError('notFound', '/home/user');
  return home;
}

export interface BackupEntry {
  /** Path inside the zip, e.g. "home/user/notes.txt" or "documents/notes.txt". */
  name: string;
  node: Inode;
}

/** Every file under C:\home\user, sorted by path. */
export function userFiles(ctx: Ctx): BackupEntry[] {
  const home = homeDir(ctx);
  const out: BackupEntry[] = [];
  for (const n of ctx.vfs.tree.descendants(home.id)) {
    if (n.type !== 'file') continue;
    const path = ctx.vfs.tree.pathOf(n.id);
    out.push({ name: path.replace(/^\/+/, ''), node: n });
  }
  out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return out;
}

export interface BackupManifest {
  format: 'xzvac-backup';
  version: 1;
  app: string;
  createdAt: string;
  root: 'home/user';
  files: Array<{ path: string; size: number; mime: string; modifiedAt: number }>;
}

/** `backup`: every user file plus xzvac-manifest.json. */
export async function buildUserBackup(ctx: Ctx): Promise<ZipBuildResult> {
  const files = userFiles(ctx);
  const total = files.reduce((n, f) => n + f.node.size, 0);
  const free = ctx.vfs.quota.free;
  // Deflate can occasionally expand tiny incompressible files slightly; require a small headroom.
  if (total > free) {
    throw new CliError(
      `Not enough free space to build the backup zip (${formatBytes(total)} of files, ${formatBytes(free)} free). Try 'download backup full' or delete something first.`,
    );
  }
  const manifest: BackupManifest = {
    format: 'xzvac-backup',
    version: 1,
    app: `XZvac ${typeof __VERSION__ !== 'undefined' ? __VERSION__ : '1.0.2'}`,
    createdAt: new Date().toISOString(),
    root: 'home/user',
    files: files.map((f) => ({ path: f.name, size: f.node.size, mime: f.node.mime, modifiedAt: f.node.modifiedAt })),
  };
  const entries: ZipInput[] = [];
  for (const f of files) {
    entries.push({ name: f.name, file: await ctx.vfs.openBlob(f.node), method: methodFor(f.name, f.node.mime), date: new Date(f.node.modifiedAt) });
  }
  entries.push({
    name: MANIFEST_NAME,
    file: new Blob([JSON.stringify(manifest, null, 2)], { type: 'application/json' }),
    method: 8,
  });
  ctx.out(`Packing ${files.length.toLocaleString('en-US')} file${files.length === 1 ? '' : 's'} (${formatBytes(total)})...\n`);
  const res = await zipToTmp(zipName('xzvac-backup'), entries, {
    signal: ctx.signal,
    onProgress: (done, tot) => ctx.ui.progress(0, done, tot, 'Packing'),
  });
  ctx.ui.progress(0, -1, 0, '');
  return res;
}

/** `download backup full`: everything in the virtual filesystem, plus metadata and checkpoints. */
export async function buildFullBackup(ctx: Ctx): Promise<ZipBuildResult> {
  const vfs = ctx.vfs;
  const all = [...vfs.tree.all()];
  const tmpId = vfs.tree.get(SYS_IDS.tmp)?.id;
  const excluded = (n: Inode): boolean => {
    if (n.type !== 'file') return true;
    if (tmpId && isUnder(vfs.tree, n, tmpId)) return true;
    return false;
  };
  const files = all.filter((n) => !excluded(n));
  let total = files.reduce((n, f) => n + f.size, 0);
  const inTreeBlobs = new Set(files.map((f) => f.blobId).filter((b): b is string => typeof b === 'string'));
  const extraBlobs: string[] = [];
  for (const s of vfs.snapshots) {
    for (const f of Object.values(s.files)) {
      if (!inTreeBlobs.has(f.blobId) && !extraBlobs.includes(f.blobId)) extraBlobs.push(f.blobId);
    }
  }
  const entries: ZipInput[] = [];
  const manifestFiles: Array<{ path: string; size: number; mime: string; blobId: string; source: string }> = [];
  for (const n of files) {
    if (!n.blobId) continue;
    let file: File;
    try {
      file = await vfs.openBlob(n);
    } catch {
      continue; // missing blobs are fsck's business; never invent bytes
    }
    total += 0;
    const path = vfs.tree.pathOf(n.id);
    const name = path.replace(/^\/+/, '');
    entries.push({ name, file, method: methodFor(name, n.mime), date: new Date(n.modifiedAt) });
    manifestFiles.push({ path, size: n.size, mime: n.mime, blobId: n.blobId, source: name });
  }
  let extraBytes = 0;
  for (const id of extraBlobs) {
    try {
      const file = await vfs.io.open(id);
      extraBytes += file.size;
      entries.push({ name: `blobs/${id}`, file, method: 0 });
    } catch {
      /* blob gone; referenced by a checkpoint but not recoverable now */
    }
  }
  const meta = vfs.exportMeta();
  const createdAt = new Date().toISOString();
  const manifest = {
    format: 'xzvac-full-backup',
    version: 1,
    app: `XZvac ${typeof __VERSION__ !== 'undefined' ? __VERSION__ : '1.0.2'}`,
    createdAt,
    files: manifestFiles,
    extraBlobs,
  };
  entries.push({ name: 'manifest.json', file: new Blob([JSON.stringify(manifest, null, 2)], { type: 'application/json' }), method: 8 });
  entries.push({ name: 'meta/settings.json', file: new Blob([JSON.stringify(meta.settings, null, 2)], { type: 'application/json' }), method: 8 });
  entries.push({
    name: 'meta/snapshots.json',
    file: new Blob([JSON.stringify({ snapshots: meta.snapshots, seq: meta.seq }, null, 2)], { type: 'application/json' }),
    method: 8,
  });
  total = manifestFiles.reduce((n, f) => n + f.size, 0) + extraBytes;
  if (total > vfs.quota.free) {
    throw new CliError(
      `Not enough free space to build the full backup zip (${formatBytes(total)} of data, ${formatBytes(vfs.quota.free)} free). Delete something first.`,
    );
  }
  ctx.out(`Packing ${manifestFiles.length.toLocaleString('en-US')} files (${formatBytes(total)})...\n`);
  const res = await zipToTmp(zipName('xzvac-full'), entries, {
    signal: ctx.signal,
    onProgress: (done, tot) => ctx.ui.progress(0, done, tot, 'Packing'),
  });
  ctx.ui.progress(0, -1, 0, '');
  return res;
}

function isUnder(tree: Ctx['vfs']['tree'], node: Inode, ancestorId: string): boolean {
  let cur: Inode | undefined = node;
  for (let i = 0; i < 200 && cur; i++) {
    if (cur.id === ancestorId) return true;
    cur = cur.parentId ? tree.get(cur.parentId) : undefined;
  }
  return false;
}

export interface FolderEntry {
  name: string;
  node: Inode;
}

/** Files inside one folder (recursively) named relative to it, for `download <folder>`. */
export function folderFiles(ctx: Ctx, folder: Inode, basePath: string): FolderEntry[] {
  const out: FolderEntry[] = [];
  for (const n of ctx.vfs.tree.descendants(folder.id)) {
    if (n.type !== 'file') continue;
    const rel = ctx.vfs.tree.pathOf(n.id).slice(basePath.length).replace(/^\/+/, '');
    if (rel) out.push({ name: rel, node: n });
  }
  out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return out;
}

export async function zipFolder(ctx: Ctx, folder: Inode, basePath: string, zipBase: string): Promise<ZipBuildResult> {
  const files = folderFiles(ctx, folder, basePath);
  const total = files.reduce((n, f) => n + f.node.size, 0);
  if (total > ctx.vfs.quota.free) {
    throw new CliError(`Not enough free space to zip that folder (${formatBytes(total)} of files, ${formatBytes(ctx.vfs.quota.free)} free).`);
  }
  const entries: ZipInput[] = [];
  for (const f of files) {
    entries.push({ name: f.name, file: await ctx.vfs.openBlob(f.node), method: methodFor(f.name, f.node.mime), date: new Date(f.node.modifiedAt) });
  }
  return zipToTmp(zipName(zipBase), entries, { signal: ctx.signal });
}
