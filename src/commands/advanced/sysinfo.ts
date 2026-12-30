import type { Ctx } from '../../shell/context';
import { formatBytes, formatMs } from '../../shell/format';
import { toDisplay } from '../../shell/paths';
import { perf } from '../../shell/perf';
import { activeVersion } from '../../shell/builds';

export default {
  async run(ctx: Ctx): Promise<number> {
    const info = await ctx.ui.clientInfo();
    const client = await ctx.ui.getPerf();
    const q = ctx.vfs.quota;
    await q.refresh();
    const counts = ctx.vfs.tree.counts();
    const v = activeVersion(ctx.vfs);
    const hash = typeof __BUILD_HASH__ !== 'undefined' ? __BUILD_HASH__ : 'dev';
    const date = typeof __BUILD_DATE__ !== 'undefined' ? __BUILD_DATE__ : '';
    const isolated = typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated;
    const persisted = await navigator.storage.persisted().catch(() => false);
    let sw = 'not controlling yet';
    try {
      if (navigator.serviceWorker?.controller) sw = 'active';
    } catch {
      /* no service worker support in this context */
    }
    const rows: Array<[string, string]> = [
      ['XZvac', `${v} (${hash}${date ? `, ${date}` : ''})`],
      ['Browser', `Chrome ${info.chrome} on ${info.platform}`],
      ['Renderer', info.renderer],
      ['Isolated', isolated ? 'yes (SharedArrayBuffer available)' : 'no (threads limited)'],
      ['Cores', String(navigator.hardwareConcurrency || 'unknown')],
      ['WebGPU', info.webgpu ? 'available' : 'not available'],
      ['Service worker', sw],
      ['Stored', `${counts.files.toLocaleString('en-US')} files, ${counts.dirs.toLocaleString('en-US')} folders`],
      ['Quota used', `${formatBytes(q.used)} of ${formatBytes(q.limit)} (cap ${formatBytes(q.cap)})`],
      ['Free', formatBytes(q.free)],
      ['Persistent', persisted ? 'yes' : 'no'],
      ['Checkpoints', String(ctx.vfs.snapshots.length)],
      ['Startup', `${client.coldMs !== undefined ? client.coldMs + ' ms cold' : 'no cold sample'}, ${client.warmMs !== undefined ? client.warmMs + ' ms warm' : 'no warm sample'}`],
      ['Memory', client.memoryMB !== undefined ? formatMBText(client.memoryMB) : 'not measured yet'],
      ['Folder', toDisplay(ctx.cwd)],
    ];
    const width = Math.max(...rows.map(([k]) => k.length));
    let out = '';
    for (const [k, val] of rows) out += `  ${k.padEnd(width)}  ${val}\n`;
    const last = perf.import;
    if (last) out += `  Last import${' '.repeat(Math.max(1, width - 11))}  ${formatMs(last.ms)} for ${last.files} files\n`;
    ctx.out(out);
    return 0;
  },
};

function formatMBText(mb: number): string {
  return mb >= 100 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`;
}
