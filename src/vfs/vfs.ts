import { XzError } from '../shell/errors';
import { freeName, key, validName } from './names';
import { Quota } from './quota';
import { Tree } from './tree';
import {
  commit as idbCommit,
  getMeta,
  loadAllInodes,
  loadSettings,
  loadSnapshots,
  saveSetting,
  saveSnapshots,
} from './idb';
import { decode, encode } from './journal';
import { maxSeq, planReplayRecords } from './recovery';
import type { Inode, InodeId, JournalRecord, Op, StoredSnapshot } from './types';
import { ROOT_ID, SYS_IDS } from './types';

export interface BlobInfo {
  id: string;
  size: number;
}

export interface JournalDevice {
  readAll(): Promise<Uint8Array>;
  append(bytes: Uint8Array): Promise<void>;
  rewrite(records: Uint8Array[]): Promise<void>;
}

export interface IoDevice {
  write(blobId: string, source: Blob, chunk?: number): Promise<number>;
  remove(blobId: string): Promise<void>;
  open(blobId: string): Promise<File>;
  exists(blobId: string): Promise<number | undefined>;
  list(): Promise<BlobInfo[]>;
  /** Optional: change the worker pool size for later jobs. */
  resize?(n: number): void;
}

export interface VfsInit {
  db: IDBDatabase;
  io: IoDevice;
  journal: JournalDevice;
  now?: () => number;
  randomId?: () => string;
}

interface Entry {
  seq: number;
  bytes: Uint8Array;
  ops: Op[];
  journaled: boolean;
}

export interface WriteNewOptions {
  dirId: InodeId;
  name: string;
  source: Blob;
  mime?: string;
  modifiedAt?: number;
  compressed?: boolean;
  /** I/O chunk size in bytes for this write (bench only; the default is 256 KB). */
  chunk?: number;
  trashedFrom?: string;
  trashedAt?: number;
}

const MAX_SNAPSHOTS = 50;

/** Count blob references from live inodes and from every checkpoint. */
export function blobRefs(inodes: Iterable<Inode>, snapshots: StoredSnapshot[] = []): Map<string, number> {
  const refs = new Map<string, number>();
  const add = (id: string | undefined) => {
    if (id) refs.set(id, (refs.get(id) ?? 0) + 1);
  };
  for (const n of inodes) if (n.type === 'file') add(n.blobId);
  for (const s of snapshots) for (const f of Object.values(s.files)) add(f.blobId);
  return refs;
}

export function newBlobId(): string {
  return crypto.randomUUID().replaceAll('-', '');
}

const SCAFFOLD: ReadonlyArray<{ id: string; parentId: string; name: string }> = [
  { id: ROOT_ID, parentId: '', name: '' },
  { id: SYS_IDS.bin, parentId: ROOT_ID, name: 'bin' },
  { id: SYS_IDS.home, parentId: ROOT_ID, name: 'home' },
  { id: SYS_IDS.user, parentId: SYS_IDS.home, name: 'user' },
  { id: SYS_IDS.documents, parentId: SYS_IDS.user, name: 'documents' },
  { id: SYS_IDS.media, parentId: SYS_IDS.user, name: 'media' },
  { id: SYS_IDS.images, parentId: SYS_IDS.media, name: 'images' },
  { id: SYS_IDS.videos, parentId: SYS_IDS.media, name: 'videos' },
  { id: SYS_IDS.system, parentId: ROOT_ID, name: 'system' },
  { id: SYS_IDS.bios, parentId: SYS_IDS.system, name: 'bios' },
  { id: SYS_IDS.logs, parentId: SYS_IDS.system, name: 'logs' },
  { id: SYS_IDS.tmp, parentId: SYS_IDS.system, name: 'tmp' },
  { id: SYS_IDS.trash, parentId: SYS_IDS.system, name: 'trash' },
  { id: SYS_IDS.bench, parentId: SYS_IDS.system, name: 'bench' },
  { id: SYS_IDS.lost, parentId: ROOT_ID, name: 'lost+found' },
];

