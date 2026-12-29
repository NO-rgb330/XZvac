import { suggest } from '../lib/levenshtein';
import { CliError, XzError } from './errors';
import { logError } from './log';
import { ParseError, parseArgs, rawTail, tokenize, translateSwitches, unsupportedOperator } from './parser';
import { resolve } from './paths';
import { helpFor, lookup } from './registry';
import type { Ctx } from './context';

export type ExecBase = Omit<Ctx, 'name' | 'args' | 'rawTokens' | 'rawLine'>;

/** User aliases from BIOS (`aliases` setting), expanded at the command position only. */
export function expandAlias(line: string, aliases: Record<string, unknown>): string {
  let out = line;
  const seen = new Set<string>();
  for (let depth = 0; depth < 8; depth++) {
    const m = /^(\s*)([A-Za-z][A-Za-z0-9_-]*)(?=\s|$)/.exec(out);
    if (!m) break;
    const name = m[2]!.toLowerCase();
    if (lookup.has(name)) break; // aliases never shadow real commands or their aliases
    const target = aliases[name];
    if (typeof target !== 'string' || !target.trim()) break;
    if (seen.has(name)) break; // recursive alias: stop and let the normal lookup report it
    seen.add(name);
    out = `${m[1] ?? ''}${target.trim()}${out.slice(m[0].length)}`;
  }
  return out;
}

function readAliasMap(base: ExecBase): Record<string, unknown> {
  try {
    const v = base.vfs.getSetting<unknown>('aliases', {});
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function isDisabled(base: ExecBase, canonical: string): boolean {
  if (canonical === 'bios') return false; // the BIOS can always be reopened
  try {
    const list = base.vfs.getSetting<unknown>('commands.disabled', []);
    return Array.isArray(list) && list.some((x) => typeof x === 'string' && x.toLowerCase() === canonical);
  } catch {
    return false;
  }
}

/** Execute one command line. Never throws for user errors; returns an exit code. */
export async function execute(line: string, base: ExecBase): Promise<number> {
  try {
    // Aliases defined in BIOS replace the command word (arguments are kept).
    const expanded = expandAlias(line, readAliasMap(base));
    const [head, ...tail] = tokenize(expanded);
    if (!head) return 0;
    const typed = head.value.toLowerCase();
    const name = typed === '?' ? 'help' : typed;
    const meta = lookup.get(name);
    if (!meta) {
      const guess = suggest(name.toLowerCase(), lookup.keys());
      base.err(`I don't know '${name}'.${guess ? ` Did you mean '${guess}'?` : ''}`);
      if (!base.state.unknownHintShown) {
        base.state.unknownHintShown = true;
        base.err("Type 'help' for the list.");
      }
      return 127;
    }
    if (isDisabled(base, meta.name)) {
      base.err(`'${meta.name}' is disabled in BIOS. Open bios and enable it on the Commands tab.`);
      return 1;
    }
    if (tail.some((t) => !t.quoted && (t.value === '--help' || t.value === '/?'))) {
      base.out(helpFor(meta));
      return 0;
    }
    const opMsg = unsupportedOperator(tail);
    if (opMsg) {
      base.err(opMsg);
      return 2;
    }
    const mod = await meta.load();
    let args;
    if (meta.raw) {
      args = { flags: {}, rest: tail.map((t) => t.value) };
    } else {
      const translated = translateSwitches(meta.name, tail, (p) => !!base.vfs.tree.lookup(resolve(base.cwd, p)));
      args = parseArgs(translated, meta.flags ?? {});
    }
    const ctx: Ctx = { ...base, name, args, rawTokens: tail.map((t) => t.value), rawLine: rawTail(expanded) };
    return await mod.default.run(ctx);
  } catch (e) {
    if ((e instanceof DOMException && e.name === 'AbortError') || (e as Error)?.name === 'AbortError') {
      base.err('Cancelled.');
      return 130;
    }
    if (e instanceof XzError || e instanceof CliError) {
      base.err(e.message);
      return e.code;
    }
    if (e instanceof ParseError) {
      base.err(e.message);
      return 2;
    }
    logError(e, 'command');
    base.err("Something went wrong inside XZvac. Your files are safe. Type 'log --tail' for details.");
    return 1;
  }
}

/** `!12` reruns history line 12 after showing it. */
export async function executeLine(line: string, base: ExecBase): Promise<number> {
  const m = /^\s*!(\d+)\s*$/.exec(line);
  if (m) {
    const n = Number(m[1]);
    const target = n >= 1 ? base.history[n - 1] : undefined;
    if (target === undefined) {
      base.err(`There is no line ${n} in history. Type 'history' to see the lines.`);
      return 2;
    }
    base.out(`> ${target}\n`);
    return execute(target, base);
  }
  return execute(line, base);
}
