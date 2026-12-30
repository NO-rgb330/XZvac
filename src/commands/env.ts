import type { Ctx } from '../shell/context';
import { toDisplay } from '../shell/paths';
import { activeVersion } from '../shell/builds';

export default {
  async run(ctx: Ctx): Promise<number> {
    const v = activeVersion(ctx.vfs);
    const rows: Array<[string, string]> = [
      ['HOME', toDisplay('/home/user')],
      ['USER', 'user'],
      ['PWD', toDisplay(ctx.cwd)],
      ['SHELL', 'xzvac-cmd 1.0'],
      ['XZVAC_VERSION', v],
    ];
    let out = '';
    for (const [k, val] of rows) out += `${k}=${val}\n`;
    ctx.out(out);
    return 0;
  },
};
