import type { Ctx } from '../shell/context';
import { CliError } from '../shell/errors';
import { isBuiltinCommand, lookup } from '../shell/registry';

export default {
  async run(ctx: Ctx): Promise<number> {
    const names = ctx.args.rest;
    if (!names.length) throw new CliError('Say which command to look up: which tree');
    let code = 0;
    for (const raw of names) {
      const name = raw.toLowerCase();
      const meta = lookup.get(name);
      if (!meta) {
        ctx.out(`${raw}: not found\n`);
        code = 1;
        continue;
      }
      const kind = isBuiltinCommand(meta) ? 'built in (core worker)' : 'lazy chunk (cmd-*.js)';
      const aliases = meta.alias?.length ? ` (also: ${meta.alias.join(', ')})` : '';
      ctx.out(`${meta.name}: ${kind}${aliases} - ${meta.summary}\n`);
    }
    return code;
  },
};
