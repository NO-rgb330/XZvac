import type { Inode, StoredSnapshot } from './types';

export const DB_NAME = 'xzvac';
export const DB_VERSION = 2;
export const SNAPSHOT_STORE = 'snapshots';

export const STORES = ['inodes', 'meta', 'settings', 'quota', SNAPSHOT_STORE] as const;

/**
 * Numbered migrations. Every schema change gets an upgrade step; stores that hold
 * user data are never deleted and recreated.
 */
export const MIGRATIONS: Record<number, (db: IDBDatabase) => void> = {
  1: (db) => {
    if (!db.objectStoreNames.contains('inodes')) db.createObjectStore('inodes', { keyPath: 'id' });
    if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta');
    if (!db.objectStoreNames.contains('settings')) db.createObjectStore('settings');
    if (!db.objectStoreNames.contains('quota')) db.createObjectStore('quota', { autoIncrement: true });
  },
  2: (db) => {
    if (!db.objectStoreNames.contains(SNAPSHOT_STORE)) db.createObjectStore(SNAPSHOT_STORE, { keyPath: 'id' });
  },
};

export function runMigrations(db: IDBDatabase, oldVersion: number, newVersion: number): void {
  for (let v = oldVersion + 1; v <= newVersion; v++) MIGRATIONS[v]?.(db);
}

export function openDb(factory: IDBFactory = indexedDB): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let req: IDBOpenDBRequest;
    try {
      req = factory.open(DB_NAME, DB_VERSION);
    } catch (e) {
      reject(e);
      return;
    }
    req.onupgradeneeded = (ev) => {
      const db = req.result;
      runMigrations(db, ev.oldVersion, ev.newVersion ?? DB_VERSION);
    };
    req.onblocked = () => reject(new Error('Another tab is using an older database version. Close the other XZvac tabs and try again.'));
    req.onerror = () => reject(req.error ?? new Error('IndexedDB could not be opened.'));
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
  });
}

export function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('Transaction aborted'));
    tx.onerror = () => reject(tx.error ?? new Error('Transaction failed'));
  });
}

/** Batch commit for inodes and lastAppliedSeq. */
export function commit(db: IDBDatabase, puts: Inode[], deletes: string[], lastSeq?: number): Promise<void> {
  return new Promise((resolve, reject) => {
    let tx: IDBTransaction;
    try {
      tx = db.transaction(['inodes', 'meta'], 'readwrite', { durability: 'relaxed' });
    } catch (e) {
      reject(e);
      return;
    }
    const inodes = tx.objectStore('inodes');
    try {
      for (const n of puts) inodes.put(n);
      for (const id of deletes) inodes.delete(id);
      if (lastSeq !== undefined) tx.objectStore('meta').put(lastSeq, 'lastAppliedSeq');
    } catch (e) {
      try {
        tx.abort();
      } catch {
        /* already aborting */
      }
      reject(e);
      return;
    }
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('The database transaction was aborted.'));
    tx.onerror = () => reject(tx.error ?? new Error('The database transaction failed.'));
  });
}

export async function loadAllInodes(db: IDBDatabase): Promise<Inode[]> {
  const tx = db.transaction('inodes', 'readonly');
  return reqToPromise(tx.objectStore('inodes').getAll() as IDBRequest<Inode[]>);
}

export async function getMeta<T>(db: IDBDatabase, key: string): Promise<T | undefined> {
  const tx = db.transaction('meta', 'readonly');
  return reqToPromise(tx.objectStore('meta').get(key) as IDBRequest<T | undefined>);
}

export async function setMeta(db: IDBDatabase, key: string, value: unknown): Promise<void> {
  const tx = db.transaction('meta', 'readwrite');
  tx.objectStore('meta').put(value, key);
  return txDone(tx);
}

export async function loadSettings(db: IDBDatabase): Promise<Record<string, unknown>> {
  const tx = db.transaction('settings', 'readonly');
  const store = tx.objectStore('settings');
  const [keys, values] = await Promise.all([
    reqToPromise(store.getAllKeys()),
    reqToPromise(store.getAll() as IDBRequest<unknown[]>),
  ]);
  const out: Record<string, unknown> = {};
  keys.forEach((k, i) => {
    if (typeof k === 'string') out[k] = values[i];
  });
  return out;
}

export function saveSetting(db: IDBDatabase, key: string, value: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('settings', 'readwrite');
    if (value === undefined) tx.objectStore('settings').delete(key);
    else tx.objectStore('settings').put(value, key);
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    tx.onerror = () => reject(tx.error);
  });
}

export async function loadSnapshots(db: IDBDatabase): Promise<StoredSnapshot[]> {
  if (!db.objectStoreNames.contains(SNAPSHOT_STORE)) return [];
  const tx = db.transaction(SNAPSHOT_STORE, 'readonly');
  const list = await reqToPromise(tx.objectStore(SNAPSHOT_STORE).getAll() as IDBRequest<StoredSnapshot[]>);
  return list.sort((a, b) => a.at - b.at);
}

export function saveSnapshots(db: IDBDatabase, snaps: StoredSnapshot[], removed: string[] = []): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(SNAPSHOT_STORE, 'readwrite');
    const store = tx.objectStore(SNAPSHOT_STORE);
    for (const s of snaps) store.put(s);
    for (const id of removed) store.delete(id);
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    tx.onerror = () => reject(tx.error);
  });
}
