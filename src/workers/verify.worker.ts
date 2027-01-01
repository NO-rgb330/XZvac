/// <reference lib="webworker" />
/**
 * Independent verify worker. It shares no code or state with the core worker: it checks
 * that the browser features work, that every precached file is present (cache or
 * network), that the IndexedDB index and OPFS blobs/journal are intact, and it hosts the
 * BIOS POST/setup screens. The page owns it and talks to it over Comlink; the core
 * `check`, `verify` and `bios` commands reach it through MainApi.
 */
import * as Comlink from 'comlink';
import { crc32 } from '../lib/crc32';
import { CAP, RESERVE } from '../vfs/quota';
import { SYS_IDS, type Inode, type StoredSnapshot } from '../vfs/types';
import { formatBytes } from '../shell/format';
import { createChecks, runChecks, type CheckEnv } from '../bios/checks';
import { runBiosFlow } from '../bios/run';
import type { SetupEnv, StorageView } from '../bios/setup';
import type {
  AssetFreshness,
  BiosRequest,
  BiosResult,
  CheckResult,
  Status,
  VerifyFetched,
  VerifyFs,
  VerifyHost,
  VerifyItem,
  VerifyReport,
  VerifyRequest,
  VerifyWorkerApi,
} from '../shell/verify-format';
import { summarize } from '../shell/verify-format';

const DB_NAME = 'xzvac';
const BLOB_RE = /^[a-f0-9]{16,64}$/;
const JOURNAL_READ_LIMIT = 8 * 1024 * 1024;

// ------------------------------------------------------------------ IndexedDB (read only)

interface DbDump {
  present: boolean;
  error?: string;
  storeNames: string[];
  missingStores: string[];
  storeCount: number;
  inodes: Inode[];
  snapshots: StoredSnapshot[];
  settings: Record<string, unknown>;
  lastApplied: number | null;
}

function reqP<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed.'));
  });
}

function emptyDb(error?: string): DbDump {
  return {
    present: false,
    ...(error ? { error } : {}),
    storeNames: [],
    missingStores: [],
    storeCount: 0,
    inodes: [],
    snapshots: [],
    settings: {},
    lastApplied: null,
  };
}

/** Open an existing database without creating one. */
function openExisting(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let req: IDBOpenDBRequest;
    try {
      req = indexedDB.open(name);
    } catch (e) {
      reject(e);
      return;
    }
    req.onupgradeneeded = () => {
      // The database vanished between listing and opening. Abort so this never creates an empty one.
      try {
        req.transaction?.abort();
      } catch {
        /* ignore */
      }
      reject(new Error('database does not exist'));
    };
    req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed.'));
    req.onblocked = () => reject(new Error('IndexedDB is blocked by another tab.'));
    req.onsuccess = () => resolve(req.result);
  });
}

async function readDb(): Promise<DbDump> {
  if (typeof indexedDB === 'undefined') return emptyDb('IndexedDB is not available here.');
  try {
    if (typeof indexedDB.databases === 'function') {
      const list = await indexedDB.databases();
      if (!list.some((d) => d.name === DB_NAME)) return emptyDb();
    }
  } catch {
    /* fall through and try opening */
  }
  let db: IDBDatabase;
  try {
    db = await openExisting(DB_NAME);
  } catch (e) {
    const msg = (e as Error)?.message ?? String(e);
    return /does not exist/i.test(msg) ? emptyDb() : emptyDb(msg);
  }
  try {
    const storeNames = Array.from(db.objectStoreNames);
    const out: DbDump = {
      present: true,
      storeNames,
      missingStores: ['inodes', 'meta', 'settings'].filter((s) => !storeNames.includes(s)),
      storeCount: storeNames.length,
      inodes: [],
      snapshots: [],
      settings: {},
      lastApplied: null,
    };
    const readStore = <T>(name: string, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
      const tx = db.transaction(name, 'readonly');
      return reqP(fn(tx.objectStore(name)));
    };
    await Promise.all(
      storeNames.map(async (name) => {
        try {
          if (name === 'inodes') {
            const rows = await readStore<Inode[]>('inodes', (s) => s.getAll() as IDBRequest<Inode[]>);
            out.inodes = Array.isArray(rows) ? rows : [];
          } else if (name === 'snapshots') {
            const rows = await readStore<StoredSnapshot[]>('snapshots', (s) => s.getAll() as IDBRequest<StoredSnapshot[]>);
            out.snapshots = Array.isArray(rows) ? rows : [];
          } else if (name === 'settings') {
            const [keys, values] = await Promise.all([
              readStore<IDBValidKey[]>('settings', (s) => s.getAllKeys()),
              readStore<unknown[]>('settings', (s) => s.getAll()),
            ]);
            keys.forEach((k, i) => {
              if (typeof k === 'string') out.settings[k] = values[i];
            });
          } else if (name === 'meta') {
            const [keys, values] = await Promise.all([
              readStore<IDBValidKey[]>('meta', (s) => s.getAllKeys()),
              readStore<unknown[]>('meta', (s) => s.getAll()),
            ]);
            keys.forEach((k, i) => {
              if (k === 'lastAppliedSeq' && typeof values[i] === 'number') out.lastApplied = values[i] as number;
            });
          } else {
            await readStore<number>(name, (s) => s.count());
          }
        } catch (e) {
          out.error = out.error ?? `Could not read '${name}': ${(e as Error)?.message ?? String(e)}`;
        }
      }),
    );
    return out;
  } finally {
    try {
      db.close();
    } catch {
      /* ignore */
    }
  }
}

