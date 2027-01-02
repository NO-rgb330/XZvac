import type { Ctx } from '../shell/context';
import { CliError } from '../shell/errors';
import type { ToolTabKind } from '../shell/protocol';

const NAMES: Record<string, ToolTabKind> = {
  ide: 'notepad',
  notepad: 'notepad',
  note: 'notepad',
  editor: 'notepad',
  media: 'media',
  'media player': 'media',
  mediaplayer: 'media',
  player: 'media',
  summariser: 'summariser',
  summarizer: 'summariser',
  summary: 'summariser',
  hex: 'hex',
  hexanalyser: 'hex',
  hexanalyzer: 'hex',
  toolkit: 'toolkit',
  tools: 'toolkit',
  retoolkit: 'toolkit',
  'reverse engineering': 'toolkit',
  'reverse engineering toolkit': 'toolkit',
  're toolkit': 'toolkit',
};

/** `launch newtab <tool>`: the only accepted shape is a new tab for IDE, media player, summariser, hex analyser or toolkit. */
export function parseLaunch(rest: string[]): ToolTabKind {
  const first = (rest[0] ?? '').toLowerCase();
  const whole = rest
    .join(' ')
    .toLowerCase()
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // `launch help` exists only in the recovery box (see src/ui/recovery.ts). The
  // normal command prompt must refuse it instead of opening a tab or printing help.
  if (whole === 'help' || whole === 'newtab help' || whole === 'tab help') {
    throw new CliError("'launch help' is not a command prompt command. It is only accepted in the recovery box when XZvac reports an error.");
  }
  if (first !== 'newtab' && first !== 'new-tab' && first !== 'tab') {
    throw new CliError('Use: launch newtab <ide | media player | summariser | hex analyser | toolkit>');
  }
  const words = rest.slice(1);
  const wanted = words
    .join(' ')
    .toLowerCase()
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!wanted) {
    throw new CliError('Say what to open: launch newtab ide, launch newtab media player, launch newtab summariser, launch newtab hex analyser or launch newtab toolkit');
  }
  const kind = NAMES[wanted] ?? NAMES[wanted.replace(/ /g, '')];
  if (!kind) {
    throw new CliError(`I can open IDE, media player, summariser, hex analyser or toolkit in a new tab, not '${words.join(' ')}'.`);
  }
  return kind;
}

export default {
  async run(ctx: Ctx): Promise<number> {
    const kind = parseLaunch(ctx.args.rest);
    const res = await ctx.ui.openTab(kind);
    if (!res.ok) throw new CliError(res.error ?? 'The tab could not be opened.');
    ctx.out(res.opened ? `Opened ${res.title} in a new tab.\n` : `Switched to the ${res.title} tab.\n`);
    return 0;
  },
};
