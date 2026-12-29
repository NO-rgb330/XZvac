import type { Ctx } from '../shell/context';
import { CliError } from '../shell/errors';
import { THEME_NAMES } from '../terminal/theme';

const DESCRIPTIONS: Record<string, string> = {
  cmd: 'black and light grey, like Command Prompt',
  light: 'black text on white',
  amber: 'amber on dark brown',
  green: 'green on black',
};

export default {
  async run(ctx: Ctx): Promise<number> {
    const want = ctx.args.rest[0]?.toLowerCase();
    const current = String(await ctx.vfs.getSetting<string>('theme', 'cmd')).toLowerCase();
    if (want === undefined) {
      let out = '';
      for (const name of THEME_NAMES) {
        const mark = name === current ? '*' : ' ';
        out += ` ${mark} ${name.padEnd(8)} ${DESCRIPTIONS[name] ?? ''}\n`;
      }
      ctx.out(out);
      return 0;
    }
    if (!THEME_NAMES.includes(want)) {
      throw new CliError(`There's no theme called '${want}'. Pick one of: ${THEME_NAMES.join(', ')}.`);
    }
    await ctx.vfs.setSetting('theme', want);
    // An explicit theme replaces any `color XY` override.
    await ctx.vfs.setSetting('colors', undefined);
    ctx.ui.applySetting('theme', want);
    ctx.out(`Theme set to ${want}.\n`);
    return 0;
  },
};