// ------------------------------------------------------------------ OPFS (read only)

interface JournalInfo {
  present: boolean;
  records: number;
  seqs: number[];
  corruptTail: boolean;
  bytes: number;
  error?: string;
}

interface OpfsDump {
  present: boolean;
  error?: string;
  app?: FileSystemDirectoryHandle;
  blobs: Map<string, number>;
  blobsBytes: number;
  journal: JournalInfo;
  scanNotes: string[];
}

function emptyJournal(): JournalInfo {
  return { present: false, records: 0, seqs: [], corruptTail: false, bytes: 0 };
}

function parseJournal(bytes: Uint8Array): JournalInfo {
  const info = emptyJournal();
  info.present = true;
  info.bytes = bytes.length;
  const enc = new TextEncoder();
  const text = new TextDecoder().decode(bytes);
  const lines = text.split('\n');
  for (const line of lines) {
    if (!line) continue;
    if (line.length < 10) {
      info.corruptTail = true;
      break;
    }
    const json = line.slice(9);
    const sum = crc32(enc.encode(json)).toString(16).padStart(8, '0');
    if (sum !== line.slice(0, 8)) {
      info.corruptTail = true;
      break;
    }
    try {
      const rec = JSON.parse(json) as { seq?: unknown; ops?: unknown };
      if (typeof rec.seq !== 'number' || !Array.isArray(rec.ops)) {
        info.corruptTail = true;
        break;
      }
      info.records++;
      info.seqs.push(rec.seq);
    } catch {
      info.corruptTail = true;
      break;
    }
  }
  return info;
}

async function readOpfs(): Promise<OpfsDump> {
  const out: OpfsDump = { present: false, blobs: new Map(), blobsBytes: 0, journal: emptyJournal(), scanNotes: [] };
  if (typeof navigator === 'undefined' || typeof navigator.storage?.getDirectory !== 'function') {
    out.error = 'OPFS is not available here.';
    return out;
  }
  let app: FileSystemDirectoryHandle;
  try {
    const root = await navigator.storage.getDirectory();
    app = await root.getDirectoryHandle('xzvac', { create: false });
    out.present = true;
    out.app = app;
  } catch (e) {
    if ((e as DOMException)?.name !== 'NotFoundError') out.error = (e as Error)?.message ?? String(e);
    return out;
  }
  try {
    const blobs = await app.getDirectoryHandle('blobs', { create: false });
    for await (const [, shard] of blobs as unknown as AsyncIterable<[string, FileSystemHandle]>) {
      if (shard.kind !== 'directory') continue;
      const shardName = (shard as FileSystemDirectoryHandle).name;
      const shardDir = shard as FileSystemDirectoryHandle;
      try {
        for await (const [name, entry] of shardDir as unknown as AsyncIterable<[string, FileSystemHandle]>) {
          if (entry.kind !== 'file') continue;
          if (!BLOB_RE.test(name) || name.slice(0, 2) !== shardName) continue;
          try {
            const f = await (entry as FileSystemFileHandle).getFile();
            out.blobs.set(name, f.size);
            out.blobsBytes += f.size;
          } catch {
            out.scanNotes.push(`blob ${name.slice(0, 12)}... could not be read right now`);
          }
        }
      } catch (e) {
        out.scanNotes.push(`blob shard ${shardName}: ${(e as Error)?.message ?? String(e)}`);
      }
    }
  } catch (e) {
    if ((e as DOMException)?.name !== 'NotFoundError') out.scanNotes.push(`blobs folder: ${(e as Error)?.message ?? String(e)}`);
  }
  try {
    const jdir = await app.getDirectoryHandle('journal', { create: false });
    const fh = await jdir.getFileHandle('journal.log', { create: false });
    const file = await fh.getFile();
    const bytes = new Uint8Array(await file.slice(0, JOURNAL_READ_LIMIT).arrayBuffer());
    out.journal = parseJournal(bytes);
    out.journal.bytes = file.size;
  } catch (e) {
    const name = (e as DOMException)?.name;
    if (name !== 'NotFoundError') out.journal.error = (e as Error)?.message ?? String(e);
  }
  return out;
}

