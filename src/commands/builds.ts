import type { Ctx } from '../shell/context';
import { SAVED_BUILDS, activeVersion, bundledVersion } from '../shell/builds';

export default {
  async run(ctx: Ctx): Promise<number> {
    const current = activeVersion(ctx.vfs);
    const bundled = bundledVersion();
    let out = `Saved builds (${SAVED_BUILDS.length}):\n`;
    for (const b of SAVED_BUILDS) {
      const mark = b.version === current ? '*' : ' ';
      const commit = b.commit ? ` (${b.commit})` : '';
      out += ` ${mark} ${b.label.padEnd(7)} ${b.date}${commit}\n     ${b.notes}\n`;
    }
    out += `Active build: v${current}\n`;
    out += `Bundled code: v${bundled}${current === bundled ? '' : ' (showing saved build identity only)'}\n`;
    out += "Use 'change version vx.x.x' to switch to a saved build.\n";
    ctx.out(out);
    return 0;
  },
};
