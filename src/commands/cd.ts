import type { Ctx } from '../shell/context';
import { CliError, XzError } from '../shell/errors';
import { HOME, resolve } from '../shell/paths';

export default {
  async run(ctx: Ctx): Promise<number> {
    const raw = ctx.args.rest.join(' ').trim();
    let target: string;
    if (!raw) target = HOME;
    else if (raw === '-') {
      if (!ctx.state.prevCwd) throw new CliError("There's no previous folder yet.");
      target = ctx.state.prevCwd;
    } else target = resolve(ctx.cwd, raw);
    const node = ctx.vfs.tree.lookup(target);
    if (!node) throw new XzError('notFound', raw);
    if (node.type !== 'dir') throw new XzError('notDir', raw);
    if (target !== ctx.cwd) {
      ctx.state.prevCwd = ctx.cwd;
      ctx.setCwd(target);
    }
    return 0;
  },
};