async function readBlobFile(app: FileSystemDirectoryHandle, id: string): Promise<File | undefined> {
  try {
    const blobs = await app.getDirectoryHandle('blobs', { create: false });
    const shard = await blobs.getDirectoryHandle(id.slice(0, 2), { create: false });
    const fh = await shard.getFileHandle(id, { create: false });
    return await fh.getFile();
  } catch {
    return undefined;
  }
}

// ------------------------------------------------------------------ filesystem analysis

interface Analysis {
  db: DbDump;
  opfs: OpfsDump;
  fs: VerifyFs;
  items: VerifyItem[];
  homeNewestChange: number;
  checkEnv: CheckEnv;
}

function buildFsItems(db: DbDump, opfs: OpfsDump, fs: VerifyFs): VerifyItem[] {
  const items: VerifyItem[] = [];
  if (!db.present) {
    items.push({
      id: 'database',
      label: 'Database',
      status: db.error ? 'fail' : 'warn',
      value: db.error ? `unreadable: ${db.error}` : 'not created yet',
      ...(db.error ? {} : { hint: 'First run, or storage was cleared. It appears after the first save.' }),
    });
    items.push({ id: 'inodes', label: 'Inodes', status: 'ok', value: 'nothing stored yet' });
    items.push({ id: 'blobs', label: 'File blobs', status: 'ok', value: 'nothing stored yet' });
    items.push({ id: 'checkpoints', label: 'Checkpoints', status: 'ok', value: 'none yet' });
  } else {
    items.push({
      id: 'database',
      label: 'Database',
      status: db.error || db.missingStores.length ? 'fail' : 'ok',
      value: db.error
        ? `read error: ${db.error}`
        : db.missingStores.length
          ? `missing stores: ${db.missingStores.join(', ')}`
          : `open, ${db.storeCount} stores, ${fs.snapshots} checkpoint${fs.snapshots === 1 ? '' : 's'}, ${fs.settingsKeys} settings`,
    });
    const inodeProblems = fs.badInodes.length + fs.badParents.length + fs.unreachable;
    const inodeHint = [...fs.badInodes, ...fs.badParents].slice(0, 3).join('; ');
    items.push({
      id: 'inodes',
      label: 'Inodes',
      status: inodeProblems ? 'fail' : 'ok',
      value: `${fs.files} files, ${fs.dirs} folders; ${fs.badInodes.length} invalid, ${fs.badParents.length} bad parent links, ${fs.unreachable} unreachable`,
      ...(inodeHint ? { hint: inodeHint } : {}),
    });
    const blobProblems = fs.missingBlobs.length + fs.sizeMismatches.length;
    const blobHint = [...fs.missingBlobs, ...fs.sizeMismatches].slice(0, 3).join('; ');
    items.push({
      id: 'blobs',
      label: 'File blobs',
      status: blobProblems ? 'fail' : 'ok',
      value: blobProblems
        ? `${fs.missingBlobs.length} missing, ${fs.sizeMismatches.length} size mismatch (${fs.files} files, ${fs.blobs} blobs on disk)`
        : `${fs.files} file${fs.files === 1 ? '' : 's'} match ${fs.blobs} blob${fs.blobs === 1 ? '' : 's'} on disk (${formatBytes(fs.blobsBytes)})`,
      ...(blobHint ? { hint: blobHint } : {}),
    });
    const bad = fs.snapshotMissing + fs.snapshotBad.length;
    items.push({
      id: 'checkpoints',
      label: 'Checkpoints',
      status: bad ? 'fail' : 'ok',
      value: bad
        ? `${fs.snapshots} checkpoint${fs.snapshots === 1 ? '' : 's'}, ${fs.snapshotMissing} referenced blob${fs.snapshotMissing === 1 ? '' : 's'} gone, ${fs.snapshotBad.length} inconsistent`
        : `${fs.snapshots} checkpoint${fs.snapshots === 1 ? '' : 's'}, all referenced blobs present and consistent`,
      ...(fs.snapshotBad.length ? { hint: `Checkpoint mismatch: ${fs.snapshotBad.slice(0, 3).join('; ')}` } : {}),
    });
  }
  if (opfs.journal.error) {
    items.push({ id: 'journal', label: 'Journal', status: 'warn', value: `could not be read: ${opfs.journal.error}` });
  } else {
    const journalBad = fs.journalCorrupt || fs.journalPending > 0;
    items.push({
      id: 'journal',
      label: 'Journal',
      status: journalBad ? 'warn' : 'ok',
      value: fs.journalCorrupt
        ? `${fs.journalRecords} record${fs.journalRecords === 1 ? '' : 's'}; damaged tail is ignored on replay`
        : fs.journalPending > 0
          ? `${fs.journalRecords} record${fs.journalRecords === 1 ? '' : 's'}, ${fs.journalPending} not yet applied`
          : fs.journalRecords > 0
            ? `${fs.journalRecords} record${fs.journalRecords === 1 ? '' : 's'} waiting to be applied`
            : 'empty (everything is committed)',
      ...(fs.journalCorrupt || fs.journalPending > 0 ? { hint: 'The core worker replays and commits the journal when it next flushes.' } : {}),
    });
  }
  if (!db.present) {
    items.push({ id: 'orphans', label: 'Orphan blobs', status: 'ok', value: 'not checked (no database yet)' });
  } else if (fs.orphans > 0) {
    items.push({
      id: 'orphans',
      label: 'Orphan blobs',
      status: 'warn',
      value: `${fs.orphans} unreferenced (${formatBytes(fs.orphanBytes)})`,
      hint: "Nothing uses them. Run 'fsck --repair' to reclaim the space.",
    });
  } else {
    items.push({ id: 'orphans', label: 'Orphan blobs', status: 'ok', value: 'none' });
  }
  if (fs.hashesFailed.length) {
    items.push({
      id: 'hashes',
      label: 'Content hashes',
      status: 'fail',
      value: `${fs.hashesFailed.length} of ${fs.hashesChecked} recorded SHA-256 hash${fs.hashesChecked === 1 ? '' : 'es'} do not match`,
      hint: `Mismatch: ${fs.hashesFailed.slice(0, 3).join('; ')}`,
    });
  } else if (fs.hashesChecked > 0) {
    items.push({ id: 'hashes', label: 'Content hashes', status: 'ok', value: `${fs.hashesChecked} recorded SHA-256 hash${fs.hashesChecked === 1 ? '' : 'es'} verified` });
  } else {
    items.push({
      id: 'hashes',
      label: 'Content hashes',
      status: 'ok',
      value: 'none recorded yet',
      hint: "Run 'hash <file>' to record a SHA-256 that verify will re-check.",
    });
  }
  if (fs.deepBlobsChecked || fs.deepBlobFailures.length) {
    items.push({
      id: 'deep-blobs',
      label: 'All blob hashes',
      status: fs.deepBlobFailures.length ? 'fail' : 'ok',
      value: fs.deepBlobFailures.length
        ? `${fs.deepBlobFailures.length} of ${fs.deepBlobsChecked} referenced blob${fs.deepBlobsChecked === 1 ? '' : 's'} could not be hashed`
        : `${fs.deepBlobsChecked} referenced blob${fs.deepBlobsChecked === 1 ? '' : 's'} hashed byte-for-byte (SHA-256)`,
      ...(fs.deepBlobFailures.length ? { hint: fs.deepBlobFailures.slice(0, 3).join('; ') } : {}),
    });
  }
  return items;
}

