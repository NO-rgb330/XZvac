import type { Ctx } from '../shell/context';
import { CliError } from '../shell/errors';

// The standard 16-colour cmd/VGA palette.
const PALETTE: Record<string, string> = {
  '0': '#0c0c0c',
  '1': '#0037da',
  '2': '#13a10e',
  '3': '#3a96dd',
  '4': '#c50f1f',
  '5': '#881798',
  '6': '#c19c00',
  '7': '#cccccc',
  '8': '#767676',
  '9': '#3b78ff',
  a: '#16c60c',
  b: '#61d6d6',
  c: '#e74856',
  d: '#b4009e',
  e: '#f9f1a5',
  f: '#f2f2f2',
};

export default {
  async run(ctx: Ctx): Promise<number> {
    const arg = ctx.rawTokens[0]?.toLowerCase();
    if (arg === undefined) {
      await ctx.vfs.setSetting('colors', undefined);
      ctx.ui.applySetting('theme', ctx.vfs.getSetting<string>('theme', 'cmd'));
      ctx.out('Colours reset.\n');
      return 0;
    }
    if (!/^[0-9a-f]{2}$/.test(arg)) throw new CliError("Use two hex digits, like: color 0a (or 'color' alone to reset).");
    const bg = PALETTE[arg[0]!]!;
    const fg = PALETTE[arg[1]!]!;
    await ctx.vfs.setSetting('colors', { bg, fg });
    ctx.ui.applySetting('colors', { bg, fg });
    ctx.out(`Colours set to ${arg}.\n`);
    return 0;
  },
};
