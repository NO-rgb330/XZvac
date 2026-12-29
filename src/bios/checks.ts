import type { Ctx } from '../shell/context';
import { formatBytes, relativeTime } from '../shell/format';
import { formatMB } from '../boot/idle';
import { sha256Hex } from '../lib/sha256';
import { CAP } from '../vfs/quota';

export type Status = 'ok' | 'warn' | 'fail';

export interface CheckResult {
  id: string;
  label: string;
  status: Status;
  value: string;
  ms: number;
  hint?: string;
}

export type Check = () => Promise<Omit<CheckResult, 'ms'>>;

/** One runner, several formatters (section 18.6). Each check touches a real browser API. */
export async function* runChecks(checks: Check[]): AsyncGenerator<CheckResult> {
  for (const check of checks) {
    const t0 = performance.now();
    try {
      const r = await check();
      yield { ...r, ms: performance.now() - t0 };
    } catch (e) {
      yield {
        id: check.name || 'check',
        label: check.name || 'check',
        status: 'fail',
        value: (e as Error)?.message ?? String(e),
        ms: performance.now() - t0,
      };
    }
  }
}

export const cpu: Check = async () => {
  const n = navigator.hardwareConcurrency || 0;
  return {
    id: 'cpu',
    label: 'CPU cores',
    status: n <= 2 ? 'warn' : 'ok',
    value: `${n} logical core${n === 1 ? '' : 's'}`,
    ...(n <= 2 ? { hint: 'Only one or two cores: heavy jobs will feel slow.' } : {}),
  };
};

export const memory: Check = async () => {
  const gb = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  if (typeof gb !== 'number' || !Number.isFinite(gb)) {
    return { id: 'memory', label: 'Memory', status: 'warn', value: 'unavailable', hint: 'This browser does not report device memory.' };
  }
  return { id: 'memory', label: 'Memory', status: 'ok', value: `${gb} GB (browser reports a rounded value)` };
};

export const opfs: Check = async () => {
  await navigator.storage.getDirectory();
  return { id: 'opfs', label: 'OPFS', status: 'ok', value: 'available' };
};

function idbSentinel(): Promise<void> {
  return new Promise((resolve, reject) => {
    const name = 'xzvac-check-sentinel';
    let settled = false;
    const finish = (err?: unknown) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve();
    };
    let req: IDBOpenDBRequest;
    try {
      req = indexedDB.open(name, 1);
    } catch (e) {
      finish(e);
      return;
    }
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains('kv')) req.result.createObjectStore('kv');
    };
    req.onerror = () => finish(req.error ?? new Error('IndexedDB refused to open'));
    req.onblocked = () => finish(new Error('IndexedDB upgrade blocked'));
    req.onsuccess = () => {
      const db = req.result;
      try {
        const tx = db.transaction('kv', 'readwrite');
        const store = tx.objectStore('kv');
        const nonce = crypto.getRandomValues(new Uint32Array(4)).join('-');
        store.put(nonce, 'sentinel');
        tx.onerror = () => {
          db.close();
          finish(tx.error ?? new Error('IndexedDB write failed'));
        };
        tx.onabort = () => {
          db.close();
          finish(tx.error ?? new Error('IndexedDB transaction aborted'));
        };
        tx.oncomplete = () => {
          const rt = db.transaction('kv', 'readonly');
          const get = rt.objectStore('kv').get('sentinel');
          get.onerror = () => {
            db.close();
            finish(get.error ?? new Error('IndexedDB read failed'));
          };
          get.onsuccess = () => {
            const val = get.result as unknown;
            const dt = db.transaction('kv', 'readwrite');
            dt.objectStore('kv').delete('sentinel');
            dt.oncomplete = () => {
              db.close();
              try {
                const del = indexedDB.deleteDatabase(name);
                del.onsuccess = () => finish(val === nonce ? undefined : new Error('IndexedDB returned a different value'));
                del.onerror = () => finish();
                del.onblocked = () => finish();
              } catch {
                finish();
              }
            };
            dt.onerror = () => {
              db.close();
              finish(dt.error ?? new Error('IndexedDB delete failed'));
            };
          };
        };
      } catch (e) {
        db.close();
        finish(e);
      }
    };
  });
}

export const idb: Check = async () => {
  await idbSentinel();
  return { id: 'idb', label: 'IndexedDB', status: 'ok', value: 'read/write OK' };
};

