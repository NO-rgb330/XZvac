import type { Ctx } from '../shell/context';
import { CliError } from '../shell/errors';
import { manifest, helpFor, lookup, type Group, type Meta } from '../shell/registry';

const ORDER: Group[] = ['Files', 'In and out', 'System', 'Terminal'];
const GROUP_TITLES: Record<Group, string> = {
  Files: 'FILES',
  'In and out': 'IN AND OUT',
  System: 'SYSTEM',
  Terminal: 'TERMINAL',
  Media: 'MEDIA',
  Developer: 'DEVELOPER',
};

function beginnerHelp(): string {
  const lines: string[] = [''];
  for (const group of ORDER) {
    const items = manifest.filter((m) => m.tier === 'beginner' && m.listed && m.group === group);
    lines.push(GROUP_TITLES[group]);
    for (let i = 0; i < items.length; i += 2) {
      const a = items[i]!;
      const b = items[i + 1];
      const left = `  ${a.name.padEnd(11)}${(a.label ?? a.summary).padEnd(31)}`;
      const right = b ? `${b.name.padEnd(11)}${b.label ?? b.summary}` : '';
      lines.push((left + right).trimEnd());
    }
    lines.push('');
  }
  lines.push("Type 'help <command>' for details, or 'help --all' for more.");
  lines.push("Type 'start guide' for the full user guide.");
  return lines.join('\n') + '\n';
}

function advancedHelp(): string {
  const lines: string[] = ['', 'ADVANCED AND DEVELOPER COMMANDS'];
  const groups: Group[] = ['Files', 'System', 'Media', 'Terminal', 'Developer'];
  for (const group of groups) {
    const items = manifest.filter((m) => m.tier !== 'beginner' && m.group === group);
    if (!items.length) continue;
    lines.push('', GROUP_TITLES[group]);
    const width = Math.max(...items.map((m) => m.name.length)) + 2;
    for (const m of items) lines.push(`  ${m.name.padEnd(width)}${m.summary}`);
  }
  lines.push('', "Type 'help <command>' for details. Advanced commands load only when used.");
  return lines.join('\n') + '\n';
}

export default {
  async run(ctx: Ctx): Promise<number> {
    const first = ctx.rawTokens[0];
    if (first === undefined) {
      ctx.out(beginnerHelp());
      return 0;
    }
    if (first === '--all' || first === '-a' || first === '/all') {
      ctx.out(advancedHelp());
      return 0;
    }
    const name = first.toLowerCase();
    const meta: Meta | undefined = lookup.get(name);
    if (!meta) {
      throw new CliError(`I don't have help for '${first}'. Type 'help' for the list of commands.`);
    }
    ctx.out(helpFor(meta));
    return 0;
  },
};
