/// <reference lib="webworker" />
import * as Comlink from 'comlink';
import { clearLog } from './log';
import { addLog, logError } from './log';
import { completeLine } from './complete';
import { executeLine, type ExecBase } from './executor';
import { importItems, type ImportSource } from './importer';
import { IoPool } from './io-pool';
import { jobs } from './jobs';
import { perf, recordCommand } from './perf';
import type { Ctx, SessionState } from './context';
import type { BootReport, CoreApi, ImportItem, ImportReport, MainApi } from './protocol';
import { runtime } from './runtime';
import { openDb, DB_NAME, STORES } from '../vfs/idb';
import { OpfsJournal } from '../vfs/opfs-journal';
import { Vfs, blobRefs } from '../vfs/vfs';
import type { Op, StoredSnapshot } from '../vfs/types';
import { SYS_IDS, ROOT_ID } from '../vfs/types';
import { textCache } from '../vfs/textcache';
import { BUILD_SETTING, resolveActiveVersion } from './builds';

const VERSION = typeof __VERSION__ !== 'undefined' ? __VERSION__ : '1.1.0';
const HISTORY_MAX = 1000;

let main: MainApi | null = null;
let db: IDBDatabase | null = null;
let journal: OpfsJournal | null = null;
let ioPool: IoPool | null = null;
let vfs: Vfs | null = null;
let currentCtl: AbortController | null = null;
let cwd = '/home/user';
let prevCwd = '/home/user';
let cols = 80;
let rows = 24;
let history: string[] = [];
let shuttingDown = false;
let orphanScanTimer: ReturnType<typeof setTimeout> | undefined;
let busyOps = 0;
let idleRunning = false;

const state: SessionState = {
  unknownHintShown: false,
  debug: false,
  evalConfirmed: false,
  optimizeNoticeShown: false,
  uploadsOn: false,
  replayDepth: 0,
  suppressHistory: false,
  privacyNoteShown: false,
};

function requireMain(): MainApi {
  if (!main) throw new Error('XZvac is still starting.');
  return main;
}

function requireVfs(): Vfs {
  if (!vfs) throw new Error('XZvac storage is not open.');
  return vfs;
}

/** Mark a mutating tool/import operation busy so idle GC never runs alongside it. */
async function guarded<T>(fn: () => Promise<T>): Promise<T> {
  if (shuttingDown) throw new Error('XZvac is shutting down.');
  while (idleRunning) await new Promise((r) => setTimeout(r, 10));
  busyOps++;
  if (orphanScanTimer !== undefined) {
    clearTimeout(orphanScanTimer);
    orphanScanTimer = undefined;
  }
  try {
    return await fn();
  } finally {
    busyOps--;
  }
}

async function persistHistory(): Promise<void> {
  const v = requireVfs();
  await v.setSetting('history', history.slice(-HISTORY_MAX));
}

const base: ExecBase = {
  get cwd() {
    return cwd;
  },
  setCwd(path: string) {
    if (path !== cwd) prevCwd = cwd;
    cwd = path;
  },
  get cols() {
    return cols;
  },
  get rows() {
    return rows;
  },
  out(text: string) {
    void main?.write(text);
  },
  err(text: string) {
    void main?.write(text.endsWith('\n') ? text : text + '\n');
  },
  get vfs() {
    return requireVfs();
  },
  get ui() {
    return requireMain();
  },
  get signal() {
    return currentCtl?.signal ?? new AbortController().signal;
  },
  get history() {
    return history;
  },
  state,
  persistHistory,
  async run(line: string, opts?: { replay?: boolean }): Promise<number> {
    const depth = state.replayDepth;
    if (opts?.replay) state.replayDepth = depth + 1;
    try {
      return await executeLine(line, base);
    } finally {
      state.replayDepth = depth;
    }
  },
};

// Added by TS at the call site: base lacks name/args/rawTokens, which executeLine fills in.
const baseForExec = base as ExecBase;

function scheduleOrphanScan(delayMs: number): void {
  if (orphanScanTimer !== undefined) clearTimeout(orphanScanTimer);
  orphanScanTimer = setTimeout(() => {
    orphanScanTimer = undefined;
    if (shuttingDown) return;
    void scanOrphans(false, false).catch((e) => logError(e, 'orphan scan'));
  }, delayMs);
}

