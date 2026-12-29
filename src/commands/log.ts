import type { Ctx } from '../shell/context';
import { CliError } from '../shell/errors';
import { clock } from '../shell/format';
import { logEntries, type LogLevel } from '../shell/log';

export default {
  async run(ctx: Ctx): Promise<number> {
    const f = ctx.args.flags;
    if (f.commits === true) {
      const snaps = ctx.vfs.snapshots;
      if (!snaps.length) {
        ctx.out("No checkpoints yet. Run 'commit -m \"message\"' to save one.\n");
        return 0;
      }
      let out = '';
      for (const s of [...snaps].reverse()) {
        const files = Object.keys(s.files).length;
        out += `${s.id.slice(0, 7)}  ${clock(s.at)}  ${String(files).padStart(3)} file${files === 1 ? ' ' : 's'}  ${s.message.replace(/[\r\n]+/g, ' ')}\n`;
      }
      ctx.out(out);
      return 0;
    }
    let level: LogLevel = 'info';
    if (f.level !== undefined) {
      const v = String(f.level).toLowerCase();
      if (v !== 'debug' && v !== 'info' && v !== 'warn' && v !== 'error') throw new CliError("Use --level debug, info, warn or error.");
      level = v;
    }
    let entries = logEntries(level);
    if (typeof f.tail === 'number') {
      if (f.tail < 1) throw new CliError('--tail needs a number of lines, like --tail 50.');
      entries = entries.slice(-Math.floor(f.tail));
    }
    if (!entries.length) {
      ctx.out('The log is empty at that level.\n');
      return 0;
    }
    let out = '';
    for (const e of entries) out += `${clock(e.at)} [${e.level.padEnd(5)}] ${e.msg}\n`;
    ctx.out(out);
    return 0;
  },
};