async function analyze(db: DbDump, opfs: OpfsDump, deep: boolean): Promise<Analysis> {
  const fs: VerifyFs = {
    dbPresent: db.present,
    opfsPresent: opfs.present,
    files: 0,
    dirs: 0,
    blobs: opfs.blobs.size,
    blobsBytes: opfs.blobsBytes,
    snapshots: db.snapshots.length,
    orphans: 0,
    orphanBytes: 0,
    missingBlobs: [],
    sizeMismatches: [],
    badInodes: [],
    badParents: [],
    unreachable: 0,
    snapshotMissing: 0,
    journalRecords: opfs.journal.records,
    journalPending: 0,
    journalCorrupt: opfs.journal.corruptTail,
    hashesChecked: 0,
    hashesFailed: [],
    deepBlobsChecked: 0,
    deepBlobFailures: [],
    snapshotBad: [],
    settingsKeys: Object.keys(db.settings).length,
    lastAppliedSeq: db.lastApplied,
  };
  const byId = new Map<string, Inode>();
  for (const n of db.inodes) {
    if (!n || typeof n !== 'object' || typeof n.id !== 'string' || !n.id) {
      fs.badInodes.push('a record without an id');
      continue;
    }
    if (n.type !== 'file' && n.type !== 'dir') fs.badInodes.push(`${n.id}: bad type`);
    if (typeof n.name !== 'string') fs.badInodes.push(`${n.id}: bad name`);
    if (typeof n.size !== 'number' || !Number.isFinite(n.size) || n.size < 0) fs.badInodes.push(`${n.id}: bad size`);
    if (n.parentId !== null && typeof n.parentId !== 'string') fs.badInodes.push(`${n.id}: bad parent id`);
    byId.set(n.id, n);
  }
  const children = new Map<string, Inode[]>();
  for (const n of byId.values()) {
    if (!n.parentId) continue;
    const list = children.get(n.parentId);
    if (list) list.push(n);
    else children.set(n.parentId, [n]);
  }
  const root = byId.get('root');
  if (db.present && !root) fs.badInodes.push('root folder missing from the database');
  for (const n of byId.values()) {
    if (n.id === 'root') {
      if (n.parentId !== null) fs.badParents.push('root has a parent');
      continue;
    }
    if (!n.parentId) {
      fs.badParents.push(`${n.name || n.id}: no parent`);
      continue;
    }
    if (n.parentId === n.id) {
      fs.badParents.push(`${n.name || n.id}: is its own parent`);
      continue;
    }
    const p = byId.get(n.parentId);
    if (!p || p.type !== 'dir') fs.badParents.push(`${n.name || n.id}: parent missing`);
  }
  let reachable = 0;
  if (root) {
    const seen = new Set<string>(['root']);
    const stack: string[] = ['root'];
    while (stack.length) {
      const cur = stack.pop()!;
      for (const ch of children.get(cur) ?? []) {
        if (seen.has(ch.id)) continue;
        seen.add(ch.id);
        stack.push(ch.id);
        reachable++;
      }
    }
  }
  fs.unreachable = Math.max(0, byId.size - (root ? 1 : 0) - reachable);

  const liveBlobIds = new Set<string>();
  const refs = new Set<string>();
  const filesWithHash: Inode[] = [];
  for (const n of byId.values()) {
    if (n.type === 'dir') {
      fs.dirs++;
      continue;
    }
    if (n.type !== 'file') continue;
    fs.files++;
    if (typeof n.blobId !== 'string' || !BLOB_RE.test(n.blobId)) {
      fs.missingBlobs.push(`${n.name || n.id}: no valid blob id`);
      continue;
    }
    liveBlobIds.add(n.blobId);
    refs.add(n.blobId);
    const actual = opfs.blobs.get(n.blobId);
    if (actual === undefined) fs.missingBlobs.push(`${n.name || n.id} (${n.blobId.slice(0, 12)}...)`);
    else if (actual !== n.size) fs.sizeMismatches.push(`${n.name || n.id}: index ${n.size} bytes, blob ${actual} bytes`);
    if (typeof n.contentHash === 'string' && /^[a-f0-9]{64}$/i.test(n.contentHash)) filesWithHash.push(n);
  }
  for (const s of db.snapshots) {
    if (!s || typeof s !== 'object' || !s.files || typeof s.files !== 'object') {
      fs.snapshotBad.push('a checkpoint has an invalid shape');
      continue;
    }
    for (const [path, f] of Object.entries(s.files)) {
      if (!f || typeof f !== 'object' || typeof f.blobId !== 'string' || !BLOB_RE.test(f.blobId) || typeof f.size !== 'number' || !Number.isFinite(f.size) || f.size < 0) {
        fs.snapshotBad.push(`${path || '?'}: invalid checkpoint entry`);
        continue;
      }
      refs.add(f.blobId);
      const actual = opfs.blobs.get(f.blobId);
      if (actual === undefined) fs.snapshotMissing++;
      else if (actual !== f.size) fs.snapshotBad.push(`${path}: checkpoint says ${f.size} bytes, blob is ${actual}`);
    }
  }
  for (const [id, size] of opfs.blobs) {
    if (refs.has(id)) continue;
    fs.orphans++;
    fs.orphanBytes += size;
  }
  const lastApplied = db.lastApplied ?? 0;
  fs.journalPending = opfs.journal.seqs.filter((s) => s > lastApplied).length;

  if (deep && opfs.app) {
    const digests = new Map<string, string | undefined>();
    for (const id of refs) {
      if (!opfs.blobs.has(id)) continue;
      const file = await readBlobFile(opfs.app, id);
      let hex: string | undefined;
      if (file) {
        try {
          const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
          hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
        } catch {
          hex = undefined;
        }
      }
      digests.set(id, hex);
      fs.deepBlobsChecked++;
      if (!hex) fs.deepBlobFailures.push(`${id.slice(0, 12)}...: blob could not be read`);
    }
    for (const n of filesWithHash) {
      fs.hashesChecked++;
      const hex = n.blobId ? digests.get(n.blobId) : undefined;
      if (hex === undefined) fs.hashesFailed.push(`${n.name || n.id}: blob unavailable`);
      else if (hex !== (n.contentHash ?? '').toLowerCase()) fs.hashesFailed.push(n.name || n.id);
    }
  }

  // Newest change under /home/user for the backup check.
  let homeNewestChange = 0;
  const home = byId.get(SYS_IDS.user);
  if (home) {
    const seen = new Set<string>([home.id]);
    const stack: string[] = [home.id];
    while (stack.length) {
      const cur = stack.pop()!;
      for (const ch of children.get(cur) ?? []) {
        if (seen.has(ch.id)) continue;
        seen.add(ch.id);
        if (ch.type === 'dir') stack.push(ch.id);
        else if (ch.type === 'file' && typeof ch.modifiedAt === 'number' && ch.modifiedAt > homeNewestChange) homeNewestChange = ch.modifiedAt;
      }
    }
  }

  const checkEnv: CheckEnv = {
    pendingJournal: () => fs.journalPending,
    getSetting: <T>(key: string, fallback: T): T => (key in db.settings && db.settings[key] !== undefined ? (db.settings[key] as T) : fallback),
    homeNewestChange: () => homeNewestChange,
  };
  return { db, opfs, fs, items: buildFsItems(db, opfs, fs), homeNewestChange, checkEnv };
}

