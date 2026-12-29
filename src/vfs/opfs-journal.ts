import { encodeAll } from './journal';
import type { JournalDevice } from './vfs';

/** The journal lives in OPFS at xzvac/journal/journal.log and is owned by the core worker. */
export class OpfsJournal implements JournalDevice {
  private constructor(private access: FileSystemSyncAccessHandle | undefined) {}

  static async open(): Promise<OpfsJournal> {
    const root = await navigator.storage.getDirectory();
    const app = await root.getDirectoryHandle('xzvac', { create: true });
    const journal = await app.getDirectoryHandle('journal', { create: true });
    const file = await journal.getFileHandle('journal.log', { create: true });
    const access = await file.createSyncAccessHandle();
    return new OpfsJournal(access);
  }

  private get a(): FileSystemSyncAccessHandle {
    if (!this.access) throw new Error('The journal is closed.');
    return this.access;
  }

  async readAll(): Promise<Uint8Array> {
    const size = this.a.getSize();
    const out = new Uint8Array(size);
    if (size > 0) this.a.read(out, { at: 0 });
    return out;
  }

  async append(bytes: Uint8Array): Promise<void> {
    if (!bytes.length) return;
    const size = this.a.getSize();
    let written = 0;
    while (written < bytes.length) {
      const n = this.a.write(bytes.subarray(written), { at: size + written });
      if (n === 0) throw new DOMException('Not enough space to save the journal.', 'QuotaExceededError');
      written += n;
    }
    this.a.flush();
  }

  async rewrite(records: Uint8Array[]): Promise<void> {
    const bytes = encodeAll(records);
    this.a.truncate(0);
    if (bytes.length) {
      let written = 0;
      while (written < bytes.length) {
        const n = this.a.write(bytes.subarray(written), { at: written });
        if (n === 0) throw new DOMException('Not enough space to save the journal.', 'QuotaExceededError');
        written += n;
      }
    }
    this.a.flush();
  }

  close(): void {
    try {
      this.access?.close();
    } catch {
      /* ignore */
    }
    this.access = undefined;
  }
}