export class Vfs {
  readonly tree = new Tree(ROOT_ID);
  readonly quota: Quota;
  recovered = 0;
  warnings: string[] = [];
  settings: Record<string, unknown> = {};
  snapshots: StoredSnapshot[] = [];
  readonly sessionStart = Date.now();
  private seq = 0;
  private uncommitted: Entry[] = [];
  private pendingIdb: Entry[] = [];
  private journalChain: Promise<unknown> = Promise.resolve();
  private flushChain: Promise<void> = Promise.resolve();
  private applyChain: Promise<unknown> = Promise.resolve();
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  private commitRetries = 0;
  private candidateBlobs = new Set<string>();
  private journalDirty = false;
  private reserved = new Map<InodeId, Set<string>>();

  /** Monotonic persisted tree revision (journal/IDB sequence); changes with every VFS apply. */
  get revision(): number {
    return this.seq;
  }

  /** Allocate a fresh inode id using the VFS id source (used by batched IDE copy). */
  newId(): string {
    return this.randomId();
  }

  constructor(
    readonly db: IDBDatabase,
    readonly io: IoDevice,
    readonly journal: JournalDevice,
    private readonly now: () => number = () => Date.now(),
    private readonly randomId: () => string = () => crypto.randomUUID(),
  ) {
    this.quota = new Quota(async () => {
      const e = await navigator.storage.estimate();
      return { usage: e.usage ?? 0, quota: e.quota ?? 0 };
    });
  }

  static async open(init: VfsInit): Promise<Vfs> {
    const vfs = new Vfs(init.db, init.io, init.journal, init.now, init.randomId);
    await vfs.init();
    return vfs;
  }

  private async init(): Promise<void> {
    this.settings = await loadSettings(this.db);
    this.snapshots = await loadSnapshots(this.db);
    const lastApplied = (await getMeta<number>(this.db, 'lastAppliedSeq')) ?? 0;
    const bytes = await this.journal.readAll();
    const records = decode(bytes);
    const plan = planReplayRecords(records, lastApplied);
    if (plan.records) {
      await idbCommit(this.db, plan.puts, plan.dels, plan.lastSeq);
      this.recovered = plan.files;
    }
    await this.journal.rewrite([]);
    this.journalDirty = false;
    const all = await loadAllInodes(this.db);
    this.tree.load(all);
    this.seq = Math.max(lastApplied, plan.lastSeq, maxSeq(records), 0);

    // First-run scaffolding (root + fixed folders). Never duplicates existing folders.
    const ops: Op[] = [];
    const scaffold = new Set(SCAFFOLD.map((s) => s.id));
    for (const s of SCAFFOLD) {
      if (this.tree.get(s.id)) continue;
      if (s.parentId && !this.tree.get(s.parentId) && !all.some((n) => n.id === s.parentId)) {
        // parent is created earlier in the list
      }
      const path = s.parentId ? this.tree.pathOf(s.parentId) + '/' + s.name : '/';
      const existing = this.tree.lookup(path);
      if (existing) continue;
      const ts = this.now();
      ops.push({
        op: 'put',
        node: {
          id: s.id,
          parentId: s.parentId || null,
          name: s.name,
          type: 'dir',
          size: 0,
          mime: '',
          createdAt: ts,
          modifiedAt: ts,
          compressed: false,
        },
      });
    }
    void scaffold;
    if (ops.length) await this.apply(ops);

    await this.quota.refresh();
  }

  // ---------------------------------------------------------------- settings

  getSetting<T>(keyName: string, fallback: T): T {
    const v = this.settings[keyName];
    return v === undefined ? fallback : (v as T);
  }

  async setSetting(keyName: string, value: unknown): Promise<void> {
    if (value === undefined) delete this.settings[keyName];
    else this.settings[keyName] = value;
    await saveSetting(this.db, keyName, value);
  }

  // ---------------------------------------------------------------- journal + commits

  private journalRun<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.journalChain.then(fn);
    this.journalChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private applySerial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.applyChain.then(fn);
    this.applyChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** Append one atomic journal record, then make it visible in the in-memory tree. */
  apply(ops: Op[]): Promise<void> {
    if (!ops.length) return Promise.resolve();
    return this.applySerial(() => this.doApply(ops));
  }

