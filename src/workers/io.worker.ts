/// <reference lib="webworker" />
/**
 * I/O worker: owns one blob write at a time. It knows nothing about paths or metadata;
 * it receives a blob ID and a File/Blob, streams bytes into OPFS and returns the byte count.
 */
export type IoRequest =
  | { op: 'write'; blobId: string; source: File | Blob; chunk?: number }
  | { op: 'remove'; blobId: string }
  | { op: 'open'; blobId: string }
  | { op: 'exists'; blobId: string }
  | { op: 'list' };

const FLUSH_EVERY = 64 * 1024 * 1024;
const DEFAULT_CHUNK = 256 * 1024;
const VALID_ID = /^[a-f0-9]{16,64}$/;

interface Root {
  app: FileSystemDirectoryHandle;
  blobs: FileSystemDirectoryHandle;
  journal: FileSystemDirectoryHandle;
}
let rootPromise: Promise<Root> | undefined;
const shards = new Map<string, Promise<FileSystemDirectoryHandle>>();

function getRoot(): Promise<Root> {
  rootPromise ??= (async () => {
    const root = await navigator.storage.getDirectory();
    const app = await root.getDirectoryHandle('xzvac', { create: true });
    const blobs = await app.getDirectoryHandle('blobs', { create: true });
    const journal = await app.getDirectoryHandle('journal', { create: true });
    return { app, blobs, journal };
  })();
  return rootPromise;
}

function checkId(blobId: string): void {
  if (!VALID_ID.test(blobId)) throw new Error('Invalid blob id.');
}

async function getShard(blobId: string, create: boolean): Promise<{ shard: FileSystemDirectoryHandle; shardName: string }> {
  const shardName = blobId.slice(0, 2);
  if (!create) {
    const { blobs } = await getRoot();
    return { shard: await blobs.getDirectoryHandle(shardName, { create: false }), shardName };
  }
  let p = shards.get(shardName);
  if (!p) {
    p = getRoot().then(({ blobs }) => blobs.getDirectoryHandle(shardName, { create: true }));
    shards.set(shardName, p);
    p.catch(() => shards.delete(shardName));
  }
  return { shard: await p, shardName };
}

async function blobHandle(blobId: string, create: boolean): Promise<{ handle: FileSystemFileHandle; shardName: string }> {
  checkId(blobId);
  const { shard, shardName } = await getShard(blobId, create);
  const handle = await shard.getFileHandle(blobId, { create });
  return { handle, shardName };
}

async function removeBlob(blobId: string): Promise<void> {
  checkId(blobId);
  try {
    const { shard } = await getShard(blobId, false);
    await shard.removeEntry(blobId);
  } catch (e) {
    if ((e as DOMException)?.name === 'NotFoundError') return;
    throw e;
  }
}

async function writeBlob(blobId: string, source: Blob, chunkSize: number): Promise<number> {
  checkId(blobId);
  const chunk = Math.max(16 * 1024, Math.min(4 * 1024 * 1024, chunkSize));
  const { handle } = await blobHandle(blobId, true);
  let access: FileSystemSyncAccessHandle | undefined;
  try {
    access = await handle.createSyncAccessHandle();
    const reader = source.stream().getReader({ mode: 'byob' });
    let buffer = new ArrayBuffer(chunk);
    let offset = 0;
    let sinceFlush = 0;
    for (;;) {
      const { done, value } = await reader.read(new Uint8Array(buffer));
      if (value?.byteLength) {
        let written = 0;
        while (written < value.byteLength) {
          const n = access.write(value.subarray(written), { at: offset + written });
          if (n === 0) {
            const err = new DOMException('Not enough space to finish writing the file.', 'QuotaExceededError');
            throw err;
          }
          written += n;
        }
        offset += written;
        sinceFlush += written;
      }
      if (done) break;
      // Reuse the same memory for the next read.
      buffer = value!.buffer as ArrayBuffer;
      if (sinceFlush >= FLUSH_EVERY) {
        access.flush();
        sinceFlush = 0;
      }
    }
    access.truncate(offset);
    access.flush();
    return offset;
  } catch (e) {
    try {
      access?.close();
    } catch {
      /* ignore */
    }
    access = undefined;
    await removeBlob(blobId).catch(() => {});
    throw e;
  } finally {
    try {
      access?.close();
    } catch {
      /* already closed */
    }
  }
}

async function listBlobs(): Promise<Array<{ id: string; size: number }>> {
  const { blobs } = await getRoot();
  const out: Array<{ id: string; size: number }> = [];
  for await (const [shardName, shard] of blobs as unknown as AsyncIterable<[string, FileSystemHandle]>) {
    if (shard.kind !== 'directory') continue;
    const dir = shard as FileSystemDirectoryHandle;
    for await (const [name, entry] of dir as unknown as AsyncIterable<[string, FileSystemHandle]>) {
      if (entry.kind !== 'file') continue;
      if (!VALID_ID.test(name) || name.slice(0, 2) !== shardName) continue;
      try {
        const file = await (entry as FileSystemFileHandle).getFile();
        out.push({ id: name, size: file.size });
      } catch {
        /* a file being written by a live worker; skip for now */
      }
    }
  }
  return out;
}

self.onmessage = async (e: MessageEvent<IoRequest>) => {
  const req = e.data;
  try {
    let value: unknown;
    switch (req.op) {
      case 'write':
        value = await writeBlob(req.blobId, req.source, req.chunk ?? DEFAULT_CHUNK);
        break;
      case 'remove':
        await removeBlob(req.blobId);
        value = undefined;
        break;
      case 'open': {
        const { handle } = await blobHandle(req.blobId, false);
        value = await handle.getFile();
        break;
      }
      case 'exists': {
        try {
          const { handle } = await blobHandle(req.blobId, false);
          const file = await handle.getFile();
          value = file.size;
        } catch (err) {
          if ((err as DOMException)?.name === 'NotFoundError') value = undefined;
          else throw err;
        }
        break;
      }
      case 'list':
        value = await listBlobs();
        break;
    }
    (self as unknown as Worker).postMessage({ ok: true, value });
  } catch (err) {
    const error = err as { name?: string; message?: string };
    (self as unknown as Worker).postMessage({
      ok: false,
      error: { name: error?.name ?? 'Error', message: error?.message ?? String(err) },
    });
  }
};
