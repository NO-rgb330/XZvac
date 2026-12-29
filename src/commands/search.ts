import type { Ctx } from '../shell/context';
import { CliError } from '../shell/errors';
import { parseSize, sanitize } from '../shell/format';
import { toDisplay } from '../shell/paths';
import type { Inode } from '../vfs/types';

const RESULT_LIMIT = 200;

interface Filters {
  name?: string;
  type?: 'file' | 'dir';
  size?: { op: '>' | '<' | '='; bytes: number };
  mtime?: { op: '>' | '<' | '='; days: number };
}

function parseRaw(tokens: string[]): { filters: Filters; terms: string[] } {
  const filters: Filters = {};
  const terms: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!;
    if (!tok.startsWith('-') || tok === '-') {
      terms.push(tok);
      continue;
    }
    const eq = tok.indexOf('=');
    const rawName = tok.replace(/^--?/, '');
    const name = (eq >= 0 ? rawName.slice(0, eq) : rawName).toLowerCase();
    const inline = eq >= 0 ? tok.slice(tok.indexOf('=') + 1) : undefined;
    const take = (): string => {
      if (inline !== undefined) return inline;
      const next = tokens[++i];
      if (next === undefined) throw new CliError(`The option '--${name}' needs a value.`);
      return next;
    };
    if (name === 'name' || name === 'iname') {
      filters.name = take();
    } else if (name === 'type') {
      const v = take().toLowerCase();
      if (v === 'f' || v === 'file') filters.type = 'file';
      else if (v === 'd' || v === 'dir' || v === 'folder' || v === 'directory') filters.type = 'dir';
      else throw new CliError("--type must be 'f' or 'd'.");
    } else if (name === 'size') {
      const v = take();
      const m = /^([<>]?)(.+)$/.exec(v);
      const bytes = parseSize(m?.[2] ?? '');
      if (!m || bytes === undefined) throw new CliError(`'${v}' isn't a size. Try --size +10M.`);
      const op = m[1] === '<' ? '<' : m[1] === '>' ? '>' : '=';
      filters.size = { op, bytes };
    } else if (name === 'mtime') {
      const v = take();
      const m = /^([+-]?)(\d+(?:\.\d+)?)$/.exec(v);
      if (!m) throw new CliError(`'${v}' isn't a number of days. Try --mtime -7.`);
      const days = Number(m[2]);
      const op = m[1] === '-' ? '>' : m[1] === '+' ? '<' : '=';
      filters.mtime = { op, days };
    } else {
      throw new CliError(`I don't understand the option '${tok}'.`);
    }
  }
  return { filters, terms };
}

export default {
  async run(ctx: Ctx): Promise<number> {
    const { filters, terms } = parseRaw(ctx.rawTokens);
    if (!filters.name && terms.length) filters.name = terms.join(' ');
    const query = (filters.name ?? '').toLowerCase();
    if (!query && !filters.type && !filters.size && !filters.mtime) {
      throw new CliError("Say what to look for: search photo  (or find --name .pdf)");
    }
    const start = ctx.vfs.tree.lookup(ctx.cwd);
    if (!start) throw new CliError('The current folder no longer exists.');
    const now = Date.now();
    const candidates: Inode[] = start.type === 'dir' ? ctx.vfs.tree.descendants(start.id) : [start];
    const hits: string[] = [];
    let extra = 0;

    for (const node of candidates) {
      if (query && !node.name.toLowerCase().includes(query)) continue;
      if (filters.type && node.type !== filters.type) continue;
      if (filters.size) {
        const ok =
          filters.size.op === '>' ? node.size > filters.size.bytes : filters.size.op === '<' ? node.size < filters.size.bytes : node.size === filters.size.bytes;
        if (!ok) continue;
      }
      if (filters.mtime) {
        const ageDays = (now - node.modifiedAt) / 86_400_000;
        const want = filters.mtime.days;
        const ok = filters.mtime.op === '>' ? ageDays <= want : filters.mtime.op === '<' ? ageDays >= want : Math.floor(ageDays) === Math.floor(want);
        if (!ok) continue;
      }
      if (hits.length >= RESULT_LIMIT) {
        extra++;
        continue;
      }
      hits.push(toDisplay(ctx.vfs.tree.pathOf(node.id)));
    }

    if (!hits.length) {
      ctx.out(query ? `No files match '${sanitize(query)}'.\n` : 'No files match those filters.\n');
      return 0;
    }
    let out = '';
    for (const h of hits) out += sanitize(h) + '\n';
    if (extra > 0) out += `...and ${extra} more.\n`;
    ctx.out(out);
    return 0;
  },
};
