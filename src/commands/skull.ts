import type { Ctx } from '../shell/context';
import art from 'virtual:skull-art';

const COLOR: Record<string, string> = { '#': '90;90;90', $: '232;232;232', S: '189;189;189', I: '138;138;138' };

function paint(text: string): string {
  let out = '';
  let cur = '';
  for (const ch of text) {
    if (ch === ' ' || ch === '\n') {
      out += ch;
      continue;
    }
    const rgb = COLOR[ch] ?? '204;204;204';
    if (rgb !== cur) {
      out += `\x1b[38;2;${rgb}m`;
      cur = rgb;
    }
    out += ch;
  }
  return out + '\x1b[0m';
}

export default {
  async run(ctx: Ctx): Promise<number> {
    ctx.out(paint(art.trimEnd()) + '\n');
    return 0;
  },
};