/**
 * Remove blob files that are not referenced by any live inode or checkpoint.
 * Never runs while a command is active, so an in-flight immutable write cannot
 * be mistaken for an orphan.
 */
async function scanOrphans(remove: boolean, verbose: boolean): Promise<{ orphans: string[]; referenced: number }> {
  const v = requireVfs();
  const io = ioPool;
  if (!io) return { orphans: [], referenced: 0 };
  await v.commitNow();
  const refs = blobRefs(v.tree.all(), v.snapshots);
  const blobs = await io.list();
  const orphans: string[] = [];
  let orphanBytes = 0;
  for (const b of blobs) {
    if (!refs.has(b.id)) {
      orphans.push(b.id);
      orphanBytes += b.size;
    }
  }
  if (remove) {
    for (const id of orphans) await io.remove(id).catch(() => undefined);
    if (orphans.length) await v.quota.refresh();
  }
  runtime.hooks = runtime.hooks ?? null;
  if (runtime.hooks) runtime.hooks.lastOrphanScan = Date.now();
  if (verbose) addLog('info', `orphan scan: ${orphans.length} orphan blobs (${orphanBytes} bytes), ${refs.size} referenced`);
  return { orphans, referenced: refs.size };
}

async function cleanupTmp(): Promise<void> {
  const v = requireVfs();
  const tmp = v.tree.get(SYS_IDS.tmp) ?? v.tree.lookup('/system/tmp');
  if (!tmp) return;
  const kids = v.tree.children(tmp.id);
  if (!kids.length) return;
  const ops: Op[] = [];
  for (const k of kids) ops.push(...v.deleteOps(k));
  if (ops.length) await v.apply(ops);
}

