import type { Ctx } from '../shell/context';
import { formatBytes } from '../shell/format';
import { runtime } from '../shell/runtime';

export default {
  async run(ctx: Ctx): Promise<number> {
    const q = ctx.vfs.quota;
    await q.refresh();
    let persisted = false;
    try {
      persisted = await navigator.storage.persisted();
    } catch {
      /* not supported */
    }
    const sw = 'serviceWorker' in navigator && navigator.serviceWorker.controller ? 'active (COOP/COEP + offline cache)' : 'not controlling yet';
    const pools = runtime.hooks?.poolReport();
    const rows: Array<[string, string]> = [
      ['C:\\ (files)', `OPFS immutable blobs, ${formatBytes(q.used)} used`],
      ['C:\\ (metadata)', 'IndexedDB "xzvac" (inodes, settings, snapshots)'],
      ['Journal', 'OPFS xzvac/journal/journal.log (CRC32 JSON lines)'],
      ['Quota', `${formatBytes(q.limit)} effective (cap ${formatBytes(q.cap)}), ${formatBytes(q.free)} free`],
      ['Persistent', persisted ? 'yes - Chrome will keep data except if you clear site data' : 'no - Chrome may evict data under storage pressure'],
      ['Service worker', sw],
      ['Workers', pools ? `${pools.ioWorkers} I/O; image workers: ${pools.imageWorkers}` : 'not reported'],
      ['Summary model', String(await ctx.vfs.getSetting<string>('summary.model', 'coder-1.5b'))],
    ];
    let out = '';
    for (const [k, v] of rows) out += `  ${k.padEnd(16)} ${v}\n`;
    ctx.out(out);
    return 0;
  },
};