// ------------------------------------------------------------------ fetched files

function parsePrecache(text: string): { list: string[]; version: string | null } {
  const list: string[] = [];
  const m = /const PRECACHE = (\[[^\n]*\]);/.exec(text);
  if (m) {
    try {
      const arr = JSON.parse(m[1]!) as unknown;
      if (Array.isArray(arr)) for (const x of arr) if (typeof x === 'string') list.push(x);
    } catch {
      /* unreadable list: reported as empty */
    }
  }
  const v = /const VERSION = '([^']*)'/.exec(text);
  return { list, version: v ? v[1]! : null };
}

async function fetchWithTimeout(url: string, ms: number): Promise<Response> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    return await fetch(url, { signal: ctl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function mapLimited<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      await fn(items[i]!);
    }
  });
  await Promise.all(workers);
}

async function verifyFetched(input: VerifyRequest): Promise<{ items: VerifyItem[]; info: VerifyFetched }> {
  const info: VerifyFetched = {
    total: 0,
    cached: 0,
    network: 0,
    missing: [],
    swVersion: null,
    cacheName: null,
    cacheActive: false,
    controlled: !!input.controlled,
    pageLoaded: input.pageLoaded ?? 0,
    pageFailures: [...(input.pageFailures ?? [])],
  };
  let base: string;
  try {
    base = input.baseUrl ? new URL(input.baseUrl, self.location.href).href : new URL('../', self.location.href).href;
  } catch {
    base = new URL('../', self.location.href).href;
  }
  if (!base.endsWith('/')) base += '/';
  const abs = (u: string): string => {
    try {
      return new URL(u, base).href;
    } catch {
      return u;
    }
  };

  let swText = '';
  let swFrom: 'network' | 'cache' | 'none' = 'none';
  try {
    const res = await fetchWithTimeout(abs('sw.js'), 5000);
    if (res.ok) {
      swText = await res.text();
      swFrom = 'network';
    }
  } catch {
    /* offline or missing: try the cache below */
  }
  const cacheNames = typeof caches !== 'undefined' ? await caches.keys().catch(() => [] as string[]) : [];
  const xzCaches = cacheNames.filter((n) => n.startsWith('xzvac-'));
  if (!swText && typeof caches !== 'undefined') {
    for (const name of xzCaches) {
      try {
        const c = await caches.open(name);
        const hit = await c.match(abs('sw.js'));
        if (hit) {
          swText = await hit.text();
          swFrom = 'cache';
          break;
        }
      } catch {
        /* try the next cache */
      }
    }
  }
  const parsed = swText ? parsePrecache(swText) : { list: [] as string[], version: null as string | null };
  info.swVersion = parsed.version;
  const expectedCache = parsed.version ? `xzvac-${parsed.version}` : null;
  const cacheName = expectedCache && xzCaches.includes(expectedCache) ? expectedCache : ([...xzCaches].sort().at(-1) ?? null);
  info.cacheName = cacheName;
  info.cacheActive = !!(expectedCache && cacheName === expectedCache);
  let cache: Cache | undefined;
  if (typeof caches !== 'undefined' && cacheName) {
    try {
      cache = await caches.open(cacheName);
    } catch {
      cache = undefined;
    }
  }
  info.total = parsed.list.length;
  const notInCache: string[] = [];
  if (cache && parsed.list.length) {
    let cachedUrls = new Set<string>();
    try {
      cachedUrls = new Set((await cache.keys()).map((r) => r.url));
    } catch {
      /* treat as empty and fetch below */
    }
    for (const item of parsed.list) {
      if (cachedUrls.has(abs(item))) info.cached++;
      else notInCache.push(item);
    }
  } else {
    notInCache.push(...parsed.list);
  }
  await mapLimited(notInCache, 6, async (item) => {
    try {
      const res = await fetchWithTimeout(abs(item), 5000);
      if (res.ok) {
        info.network++;
        if (cache && info.cacheActive) {
          try {
            await cache.put(abs(item), res.clone());
          } catch {
            /* quota or opaque response: still fetched */
          }
        }
      } else {
        info.missing.push(item);
      }
    } catch {
      info.missing.push(item);
    }
  });

  const items: VerifyItem[] = [];
  let swStatus: Status = info.controlled ? 'ok' : 'warn';
  let swValue: string;
  if (swFrom === 'none' || !parsed.version) {
    swStatus = 'fail';
    swValue = 'sw.js could not be read, so the precache list is unknown';
  } else {
    swValue = `version ${parsed.version} (read from ${swFrom}); cache ${cacheName ?? 'missing'}${
      expectedCache && !info.cacheActive ? ` (expected ${expectedCache})` : ''
    }; controller: ${info.controlled ? 'yes' : 'no'}`;
    if (!info.cacheActive) swStatus = 'warn';
  }
  items.push({
    id: 'sw',
    label: 'Service worker',
    status: swStatus,
    value: swValue,
    ...(info.controlled ? {} : { hint: 'First visit or an update: the page is not controlled until the worker activates.' }),
  });
  items.push({
    id: 'precache',
    label: 'Precached files',
    status: parsed.list.length === 0 ? 'fail' : info.missing.length ? 'fail' : 'ok',
    value:
      parsed.list.length === 0
        ? 'no precache list found'
        : `${parsed.list.length} files: ${info.cached} in cache, ${info.network} fetched fresh, ${info.missing.length} missing`,
    ...(info.missing.length
      ? { hint: `Missing: ${info.missing.slice(0, 4).join(', ')}${info.missing.length > 4 ? ' ...' : ''}` }
      : {}),
  });
  items.push({
    id: 'page-resources',
    label: 'Page resources',
    status: info.pageFailures.length ? 'fail' : 'ok',
    value: `${info.pageLoaded} loaded, ${info.pageFailures.length} failed`,
    ...(info.pageFailures.length ? { hint: info.pageFailures.slice(0, 4).join('; ') } : {}),
  });
  const fullyCached = parsed.list.length > 0 && info.missing.length === 0 && info.cacheActive;
  items.push({
    id: 'offline',
    label: 'Offline copy',
    status: fullyCached ? 'ok' : 'warn',
    value: fullyCached
      ? 'every precached file is stored for offline use'
      : parsed.list.length > 0 && info.missing.length === 0
        ? `files are available, but cache ${expectedCache ?? ''} is not the active one`
        : 'some files are not available',
    ...(fullyCached ? {} : { hint: 'Reload while online once so the service worker can finish caching this version.' }),
  });
  return { items, info };
}

