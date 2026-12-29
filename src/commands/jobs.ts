import type { Ctx } from '../shell/context';
import { jobs } from '../shell/jobs';
import { relativeTime } from '../shell/format';

export default {
  async run(ctx: Ctx): Promise<number> {
    const list = jobs.list();
    if (!list.length) {
      ctx.out('No jobs are running.\n');
      return 0;
    }
    let out = '';
    for (const j of list) {
      const progress = j.total > 0 ? `${j.done}/${j.total}` : 'running';
      out += `  ${String(j.id).padStart(3)}  ${j.label.padEnd(32)} ${progress.padEnd(10)} ${relativeTime(j.startedAt)}\n`;
    }
    ctx.out(out);
    return 0;
  },
};
