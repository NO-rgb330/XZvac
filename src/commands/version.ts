import type { Ctx } from '../shell/context';
import { activeVersion, findBuild } from '../shell/builds';

export default {
  async run(ctx: Ctx): Promise<number> {
    const v = activeVersion(ctx.vfs);
    const saved = findBuild(v);
    const hash = typeof __BUILD_HASH__ !== 'undefined' ? __BUILD_HASH__ : 'dev';
    const date = typeof __BUILD_DATE__ !== 'undefined' ? __BUILD_DATE__ : '';
    const info = await ctx.ui.clientInfo();
    const rows: Array<[string, string]> = [
      ['Build', `${hash}${date ? ` (${date})` : ''}${saved ? ` | saved build ${saved.label} (${saved.date})` : ''}`],
      ['xterm.js', '6.0.0'],
      ['Chrome', info.chrome],
      ['Cross-origin isolated', String(typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated)],
      ['Renderer', info.renderer],
      ['Platform', info.platform],
    ];
    let out = `\nXZvac [Version ${v}]\n`;
    for (const [label, value] of rows) out += `  ${label.padEnd(22)}${value}\n`;
    ctx.out(out);
    return 0;
  },
};