/** Lightweight offline cache check for the freshness badge (does not fetch missing assets). */
async function freshness(input: { baseUrl?: string; controlled?: boolean } = {}): Promise<AssetFreshness> {
  let base: string;
  try {
    base = input.baseUrl ? new URL(input.baseUrl, self.location.href).href : new URL('../', self.location.href).href;
  } catch {
    base = new URL('../', self.location.href).href;
  }
  if (!base.endsWith('/')) base += '/';
  const abs = (u: string): string => {
    try {
      return new URL(u, base).href;
    } catch {
      return u;
    }
  };
  const names = typeof caches !== 'undefined' ? await caches.keys().catch(() => [] as string[]) : [];
  const xz = names.filter((n) => n.startsWith('xzvac-'));
  let swText = '';
  try {
    const res = await fetchWithTimeout(abs('sw.js'), 5000);
    if (res.ok) swText = await res.text();
  } catch {
    /* offline */
  }
  if (!swText && typeof caches !== 'undefined') {
    for (const name of xz) {
      try {
        const hit = await (await caches.open(name)).match(abs('sw.js'));
        if (hit) {
          swText = await hit.text();
          break;
        }
      } catch {
        /* next */
      }
    }
  }
  const parsed = swText ? parsePrecache(swText) : { list: [] as string[], version: null as string | null };
  const expected = parsed.version ? `xzvac-${parsed.version}` : null;
  let cacheName = expected && xz.includes(expected) ? expected : ([...xz].sort().at(-1) ?? null);
  const cacheActive = !!(expected && cacheName === expected);
  const total = parsed.list.length;
  let cached = 0;
  if (cacheName && total && typeof caches !== 'undefined') {
    try {
      const cache = await caches.open(cacheName);
      const keys = new Set((await cache.keys()).map((r) => r.url));
      for (const item of parsed.list) if (keys.has(abs(item))) cached++;
    } catch {
      /* treat as unchecked */
    }
  }
  const missing = Math.max(0, total - cached);
  return {
    version: parsed.version,
    cacheName,
    cacheActive,
    controlled: !!input.controlled,
    total,
    cached,
    missing,
    stale: !parsed.version || total === 0 || !cacheActive || missing > 0,
  };
}