export const quota: Check = async () => {
  const e = await navigator.storage.estimate();
  const offered = e.quota ?? 0;
  const usage = e.usage ?? 0;
  const free = Math.max(0, offered - usage);
  const capText = offered > 0 && offered < CAP ? `${formatBytes(offered)} (browser limit)` : formatBytes(CAP);
  const low = free < 1024 ** 3;
  const value = `${formatBytes(offered)} offered, ${capText} cap`;
  return {
    id: 'quota',
    label: 'Disk quota',
    status: low ? 'warn' : 'ok',
    value,
    ...(low ? { hint: 'Under 1 GB free as far as the browser reports.' } : {}),
  };
};

export const persistence: Check = async () => {
  const granted = await navigator.storage.persisted();
  return {
    id: 'persist',
    label: 'Persistence',
    status: granted ? 'ok' : 'warn',
    value: granted ? 'granted' : 'not granted',
    ...(granted ? {} : { hint: 'Run backup now and then.' }),
  };
};

export const isolated: Check = async () => {
  const sab = typeof SharedArrayBuffer !== 'undefined';
  const iso = typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated;
  return {
    id: 'isolated',
    label: 'Threading',
    status: iso && sab ? 'ok' : 'warn',
    value: iso && sab ? 'SharedArrayBuffer present' : `not isolated (SharedArrayBuffer ${sab ? 'present' : 'missing'})`,
    ...(iso && sab ? {} : { hint: 'Threads and the precise memory meter need cross-origin isolation.' }),
  };
};

export const codecs: Check = async () => {
  const names: string[] = [];
  const missing: string[] = [];
  for (const [name, present] of [
    ['VideoEncoder', typeof VideoEncoder !== 'undefined'],
    ['ImageDecoder', typeof ImageDecoder !== 'undefined'],
  ] as const) {
    if (present) names.push(name);
    else missing.push(name);
  }
  return {
    id: 'codecs',
    label: 'Media',
    status: missing.length ? 'warn' : 'ok',
    value: missing.length ? `${names.join(', ') || 'none'} present; ${missing.join(', ')} missing` : `${names.join(', ')} present`,
    ...(missing.length ? { hint: 'Some video or image tools will not work.' } : {}),
  };
};

export const writeTest: Check = async () => {
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle('xzvac-selftest', { create: true });
  try {
    const file = await dir.getFileHandle('test.bin', { create: true });
    const data = new Uint8Array(1024 * 1024);
    for (let i = 0; i < data.length; i += 65536) crypto.getRandomValues(data.subarray(i, i + 65536));
    const access = await file.createSyncAccessHandle();
    try {
      const t0 = performance.now();
      access.write(data, { at: 0 });
      access.flush();
      const seconds = (performance.now() - t0) / 1000;
      const back = new Uint8Array(data.length);
      access.read(back, { at: 0 });
      let same = back.length === data.length;
      if (same) {
        for (let i = 0; i < data.length; i++) {
          if (back[i] !== data[i]) {
            same = false;
            break;
          }
        }
      }
      if (!same) return { id: 'opfs-speed', label: 'Disk speed', status: 'fail', value: 'data mismatch' };
      const mbps = 1 / Math.max(seconds, 1e-4);
      return {
        id: 'opfs-speed',
        label: 'Disk speed',
        status: mbps < 5 ? 'warn' : 'ok',
        value: `${mbps >= 100 ? Math.round(mbps) : mbps.toFixed(1)} MB/s (1 MB write test)`,
        ...(mbps < 5 ? { hint: 'The 1 MB smoke write was very slow; run bench for real numbers.' } : {}),
      };
    } finally {
      access.close();
    }
  } finally {
    try {
      await root.removeEntry('xzvac-selftest', { recursive: true });
    } catch {
      /* already gone */
    }
  }
};

export const clock: Check = async () => {
  let prev = performance.now();
  for (let i = 0; i < 500; i++) {
    await Promise.resolve();
    const now = performance.now();
    if (now < prev) return { id: 'clock', label: 'Clock', status: 'fail', value: 'performance.now() went backwards' };
    prev = now;
  }
  return { id: 'clock', label: 'Clock', status: 'ok', value: 'monotonic' };
};

