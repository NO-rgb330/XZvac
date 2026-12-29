import type { Ctx } from '../shell/context';
import { formatMB } from '../boot/idle';
import { clock } from '../shell/format';
import { perf } from '../shell/perf';
import { runtime } from '../shell/runtime';
import type { Histogram } from '../lib/util';

function p(h: Histogram, q: number, unit = 'ms'): string {
  const v = h.percentile(q);
  if (v === undefined) return 'not measured yet';
  return `${v.toFixed(2)} ${unit}`;
}

function pct(values: number[], q: number): number | undefined {
  if (!values.length) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((q / 100) * sorted.length))];
}

export default {
  async run(ctx: Ctx): Promise<number> {
    const client = await ctx.ui.getPerf();
    const lines: string[] = [];
    const cold = client.coldMs !== undefined ? `${client.coldMs} ms` : 'not measured yet';
    const warm = client.warmMs !== undefined ? `${client.warmMs} ms` : 'not measured yet';
    lines.push(`  startup         ${cold} cold, ${warm} warm`);
    if (client.longTasks.length) {
      lines.push(`  main thread     ${client.longTasks.length} long task${client.longTasks.length === 1 ? '' : 's'}, p99 ${pct(client.longTasks, 99)!.toFixed(1)} ms`);
    } else {
      lines.push('  main thread     no long tasks over 50 ms measured');
    }
    lines.push(`  terminal write  p50 ${p(perf.termWrite, 50)}   p99 ${p(perf.termWrite, 99)}`);
    lines.push(`  vfs read (mem)  p50 ${p(perf.vfsRead, 50)}   p99 ${p(perf.vfsRead, 99)}`);
    lines.push(`  vfs write       p50 ${p(perf.vfsWrite, 50)}   p99 ${p(perf.vfsWrite, 99)}`);
    lines.push(`  idb commit      p50 ${p(perf.idbCommit, 50)} per batch`);
    if (perf.import) {
      const sec = Math.max(perf.import.ms / 1000, 1e-6);
      const mb = perf.import.bytes / (1024 * 1024);
      lines.push(`  import          ${(mb / sec).toFixed(1)} MB/s, ${(perf.import.files / sec).toFixed(1)} files/s (last run)`);
    } else {
      lines.push('  import          not measured yet');
    }
    if (perf.bench) {
      const first = (perf.bench.lines[0] ?? '').trim().slice(0, 80);
      lines.push(`  last bench      ${perf.bench.name} at ${clock(perf.bench.at)} - ${first} (see 'bench' for full results)`);
    } else {
      lines.push('  last bench      none yet (run bench write)');
    }
    const pools = runtime.hooks?.poolReport();
    lines.push(`  workers         ${pools ? `${pools.ioWorkers}; image workers ${pools.imageWorkers}` : 'not measured yet'}`);
    lines.push(`  memory          ${client.memoryMB !== undefined ? formatMB(client.memoryMB) : 'not measured yet'}`);
    let out = '';
    for (const l of lines) out += l + '\n';
    ctx.out(out);
    return 0;
  },
};