async function boot(mainApi: MainApi): Promise<BootReport> {
  main = mainApi;
  const warnings: string[] = [];

  db = await openDb();
  journal = await OpfsJournal.open();
  ioPool = new IoPool();
  vfs = await Vfs.open({ db, io: ioPool, journal });
  addLog('info', `boot: ${vfs.tree.nodes.size} inodes, ${vfs.recovered} recovered`);

  history = (await vfs.getSetting<string[]>('history', [])) ?? [];
  if (!Array.isArray(history)) history = [];
  history = history.filter((h) => typeof h === 'string').slice(-HISTORY_MAX);

  state.uploadsOn = false;
  state.debug = (await vfs.getSetting<boolean>('debug', false)) === true;

  // Clear C:\system\tmp (step 10). Drafts live outside it, so nothing is lost.
  await cleanupTmp();

  // Apply saved appearance settings to the main thread. The font is always IBM VGA.
  const theme = await vfs.getSetting<string>('theme', 'cmd');
  const fontSize = await vfs.getSetting<number>('font.size', 16);
  const prompt = await vfs.getSetting<string>('prompt', 'cmd');
  await main.applySetting('theme', theme);
  await main.applySetting('font.size', fontSize);
  await main.applySetting('prompt', prompt);

  // Make the first-run folders and tmp cleanup durable before the prompt appears.
  await vfs.commitNow();
  await vfs.quota.refresh();
  if (vfs.quota.browserQuota > 0 && vfs.quota.browserQuota < 2 * 1024 ** 3) {
    warnings.push('Note: this browser is only offering a small amount of space. Private windows and "delete site data on close" can do that.');
  }
  for (const w of vfs.warnings.splice(0)) warnings.push(w);

  runtime.hooks = {
    async resetAll() {
      shuttingDown = true;
      if (orphanScanTimer !== undefined) clearTimeout(orphanScanTimer);
      try {
        await vfs?.commitNow();
      } catch {
        /* best effort */
      }
      journal?.close();
      journal = null;
      try {
        db?.close();
      } catch {
        /* ignore */
      }
      db = null;
      ioPool?.releaseIdle();
      ioPool = null;
      vfs = null;
      await deleteDatabase(DB_NAME);
      try {
        const root = await navigator.storage.getDirectory();
        await root.removeEntry('xzvac', { recursive: true });
      } catch (e) {
        if ((e as DOMException)?.name !== 'NotFoundError') throw e;
      }
      textCache.clear();
      clearLog();
      // Workers have no localStorage/sessionStorage: ask the page to clear its own keys.
      try {
        await main?.clearLocalData();
      } catch {
        /* best effort */
      }
      void sessionStorageKeys;
      void localKeys;
    },
    async releaseIdle() {
      if (shuttingDown || !vfs || !ioPool || currentCtl || busyOps || idleRunning) return;
      idleRunning = true;
      try {
        await offerOldModelCleanup();
        await vfs.commitNow().catch(() => undefined);
        await scanOrphans(true, false).catch((e) => logError(e, 'idle orphan scan'));
        ioPool.releaseIdle();
        const { releaseImagePool } = await import('../media/image-pool');
        releaseImagePool();
        await vfs.quota.refresh().catch(() => undefined);
        // Background reclamation (section 15.4): only when the user opted in, and only while idle.
        if (!shuttingDown && vfs && !currentCtl && !busyOps && vfs.getSetting<string>('optimize.auto', 'ask') === 'on') {
          try {
            const { reclaimOne } = await import('../commands/optimize-lib');
            const quiet: Ctx = { ...baseForExec, name: 'optimize', args: { flags: {}, rest: [] }, rawTokens: [], rawLine: '' };
            for (let i = 0; i < 25 && !currentCtl && !busyOps && !shuttingDown; i++) {
              const res = await reclaimOne(quiet);
              if (!res) break;
              addLog('info', `optimize: converted ${res.before.name} to ${res.after.name} (${res.before.size} -> ${res.after.size} bytes)`);
              await vfs.commitNow().catch(() => undefined);
            }
            if (shuttingDown) return;
            await vfs.quota.refresh().catch(() => undefined);
          } catch (e) {
            logError(e, 'reclaim');
          }
        }
      } finally {
        idleRunning = false;
      }
    },
    poolReport() {
      return { ioWorkers: `${ioPool?.size ?? 0} available`, imageWorkers: 'lazy' };
    },
    lastOrphanScan: 0,
  };

  scheduleOrphanScan(12_000);
  return {
    version: resolveActiveVersion(vfs.getSetting<string>(BUILD_SETTING, ''), VERSION),
    recovered: vfs.recovered,
    warnings,
    splash: (await vfs.getSetting<string>('splash', 'on')) !== 'off',
    verifyAuto: (await vfs.getSetting<string>('verify.auto', 'on')) !== 'off',
  };
}

function sessionStorageKeys(): string[] {
  const out: string[] = [];
  for (let i = 0; i < sessionStorage.length; i++) {
    const k = sessionStorage.key(i);
    if (k && k.startsWith('xzvac')) out.push(k);
  }
  return out;
}

function localKeys(): string[] {
  const out: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k && (k.startsWith('xzvac:') || k.startsWith('xzvac-'))) out.push(k);
  }
  return out;
}

