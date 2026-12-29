import type { Ctx } from '../shell/context';
import { CliError } from '../shell/errors';
import { jobs } from '../shell/jobs';

export default {
  async run(ctx: Ctx): Promise<number> {
    const raw = ctx.rawTokens[0];
    if (raw === undefined) throw new CliError("Say which job: kill <id>. Type 'jobs' to see them.");
    const id = Number(raw);
    if (!Number.isInteger(id)) throw new CliError(`'${raw}' isn't a job number. Type 'jobs' to see them.`);
    if (!jobs.kill(id)) throw new CliError(`There's no running job with id ${id}.`);
    ctx.out(`Stopped job ${id}.\n`);
    return 0;
  },
};
