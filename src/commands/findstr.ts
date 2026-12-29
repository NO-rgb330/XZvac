import type { Ctx } from '../shell/context';
import { CliError, XzError } from '../shell/errors';
import { sanitize } from '../shell/format';
import type { Inode } from '../vfs/types';
import { requireArgs } from './helpers';
import { binaryMessage, looksBinaryFile } from './textutil';
import type { RegexRequest, RegexResponse } from '../workers/regex.worker';

const MAX_MATCHES = 1000;
const REGEX_TIMEOUT_MS = 3000;

interface Match {
  line: number;
  text: string;
}

async function plainSearch(
  file: Blob,
  pattern: string,
  sensitive: boolean,
  invert: boolean,
): Promise<{ matches: Match[]; truncated: boolean }> {
  const needle = sensitive ? pattern : pattern.toLowerCase();
  const matches: Match[] = [];
  let truncated = false;
  const reader = file.stream().pipeThrough(new TextDecoderStream()).getReader();
  let carry = '';
  let lineNo = 0;
  const test = (line: string): boolean => {
    const hay = sensitive ? line : line.toLowerCase();
    const hit = hay.includes(needle);
    return invert ? !hit : hit;
  };
  const emit = (line: string): boolean => {
    if (matches.length >= MAX_MATCHES) {
      truncated = true;
      return false;
    }
    matches.push({ line: lineNo, text: line });
    return true;
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    carry += value;
    let nl = carry.indexOf('\n');
    while (nl >= 0) {
      lineNo++;
      const line = carry.slice(0, nl).replace(/\r$/, '');
      carry = carry.slice(nl + 1);
      if (test(line) && !emit(line)) {
        await reader.cancel().catch(() => undefined);
        return { matches, truncated };
      }
      nl = carry.indexOf('\n');
    }
  }
  if (carry.length) {
    lineNo++;
    const line = carry.replace(/\r$/, '');
    if (test(line)) emit(line);
  }
  return { matches, truncated };
}

async function regexSearch(
  file: Blob,
  pattern: string,
  sensitive: boolean,
  invert: boolean,
): Promise<{ matches: Match[]; truncated: boolean }> {
  const worker = new Worker(new URL('../workers/regex.worker.ts', import.meta.url), {
    type: 'module',
    name: 'xzvac-regex',
  });
  try {
    const req: RegexRequest = { pattern, flags: sensitive ? '' : 'i', file, maxMatches: MAX_MATCHES, invert };
    const res = await new Promise<RegexResponse>((resolve, reject) => {
      const timer = setTimeout(() => reject(new CliError('The search took too long and was stopped. Try a simpler pattern.')), REGEX_TIMEOUT_MS);
      worker.onmessage = (e: MessageEvent<RegexResponse>) => {
        clearTimeout(timer);
        resolve(e.data);
      };
      worker.onerror = (e) => {
        clearTimeout(timer);
        reject(new Error(e.message || 'the search worker failed'));
      };
      worker.postMessage(req);
    });
    if (!res.ok) {
      throw new CliError(`That isn't a valid regular expression: ${res.error ?? 'unknown error'}`);
    }
    return { matches: res.matches ?? [], truncated: res.truncated === true };
  } finally {
    worker.terminate();
  }
}

export default {
  async run(ctx: Ctx): Promise<number> {
    const f = ctx.args.flags;
    const sensitive = f.s === true && f.i !== true;
    const useRegex = f.E === true;
    const invert = f.v === true;
    const recursive = f.r === true;
    requireArgs(ctx, 2, 'findstr milk shopping.txt');
    const pattern = ctx.args.rest[0]!;
    const inputs = ctx.args.rest.slice(1);

    const files: Array<{ label: string; node: Inode }> = [];
    for (const input of inputs) {
      const path = (await import('../shell/paths')).resolve(ctx.cwd, input);
      const node = ctx.vfs.tree.lookup(path);
      if (!node) throw new XzError('notFound', input);
      if (node.type === 'file') {
        files.push({ label: node.name, node });
      } else {
        if (!recursive) throw new XzError('isDir', input);
        for (const d of ctx.vfs.tree.descendants(node.id)) {
          if (d.type === 'file') files.push({ label: ctx.vfs.tree.pathOf(d.id).replace(/^\//, ''), node: d });
        }
      }
    }

    let total = 0;
    let truncated = false;
    for (const { label, node } of files) {
      if (await looksBinaryFile(ctx.vfs, node)) {
        if (files.length === 1) throw new CliError(binaryMessage(node.name));
        ctx.out(`Skipped ${label}: not a text file.\n`);
        continue;
      }
      const file = await ctx.vfs.openBlob(node);
      const result = useRegex
        ? await regexSearch(file, pattern, sensitive, invert)
        : await plainSearch(file, pattern, sensitive, invert);
      if (result.truncated) truncated = true;
      const prefix = files.length > 1 ? `${label}:` : '';
      let out = '';
      for (const m of result.matches) out += `${prefix}${m.line}: ${sanitize(m.text)}\n`;
      ctx.out(out);
      total += result.matches.length;
    }

    if (truncated) ctx.out(`(Showing the first ${MAX_MATCHES} matches.)\n`);
    if (total === 0) {
      if (useRegex) ctx.out(`No lines contain '${sanitize(pattern)}'.\n`);
      else ctx.out(`No lines contain '${sanitize(pattern)}'.\n`);
      return 1;
    }
    return 0;
  },
};