function deleteDatabase(name: string): Promise<void> {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.deleteDatabase(name);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
      req.onblocked = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function exec(line: string): Promise<{ code: number; cwd: string }> {
  if (shuttingDown) return { code: 1, cwd };
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#')) return { code: 0, cwd };
  if (line.length > 8192) {
    base.err('That line is too long (8192 characters at most).');
    return { code: 2, cwd };
  }

  clearTimeout(orphanScanTimer);
  orphanScanTimer = undefined;

  const ctl = new AbortController();
  currentCtl = ctl;
  state.suppressHistory = false;
  const t0 = performance.now();
  let code = 0;
  try {
    code = await executeLine(line, baseForExec);
  } catch (e) {
    logError(e, 'exec');
    base.err("Something went wrong inside XZvac. Your files are safe. Type 'log --tail' for details.");
    code = 1;
  } finally {
    currentCtl = null;
    recordCommand(trimmed.split(/\s+/)[0]?.toLowerCase() ?? '?', performance.now() - t0);
  }

  let historyChanged = false;
  if (!state.suppressHistory && line.trim() && !line.startsWith(' ')) {
    const kept = line.replace(/\s+$/, '');
    if (history.at(-1) !== kept) {
      history.push(kept);
      if (history.length > HISTORY_MAX) history.splice(0, history.length - HISTORY_MAX);
      historyChanged = true;
    }
  }
  state.suppressHistory = false;
  if (historyChanged) {
    try {
      await persistHistory();
    } catch (e) {
      logError(e, 'persist history');
    }
  }
  await vfs?.flush().catch(() => undefined);
  maybeOptimizeNotice(trimmed);
  scheduleOrphanScan(45_000);
  return { code, cwd };
}

/**
 * Summariser v2 removed the local model. Offer once (on idle, when the prompt is free)
 * to delete any old model weights still sitting in Cache Storage.
 */
async function offerOldModelCleanup(): Promise<void> {
  if (!vfs || vfs.getSetting<boolean>('model.cleanupAsked', false) === true) return;
  if (typeof caches === 'undefined') return;
  let keys: string[] = [];
  try {
    keys = (await caches.keys()).filter((k) => /webllm|mlc|transformers|huggingface/i.test(k));
  } catch {
    return;
  }
  if (!keys.length) return;
  await vfs.setSetting('model.cleanupAsked', true).catch(() => undefined);
  const yes = await main?.confirm(
    'An old summary model is still stored in this browser\'s cache. XZvac no longer uses a model. Delete the cached model files? (y/N)',
  );
  if (!yes) return;
  let removed = 0;
  for (const k of keys) {
    try {
      if (await caches.delete(k)) removed++;
    } catch {
      /* cache deletion refused */
    }
  }
  main?.write(`Deleted ${removed} old model cache${removed === 1 ? '' : 's'}.\n`);
}

/** Section 15.4: above 60% of the effective cap with optimize.auto = ask, say so once per session. */
function maybeOptimizeNotice(line: string): void {
  if (state.optimizeNoticeShown || shuttingDown || !vfs || state.replayDepth > 0) return;
  if (/^optimize(\s|$)/i.test(line)) return;
  if (vfs.getSetting<string>('optimize.auto', 'ask') !== 'ask') return;
  const q = vfs.quota;
  if (!(q.limit > 0) || q.used / q.limit <= 0.6) return;
  state.optimizeNoticeShown = true;
  const pct = Math.floor((q.used / q.limit) * 100);
  base.out(`Storage is ${pct}% full. 'optimize --dry-run' shows how much you could save.\n`);
}

const api: CoreApi = {
  boot,
  exec,
  cancel() {
    currentCtl?.abort();
    jobs.abortAll();
  },
  async complete(line: string, cursor: number): Promise<string[]> {
    if (!vfs) return [];
    try {
      return completeLine(vfs, cwd, line, cursor).slice(0, 300);
    } catch {
      return [];
    }
  },
  async importFiles(items: Array<File | ImportItem>, targetDir?: string, allowWhenUploadsOff?: boolean): Promise<ImportReport> {
    const sources: ImportSource[] = items.map((it) =>
      it instanceof File ? { file: it } : it.path !== undefined ? { file: it.file, path: it.path } : { file: it.file },
    );
    const synthetic: Ctx = {
      ...baseForExec,
      state: allowWhenUploadsOff ? { ...baseForExec.state, uploadsOn: true } : baseForExec.state,
      name: 'import',
      args: { flags: {}, rest: [] },
      rawTokens: [],
      rawLine: '',
    };
    return guarded(() => importItems(synthetic, sources, targetDir));
  },
  resize(c: number, r: number) {
    cols = Math.max(20, Math.floor(c));
    rows = Math.max(5, Math.floor(r));
  },
  async getHistory(): Promise<string[]> {
    return [...history];
  },
  async releaseIdle(): Promise<void> {
    if (runtime.hooks) await runtime.hooks.releaseIdle();
  },
  async screenDone(): Promise<void> {
    /* the main thread closes the KeyStream; nothing else to release here */
  },
  async setSetting(key: string, value: unknown): Promise<void> {
    await requireVfs().setSetting(key, value);
  },
  async runQuiet(line: string): Promise<number> {
    if (!vfs || shuttingDown) return 1;
    const quiet: ExecBase = {
      ...baseForExec,
      out() {
        /* discarded */
      },
      err() {
        /* discarded */
      },
    };
    const ctl = new AbortController();
    const prev = currentCtl;
    currentCtl = ctl;
    try {
      return await executeLine(line, quiet);
    } finally {
      currentCtl = prev;
    }
  },

  // Tool tabs (IDE, Media player, Summariser, Hex Analyser): small wrappers, the work lives in tabs-core.ts
  // and is only loaded when one of those tabs is used, keeping the core worker inside its budget.
  async tabListText() {
    return (await import('./tabs-core')).tabListText(vfs);
  },
  async tabReadText(path: string) {
    return (await import('./tabs-core')).tabReadText(vfs, path);
  },
  async tabWriteText(path: string | null, name: string, text: string, eol: '\n' | '\r\n', bom: boolean, dirPath?: string) {
    return guarded(async () => (await import('./tabs-core')).tabWriteText(vfs, path, name, text, eol, bom, dirPath));
  },
  async tabIde(req) {
    return guarded(async () => (await import('./ide-core')).ideAction(vfs, req));
  },
  async tabListMedia() {
    return (await import('./tabs-core')).tabListMedia(vfs);
  },
  async tabOpenMedia(path: string) {
    return (await import('./tabs-core')).tabOpenMedia(vfs, path);
  },
  async tabListFiles() {
    return (await import('./tabs-core')).tabListFiles(vfs);
  },
  async tabOpenBinary(path: string) {
    return (await import('./tabs-core')).tabOpenBinary(vfs, path);
  },
  async tabSaveBinary(path: string, blob: Blob) {
    return guarded(async () => (await import('./tabs-core')).tabSaveBinary(vfs, path, blob));
  },
  async tabSaveBinaryAs(dirPath: string | undefined, name: string, blob: Blob) {
    return guarded(async () => (await import('./tabs-core')).tabSaveBinaryAs(vfs, dirPath, name, blob));
  },
  async tabSaveBinaryBatch(folderName: string, files: Array<{ name: string; blob: Blob }>) {
    return guarded(async () => (await import('./tabs-core')).tabSaveBinaryBatch(vfs, folderName, files));
  },
  async tabSummary(baseSnapshotId?: string) {
    return (await import('./prompt-core')).tabSummary(vfs, baseSnapshotId);
  },
  async tabCommit(message: string, scope?: string) {
    return guarded(async () => (await import('./tabs-core')).tabCommit(vfs, message, scope));
  },
  async tabRestore(snapshotId: string, target?: string) {
    return guarded(async () => (await import('./tabs-core')).tabRestore(vfs, snapshotId, target));
  },

  // Deterministic diff / prompt engine (Summariser v2). Every entry point lazy-loads prompt-core.
  async promptData(input) {
    return (await import('./prompt-core')).promptData(vfs, input);
  },
  async promptBuild(input, options) {
    return (await import('./prompt-core')).promptBuild(vfs, input, options);
  },
  async replyPreview(text) {
    return (await import('./prompt-core')).replyPreview(vfs, text);
  },
  async replyApply(text) {
    return guarded(async () => (await import('./prompt-core')).replyApply(vfs, text));
  },
  async revertPromptHunk(input) {
    return guarded(async () => (await import('./prompt-core')).revertPromptHunk(vfs, input));
  },
  async undoPromptRevert(token: string) {
    return guarded(async () => (await import('./prompt-core')).undoPromptRevert(vfs, token));
  },
  async getSetting(key: string): Promise<unknown> {
    return vfs ? vfs.getSetting<unknown>(key, undefined) : undefined;
  },
  async wipeAll(): Promise<void> {
    if (!runtime.hooks) throw new Error('XZvac is still starting. Try again in a moment.');
    await runtime.hooks.resetAll();
  },
};

Comlink.expose(api);

// Keep imported helpers referenced for bundlers that tree-shake type-only usage.
void STORES;
void ROOT_ID;
void (undefined as unknown as StoredSnapshot);
void (undefined as unknown as Op);