// ------------------------------------------------------------------ checks + verify

async function collectChecks(checkEnv: CheckEnv): Promise<CheckResult[]> {
  const out: CheckResult[] = [];
  for await (const r of runChecks(createChecks(checkEnv))) out.push(r);
  return out;
}

async function verify(input: VerifyRequest = {}): Promise<VerifyReport> {
  const t0 = performance.now();
  const notes: string[] = [];
  const [db, opfs] = await Promise.all([readDb(), readOpfs()]);
  const analysis = await analyze(db, opfs, input.deep === true);
  for (const n of analysis.opfs.scanNotes) notes.push(n);
  if (analysis.db.error) notes.push(`Database: ${analysis.db.error}`);
  if (analysis.opfs.error) notes.push(`OPFS: ${analysis.opfs.error}`);
  if (analysis.opfs.journal.error) notes.push(`Journal: ${analysis.opfs.journal.error}`);
  const works: VerifyItem[] = [
    { id: 'worker', label: 'Verify worker', status: 'ok', value: 'running in its own worker, separate from the core worker' },
  ];
  try {
    const results = await collectChecks(analysis.checkEnv);
    for (const r of results) {
      works.push({ id: r.id, label: r.label, status: r.status, value: r.value, ...(r.hint ? { hint: r.hint } : {}) });
    }
  } catch (e) {
    works.push({ id: 'checks', label: 'Standard checks', status: 'fail', value: 'the check runner failed' });
    notes.push(`Checks failed to run: ${(e as Error)?.message ?? String(e)}`);
  }
  const fetched = await verifyFetched(input);
  const all = [...works, ...fetched.items, ...analysis.items];
  const counts = summarize(all);
  return {
    ok: counts.fail === 0,
    at: Date.now(),
    ms: Math.max(0, performance.now() - t0),
    counts,
    works,
    fetched: fetched.items,
    filesystem: analysis.items,
    fetchedInfo: fetched.info,
    fs: analysis.fs,
    notes,
  };
}

