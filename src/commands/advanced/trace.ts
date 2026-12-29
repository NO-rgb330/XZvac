import type { Ctx } from '../../shell/context';
import { CliError } from '../../shell/errors';
import { formatMs } from '../../shell/format';
import { perf } from '../../shell/perf';
import { runtime } from '../../shell/runtime';

/**
 * `trace <command...>` runs one command and prints what was actually measured around it.
 * It never invents phase numbers.
 */
export default {
  async run(ctx: Ctx): Promise<number> {
    const line = ctx.rawLine;
    if (!line) throw new CliError("Say which command to trace: trace dir documents");
    const inner = (line.split(/\s+/)[0] ?? '').toLowerCase();
    if (inner === 'trace') throw new CliError("'trace' cannot trace itself.");
    const before = performance.now();
    const reads = perf.vfsRead.count;
    const writes = perf.vfsWrite.count;
    const commits = perf.idbCommit.count;
    const code = await ctx.run(line);
    const total = performance.now() - before;
    const lines: string[] = [`trace: ${line}`];
    lines.push(`  command          ${formatMs(total)} (wall time around the whole command, including output)`);
    lines.push(`  exit code        ${code}`);
    lines.push(`  vfs read/write   ${perf.vfsRead.count - reads} reads, ${perf.vfsWrite.count - writes} writes`);
    lines.push(`  idb commits      ${perf.idbCommit.count - commits}`);
    lines.push(`  workers          ${runtime.hooks ? runtime.hooks.poolReport().ioWorkers : 'not reported'}`);
    lines.push('  (parse, dispatch and per-phase numbers are not separately instrumented; only the measurements above and the perf histograms exist.)');
    ctx.out(lines.join('\n') + '\n');
    return code;
  },
};