  private async doApply(ops: Op[]): Promise<void> {
    const rec: JournalRecord = { seq: this.seq + 1, ts: this.now(), ops };
    const bytes = encode(rec);
    const entry: Entry = { seq: rec.seq, bytes, ops, journaled: false };
    this.seq = rec.seq;
    this.uncommitted.push(entry);
    try {
      await this.journalRun(async () => {
        await this.journal.append(bytes);
        entry.journaled = true;
        this.journalDirty = true;
      });
    } catch (e) {
      const i = this.uncommitted.indexOf(entry);
      if (i >= 0) this.uncommitted.splice(i, 1);
      throw e;
    }
    this.applyToTree(ops);
    this.pendingIdb.push(entry);
    this.scheduleFlush();
  }

  private applyToTree(ops: Op[]): void {
    for (const op of ops) {
      if (op.op === 'put') {
        const old = this.tree.get(op.node.id);
        if (old?.blobId && old.blobId !== op.node.blobId) this.candidateBlobs.add(old.blobId);
        // A blob may be (re)referenced by a clone while an earlier garbage pass is still running.
        if (op.node.blobId) this.candidateBlobs.delete(op.node.blobId);
        this.tree.put(op.node);
      } else {
        const old = this.tree.delete(op.id);
        if (old?.blobId) this.candidateBlobs.add(old.blobId);
      }
    }
  }