async function runChecksNow(): Promise<CheckResult[]> {
  const [db, opfs] = await Promise.all([readDb(), readOpfs()]);
  const analysis = await analyze(db, opfs, false);
  return collectChecks(analysis.checkEnv);
}

// ------------------------------------------------------------------ BIOS (runs here, not in the core)

async function runBios(req: BiosRequest, host: VerifyHost): Promise<BiosResult> {
  const settings: Record<string, unknown> = { ...(await readDb()).settings };
  const env: SetupEnv = {
    version: req.version,
    buildHash: req.buildHash,
    buildDate: req.buildDate,
    orphanAt: req.orphanAt,
    commands: Array.isArray(req.commands) ? req.commands : [],
    render(frame) {
      try {
        const p = host.biosRender(frame) as Promise<void> | void;
        if (p && typeof (p as Promise<void>).then === 'function') void (p as Promise<void>).catch(() => undefined);
      } catch {
        /* the page went away */
      }
    },
    async enterScreen(kind) {
      return host.enterScreen(kind);
    },
    async wipeAll() {
      await host.wipeAll();
    },
    async applySetting(key, value) {
      await host.applySetting(key, value);
    },
    async saveSetting(key, value) {
      await host.saveSetting(key, value);
      if (value === undefined) delete settings[key];
      else settings[key] = value;
    },
    async getSetting<T>(key: string, fallback: T): Promise<T> {
      return key in settings && settings[key] !== undefined ? (settings[key] as T) : fallback;
    },
    async clientInfo() {
      return host.clientInfo();
    },
    async requestPersistence() {
      return host.requestPersistence();
    },
    async importText(accept: string) {
      return host.importTextFile(accept);
    },
    exportText(name: string, text: string, mime?: string) {
      host.exportTextFile(name, text, mime);
    },
    async storage(): Promise<StorageView> {
      let used = 0;
      let browserQuota = 0;
      try {
        const e = await navigator.storage.estimate();
        used = e.usage ?? 0;
        browserQuota = e.quota ?? 0;
      } catch {
        /* keep zeros */
      }
      const [db, opfs] = await Promise.all([readDb(), readOpfs()]);
      const a = await analyze(db, opfs, false);
      let persisted = false;
      try {
        persisted = await navigator.storage.persisted();
      } catch {
        /* not granted */
      }
      const limit = Math.min(CAP, browserQuota > 0 ? browserQuota : CAP);
      return {
        used,
        limit,
        cap: CAP,
        browserQuota,
        free: Math.max(0, limit - used - RESERVE),
        files: a.fs.files,
        dirs: a.fs.dirs,
        pendingJournal: a.fs.journalPending,
        persisted,
      };
    },
    runChecks() {
      return (async function* () {
        const [db, opfs] = await Promise.all([readDb(), readOpfs()]);
        const a = await analyze(db, opfs, false);
        for await (const r of runChecks(createChecks(a.checkEnv))) yield r;
      })();
    },
  };
  return runBiosFlow(env, req);
}

const api: VerifyWorkerApi = { verify, runChecks: runChecksNow, runBios, freshness };
Comlink.expose(api);