export const entropy: Check = async () => {
  const a = crypto.getRandomValues(new Uint8Array(32));
  const b = crypto.getRandomValues(new Uint8Array(32));
  let differ = false;
  let allZero = true;
  for (let i = 0; i < 32; i++) {
    if (a[i] !== b[i]) differ = true;
    if (a[i] !== 0 || b[i] !== 0) allZero = false;
  }
  if (!differ || allZero) return { id: 'entropy', label: 'Entropy', status: 'fail', value: 'random output repeated or was all zero' };
  return { id: 'entropy', label: 'Entropy', status: 'ok', value: 'OK' };
};

export const integrity: Check = async () => {
  // FIPS 180-4 test vector for "abc": a fixed, well-known SHA-256 digest.
  const expected = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  const got = sha256Hex('abc');
  if (got !== expected) return { id: 'integrity', label: 'Integrity', status: 'fail', value: 'sha256 mismatch' };
  return { id: 'integrity', label: 'Integrity', status: 'ok', value: 'sha256 match' };
};

export const journal = async (ctx: Ctx): Promise<Omit<CheckResult, 'ms'>> => {
  const pending = ctx.vfs.pendingJournal;
  return {
    id: 'journal',
    label: 'Journal',
    status: pending > 0 ? 'warn' : 'ok',
    value: pending > 0 ? `${pending} record${pending === 1 ? '' : 's'} pending` : 'no pending records',
  };
};

export const backup = async (ctx: Ctx): Promise<Omit<CheckResult, 'ms'>> => {
  const lastAt = ctx.vfs.getSetting<number>('backup.lastAt', 0);
  const home = ctx.vfs.tree.lookup('/home/user');
  let newestChange = 0;
  if (home) {
    for (const d of ctx.vfs.tree.descendants(home.id)) if (d.type === 'file' && d.modifiedAt > newestChange) newestChange = d.modifiedAt;
  }
  if (!lastAt) {
    const hasFiles = newestChange > 0;
    return {
      id: 'backup',
      label: 'Backup',
      status: hasFiles ? 'warn' : 'ok',
      value: 'never',
      ...(hasFiles ? { hint: "No backup yet. Type 'backup' to save one zip." } : {}),
    };
  }
  const days = (Date.now() - lastAt) / 86_400_000;
  const changedSince = newestChange > lastAt;
  if (days > 7 && changedSince) {
    return {
      id: 'backup',
      label: 'Backup',
      status: 'warn',
      value: `${Math.floor(days)} days ago (${relativeTime(lastAt)})`,
      hint: "Over 7 days with changes since. Type 'backup' to save a fresh copy.",
    };
  }
  return { id: 'backup', label: 'Backup', status: 'ok', value: `${relativeTime(lastAt)}${changedSince ? ' (changes since)' : ''}` };
};

/** All checks from section 18.7, in the order shown by `check` and the BIOS. */
export function createChecks(ctx: Ctx): Check[] {
  async function journalCheck(): Promise<Omit<CheckResult, 'ms'>> {
    return journal(ctx);
  }
  async function backupCheck(): Promise<Omit<CheckResult, 'ms'>> {
    return backup(ctx);
  }
  return [cpu, memory, opfs, idb, quota, persistence, isolated, codecs, writeTest, clock, entropy, integrity, journalCheck, backupCheck];
}

export function summarize(results: CheckResult[]): { ok: number; warn: number; fail: number } {
  const out = { ok: 0, warn: 0, fail: 0 };
  for (const r of results) out[r.status]++;
  return out;
}

/** Text lines shared by POST (`bios --quick`), DIAG and `check`. */
export function postLine(r: CheckResult): string {
  const dots = '.'.repeat(Math.max(3, 18 - r.label.length));
  const tail = r.status === 'ok' ? '' : r.status === 'warn' ? '   WARNING' : '   FAILED';
  return `${r.label} ${dots} ${r.value}${tail}`;
}

export function formatCheckLines(results: CheckResult[]): string[] {
  const lines: string[] = [];
  const labelWidth = Math.max(...results.map((r) => r.label.length), 10);
  for (const r of results) {
    const tag = r.status === 'ok' ? '[ OK ]' : r.status === 'warn' ? '[WARN]' : '[FAIL]';
    lines.push(`  ${tag}  ${r.label.padEnd(labelWidth)}  ${r.value}`);
    if (r.hint) lines.push(`          ${' '.repeat(labelWidth)}  ${r.hint}`);
  }
  return lines;
}

export function formatMBText(mb: number | undefined): string {
  return mb === undefined ? 'not measured yet' : formatMB(mb);
}
