import type { Ctx } from '../shell/context';
import { CliError } from '../shell/errors';
import type { ToolTabKind } from '../shell/protocol';

const NAMES: Record<string, ToolTabKind> = {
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
};

/** `launch newtab <tool>`: the only accepted shape is a new tab for notepad, media player or summariser. */
export function parseLaunch(rest: string[]): ToolTabKind {
  const first = (rest[0] ?? '').toLowerCase();
  if (first !== 'newtab' && first !== 'new-tab' && first !== 'tab') {
    throw new CliError('Use: launch newtab <notepad | media player | summariser>');
  }
  const words = rest.slice(1);
  const wanted = words
    .join(' ')
    .toLowerCase()
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!wanted) {
    throw new CliError('Say what to open: launch newtab notepad, launch newtab media player or launch newtab summariser');
  }
  const kind = NAMES[wanted] ?? NAMES[wanted.replace(/ /g, '')];
  if (!kind) {
    throw new CliError(`I can open notepad, media player or summariser in a new tab, not '${words.join(' ')}'.`);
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