  private scheduleFlush(ms = 100): void {
    if (this.pendingIdb.length >= 50) {
      void this.flush().catch(() => {});
      return;
    }
    if (this.flushTimer !== undefined) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined;
      void this.flush().catch(() => {});
    }, ms);
  }

  /** Flush queued IndexedDB changes now. */
  flush(): Promise<void> {
    if (this.flushTimer !== undefined) {
      clearTimeout(this.flushTimer);
      this.flushTimer = undefined;
    }
    const run = this.flushChain.then(() => this.flushOnce());
    this.flushChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** Flush and wait until every applied record is durable in IndexedDB. */
  async commitNow(): Promise<void> {
    for (let i = 0; i < 100; i++) {
      await this.flush();
      if (!this.pendingIdb.length) break;
    }
    await this.flushChain;
  }

  private async flushOnce(): Promise<void> {
    const batch = this.pendingIdb.splice(0);
    if (batch.length) {
      const puts = new Map<string, Inode>();
      const dels = new Set<string>();
      for (const entry of batch) {
        for (const op of entry.ops) {
          if (op.op === 'put') {
            puts.set(op.node.id, op.node);
            dels.delete(op.node.id);
          } else {
            puts.delete(op.id);
            dels.add(op.id);
          }
        }
      }
      try {
        await idbCommit(this.db, [...puts.values()], [...dels], batch.at(-1)!.seq);
        this.commitRetries = 0;
        // Committed records are durable in IndexedDB now; the journal only has to keep
        // records that are not committed yet, so it is compacted back to those.
        const committed = new Set(batch);
        this.uncommitted = this.uncommitted.filter((e) => !committed.has(e));
      } catch {
        // A failed commit must not lose the batch or break the chain: keep it and retry.
        this.pendingIdb.unshift(...batch);
        this.warnings.push('Saving metadata failed; XZvac will retry. Your journal is intact.');
        this.commitRetries++;
        this.scheduleFlush(Math.min(5000, 500 * this.commitRetries));
        throw new Error('The index could not be saved yet. Your changes are in the journal and will be retried.');
      }
    }
    if (this.journalDirty) await this.compactJournal();
    if (this.candidateBlobs.size) await this.collectGarbage();
  }

  private compactJournal(): Promise<void> {
    this.journalDirty = false;
    return this.journalRun(async () => {
      const keep = this.uncommitted.filter((e) => e.journaled).map((e) => e.bytes);
      await this.journal.rewrite(keep);
    });
  }

  private async collectGarbage(): Promise<void> {
    const candidates = [...this.candidateBlobs];
    this.candidateBlobs.clear();
    for (const id of candidates) {
      let refs = blobRefs(this.tree.all(), this.snapshots);
      if (refs.has(id)) {
        this.candidateBlobs.delete(id);
        continue;
      }
      try {
        const size = await this.io.exists(id);
        // Re-check after the await: an apply() may have referenced the blob meanwhile.
        refs = blobRefs(this.tree.all(), this.snapshots);
        if (refs.has(id)) {
          this.candidateBlobs.delete(id);
          continue;
        }
        await this.io.remove(id);
        if (size) this.quota.noteFreed(size);
      } catch {
        this.candidateBlobs.add(id);
      }
    }
  }

  get pendingJournal(): number {
    return this.uncommitted.length;
  }

  get pendingDb(): number {
    return this.pendingIdb.length;
  }

  // ---------------------------------------------------------------- names

  reserveName(parentId: InodeId, wanted: string): string {
    let set = this.reserved.get(parentId);
    if (!set) this.reserved.set(parentId, (set = new Set()));
    const name = freeName(wanted, (n) => this.tree.has(parentId, n) || set!.has(key(n)));
    set.add(key(name));
    return name;
  }

  releaseName(parentId: InodeId, name: string): void {
    this.reserved.get(parentId)?.delete(key(name));
  }

  // ---------------------------------------------------------------- file operations

  async writeNewFile(opts: WriteNewOptions): Promise<Inode> {
    if (!this.tree.get(opts.dirId)) throw new XzError('notFound', opts.name);
    const release = this.quota.reserve(opts.source.size);
    const blobId = newBlobId();
    let written = 0;
    let committed = false;
    try {
      written = await this.io.write(blobId, opts.source, opts.chunk);
      if (written !== opts.source.size) throw new Error('the file changed while it was being read');
      const name = this.reserveName(opts.dirId, opts.name);
      try {
        const ts = this.now();
        const node: Inode = {
          id: this.randomId(),
          parentId: opts.dirId,
          name,
          type: 'file',
          size: written,
          mime: opts.mime ?? (opts.source.type || 'application/octet-stream'),
          createdAt: ts,
          modifiedAt: opts.modifiedAt ?? ts,
          blobId,
          compressed: opts.compressed ?? false,
        };
        if (opts.trashedFrom !== undefined) node.trashedFrom = opts.trashedFrom;
        if (opts.trashedAt !== undefined) node.trashedAt = opts.trashedAt;
        await this.apply([{ op: 'put', node }]);
        committed = true;
        return node;
      } finally {
        this.releaseName(opts.dirId, name);
      }
    } finally {
      release(committed ? written : 0);
      if (!committed) await this.io.remove(blobId).catch(() => {});
    }
  }

  /**
   * Create a new inode that shares the source file's immutable blob (copy / link / trash).
   * Metadata only: no bytes are written and no quota is consumed until one copy changes.
   */
  async cloneFile(
    source: Inode,
    dirId: InodeId,
    name: string,
    patch: { trashedFrom?: string; trashedAt?: number; modifiedAt?: number } = {},
  ): Promise<Inode> {
    if (source.type !== 'file' || !source.blobId) throw new XzError('isDir', source.name);
    if (!this.tree.get(dirId)) throw new XzError('notFound', name);
    const finalName = this.reserveName(dirId, name);
    try {
      const ts = this.now();
      const node: Inode = {
        id: this.randomId(),
        parentId: dirId,
        name: finalName,
        type: 'file',
        size: source.size,
        mime: source.mime,
        createdAt: ts,
        modifiedAt: patch.modifiedAt ?? ts,
        blobId: source.blobId,
        compressed: source.compressed,
      };
      if (patch.trashedFrom !== undefined) node.trashedFrom = patch.trashedFrom;
      if (patch.trashedAt !== undefined) node.trashedAt = patch.trashedAt;
      await this.apply([{ op: 'put', node }]);
      return node;
    } finally {
      this.releaseName(dirId, finalName);
    }
  }

  /** Replace a file's bytes with a new immutable blob; the old blob is collected after commit. */
  async replaceContent(
    node: Inode,
    source: Blob,
    patch: { name?: string; mime?: string; modifiedAt?: number; compressed?: boolean } = {},
  ): Promise<Inode> {
    const release = this.quota.reserve(source.size);
    const blobId = newBlobId();
    let written = 0;
    let committed = false;
    try {
      written = await this.io.write(blobId, source);
      if (written !== source.size) throw new Error('the file changed while it was being read');
      const current = this.tree.get(node.id);
      if (!current || current.type !== 'file') throw new XzError('notFound', node.name);
      const next: Inode = {
        ...current,
        name: patch.name ?? current.name,
        size: written,
        mime: patch.mime ?? current.mime,
        modifiedAt: patch.modifiedAt ?? this.now(),
        blobId,
        compressed: patch.compressed ?? current.compressed,
      };
      delete next.contentHash;
      await this.apply([{ op: 'put', node: next }]);
      committed = true;
      return next;
    } finally {
      release(committed ? written : 0);
      if (!committed) await this.io.remove(blobId).catch(() => {});
    }
  }

  async writeBytes(node: Inode, bytes: Uint8Array, mime?: string): Promise<Inode> {
    const blob = new Blob([bytes as unknown as BlobPart], { type: mime ?? node.mime ?? 'application/octet-stream' });
    return this.replaceContent(node, blob, mime ? { mime } : {});
  }

  async openBlob(node: Inode): Promise<File> {
    if (node.type !== 'file' || !node.blobId) throw new XzError('notFound', node.name);
    return this.io.open(node.blobId);
  }

  async readBytes(node: Inode, max?: number): Promise<Uint8Array> {
    const file = await this.openBlob(node);
    const slice = max !== undefined ? file.slice(0, max) : file;
    return new Uint8Array(await slice.arrayBuffer());
  }

  // ---------------------------------------------------------------- directories

  /** Create a folder and any missing parents. Returns the final folder inode. */
  async mkdirs(path: string, created?: Inode[]): Promise<Inode> {
    const parts = path.split('/').filter(Boolean);
    let parent = this.tree.get(ROOT_ID)!;
    const ops: Op[] = [];
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]!;
      const existing = this.tree.childByName(parent.id, part);
      if (existing) {
        if (existing.type !== 'dir') throw new XzError('notDir', part);
        parent = existing;
        continue;
      }
      if (!validName(part)) throw new XzError('badName', part);
      const ts = this.now();
      const node: Inode = {
        id: this.randomId(),
        parentId: parent.id,
        name: part.normalize('NFC'),
        type: 'dir',
        size: 0,
        mime: '',
        createdAt: ts,
        modifiedAt: ts,
        compressed: false,
      };
      ops.push({ op: 'put', node });
      parent = node;
      created?.push(node);
    }
    if (ops.length) {
      // Apply against the live tree so each new folder becomes addressable for the next one.
      await this.apply(ops);
    }
    return this.tree.get(parent.id) ?? parent;
  }

  /** Build delete ops for a node and everything below it. */
  deleteOps(node: Inode): Op[] {
    const ops: Op[] = [];
    if (node.type === 'dir') {
      for (const d of this.tree.descendants(node.id)) ops.push({ op: 'del', id: d.id });
    }
    ops.push({ op: 'del', id: node.id });
    return ops;
  }

  // ---------------------------------------------------------------- checkpoints

  /**
   * Capture files under C:\home\user as a checkpoint. When `include` is given,
   * only those files/folders (absolute /home/user paths) are captured and the
   * checkpoint records its scope so comparisons and restores stay within it.
   */
  async saveSnapshot(message: string, include?: readonly string[]): Promise<StoredSnapshot> {
    const files: StoredSnapshot['files'] = {};
    const home = this.tree.get(SYS_IDS.user) ?? this.tree.lookup('/home/user');
    let scope: string[] | undefined;
    if (include && include.length) {
      const norm = (p: string): string => {
        const s = p.trim().replace(/\\/g, '/').replace(/\/+/g, '/').replace(/\/+$/, '');
        return s || '/';
      };
      const items = [...new Set(include.map(norm))].sort();
      if (!(items.length === 1 && items[0] === '/home/user')) {
        for (const p of items) {
          if (!p.startsWith('/home/user/') || p.includes('/../') || p.endsWith('/..')) throw new XzError('notFound', p);
        }
        scope = items;
      }
    }
    if (home) {
      const all = [home, ...this.tree.descendants(home.id)];
      for (const n of all) {
        if (n.type !== 'file' || !n.blobId) continue;
        const path = this.tree.pathOf(n.id);
        if (scope && !scope.some((s) => path === s || path.startsWith(s + '/'))) continue;
        files[path] = { blobId: n.blobId, size: n.size, mime: n.mime };
      }
    }
    const snap: StoredSnapshot = { id: this.randomId(), message, at: this.now(), files, ...(scope ? { scope } : {}) };
    const next = [...this.snapshots, snap];
    const removed: StoredSnapshot[] = [];
    while (next.length > MAX_SNAPSHOTS) {
      const old = next.shift();
      if (old) removed.push(old);
    }
    await saveSnapshots(this.db, [snap], removed.map((s) => s.id));
    // Only update memory and queue garbage once the write succeeded.
    this.snapshots = next;
    for (const old of removed) for (const f of Object.values(old.files)) this.candidateBlobs.add(f.blobId);
    if (removed.length) await this.collectGarbage();
    return snap;
  }

  /**
   * Restore files from a checkpoint. With no `target`, a full checkpoint restores
   * /home/user and a partial checkpoint restores its recorded scope. With
   * `target` (a file or folder under /home/user), only that file/folder is
   * restored. Files created since the checkpoint inside the restored scope are
   * removed; unchanged blobs are reused. Throws before changing anything if a
   * referenced blob is missing.
   */
  async restoreSnapshot(
    snap: StoredSnapshot,
    target?: string,
  ): Promise<{ restored: number; deleted: number; unchanged: number; scopes: string[] }> {
    const home = this.tree.get(SYS_IDS.user) ?? this.tree.lookup('/home/user');
    if (!home) throw new XzError('notFound', '/home/user');
    const norm = (p: string): string => {
      let s = p.trim().replace(/\\/g, '/').replace(/\/+/g, '/');
      if (!s.startsWith('/')) s = '/home/user/' + s.replace(/^\.?\//, '');
      s = s.replace(/\/+$/, '');
      return s || '/';
    };
    interface Scope { path: string; folder: boolean; }
    const classify = (abs: string): Scope => {
      if (abs === '/home/user') return { path: abs, folder: true };
      const under = Object.keys(snap.files).some((p) => { const n = norm(p); return n.startsWith(abs + '/'); });
      const exact = Object.keys(snap.files).some((p) => norm(p) === abs);
      const live = this.tree.lookup(abs);
      if (under) return { path: abs, folder: true };
      if (exact) return { path: abs, folder: false };
      if (live?.type === 'dir') return { path: abs, folder: true };
      return { path: abs, folder: false };
    };
    const validate = (raw: string): string => {
      const abs = norm(raw);
      if (abs !== '/home/user' && !abs.startsWith('/home/user/')) throw new Error('That path is outside /home/user.');
      if (abs.split('/').some((part) => part === '..' || part === '.')) throw new Error('That path is not allowed.');
      if (raw.includes('\\') || raw.includes('\0')) throw new Error('That path is not allowed.');
      return abs;
    };
    let scopes: Scope[];
    if (target !== undefined && target.trim() !== '') {
      const abs = validate(target);
      if (abs !== '/home/user') {
        const existsInSnap = Object.keys(snap.files).some((p) => { const n = norm(p); return n === abs || n.startsWith(abs + '/'); });
        const live = this.tree.lookup(abs);
        if (!existsInSnap && !live) throw new Error(`No file or folder called '${abs.replace(/^\/home\/user\/?/, '')}'.`);
      }
      scopes = [classify(abs)];
    } else if (snap.scope && snap.scope.length) {
      scopes = snap.scope.map((p) => classify(validate(p)));
    } else {
      scopes = [{ path: '/home/user', folder: true }];
    }
    const inScope = (path: string, scope: Scope): boolean =>
      scope.folder ? path === scope.path || path.startsWith(scope.path + '/') : path === scope.path;
    const entries = Object.entries(snap.files)
      .map(([p, f]) => ({ path: norm(p), ...f }))
      .filter((e) => scopes.some((s) => inScope(e.path, s)))
      .sort((a, b) => a.path.localeCompare(b.path));
    for (const e of entries) {
      const exists = await this.io.exists(e.blobId);
      if (exists === undefined) throw new Error(`Checkpoint blob for '${e.path.replace(/^\/home\/user\//, '')}' is missing; nothing was changed.`);
    }
    const entryPaths = new Set(entries.map((e) => e.path));
    const delIds = new Set<string>();
    const noteDelete = (node: Inode): void => {
      for (const op of this.deleteOps(node)) if (op.op === 'del') delIds.add(op.id);
    };
    // Conflicting live nodes: a live file where a snapshot folder is needed, or a
    // live folder where a snapshot file must go.
    const neededDirs = new Set<string>();
    for (const e of entries) {
      let parent = e.path.slice(0, e.path.lastIndexOf('/'));
      while (parent.startsWith('/home/user/')) {
        neededDirs.add(parent);
        const n = this.tree.lookup(parent);
        if (n) {
          if (n.type === 'file') noteDelete(n);
          break;
        }
        parent = parent.slice(0, parent.lastIndexOf('/'));
      }
      const at = this.tree.lookup(e.path);
      if (at && at.type === 'dir') noteDelete(at);
    }
    // Files not present in the checkpoint inside restored scope are removed.
    const allDesc = this.tree.descendants(home.id);
    for (const n of allDesc) {
      if (n.type !== 'file') continue;
      const path = this.tree.pathOf(n.id);
      if (!scopes.some((s) => inScope(path, s))) continue;
      if (!entryPaths.has(path)) noteDelete(n);
    }
    for (const s of scopes) {
      if (!s.folder) {
        const live = this.tree.lookup(s.path);
        if (live && !entryPaths.has(s.path)) noteDelete(live);
      }
    }
    const delOps: Op[] = [...delIds].map((id) => ({ op: 'del' as const, id }));
    if (delOps.length) await this.apply(delOps);
    let restored = 0;
    let unchanged = 0;
    for (const e of entries) {
      const parentPath = e.path.slice(0, e.path.lastIndexOf('/')) || '/home/user';
      const parent = await this.mkdirs(parentPath);
      const name = e.path.slice(e.path.lastIndexOf('/') + 1);
      const existing = this.tree.lookup(e.path);
      const ts = this.now();
      if (existing && existing.type === 'file') {
        if (existing.blobId === e.blobId && existing.size === e.size) {
          unchanged++;
          continue;
        }
        const next: Inode = {
          ...existing,
          blobId: e.blobId,
          size: e.size,
          mime: e.mime || existing.mime,
          modifiedAt: ts,
          compressed: false,
        };
        delete next.contentHash;
        await this.apply([{ op: 'put', node: next }]);
        restored++;
      } else if (existing && existing.type === 'dir') {
        await this.apply(this.deleteOps(existing));
        await this.mkdirs(parentPath);
        const node: Inode = {
          id: this.randomId(), parentId: parent.id, name, type: 'file', size: e.size,
          mime: e.mime || 'application/octet-stream', createdAt: ts, modifiedAt: ts, blobId: e.blobId, compressed: false,
        };
        await this.apply([{ op: 'put', node }]);
        restored++;
      } else {
        const node: Inode = {
          id: this.randomId(), parentId: parent.id, name, type: 'file', size: e.size,
          mime: e.mime || 'application/octet-stream', createdAt: ts, modifiedAt: ts, blobId: e.blobId, compressed: false,
        };
        await this.apply([{ op: 'put', node }]);
        restored++;
      }
    }
    return { restored, deleted: delOps.length, unchanged, scopes: scopes.map((s) => s.path) };
  }

  /** Capture settings + state for full backup. */
  exportMeta(): { settings: Record<string, unknown>; snapshots: StoredSnapshot[]; seq: number } {
    return { settings: { ...this.settings }, snapshots: [...this.snapshots], seq: this.seq };
  }
}

export type { Inode, InodeId, Op, StoredSnapshot };
