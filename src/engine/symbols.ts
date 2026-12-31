import type { SymbolChange, SymbolInfo } from './types';
import { similarity, tokens } from './intraline';
import { maskSource, type MaskResult } from './mask';

const CONTROL = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'with', 'else', 'do', 'try', 'typeof',
  'new', 'import', 'export', 'constructor', 'await', 'yield', 'case', 'default', 'throw', 'delete', 'void',
]);

export function languageOf(path: string): string {
  const name = (path.split(/[\\/]/).pop() ?? path).toLowerCase();
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : '';
  if (!ext) return 'text';
  if (['ts', 'tsx', 'mts', 'cts'].includes(ext)) return 'typescript';
  if (['js', 'jsx', 'mjs', 'cjs'].includes(ext)) return 'javascript';
  if (ext === 'py') return 'python';
  if (ext === 'rs') return 'rust';
  if (ext === 'go') return 'go';
  if (['c', 'h'].includes(ext)) return 'c';
  if (['cc', 'cpp', 'cxx', 'hpp', 'hh', 'hxx'].includes(ext)) return 'cpp';
  if (['html', 'htm'].includes(ext)) return 'html';
  if (['css', 'scss'].includes(ext)) return 'css';
  if (['md', 'markdown'].includes(ext)) return 'markdown';
  if (ext === 'json' || ext === 'jsonc') return 'json';
  if (['sh', 'bash', 'zsh'].includes(ext)) return 'shell';
  if (['yml', 'yaml'].includes(ext)) return 'yaml';
  if (ext === 'toml') return 'toml';
  if (ext === 'rb') return 'ruby';
  if (ext === 'sql') return 'sql';
  return 'text';
}

export function frequencies(masked: string): Map<string, number> {
  const m = new Map<string, number>();
  for (const match of masked.matchAll(/[\p{L}_$][\p{L}\p{N}_$]*/gu)) {
    const w = match[0];
    m.set(w, (m.get(w) ?? 0) + 1);
  }
  return m;
}

export function isTestPath(path: string): boolean {
  return /(^|[\\/])(tests?|__tests__|spec)([\\/]|$)|[._-](test|spec)\.[^.\\/]+$/i.test(path);
}

export function isDocsPath(path: string): boolean {
  return /\.(md|markdown|rst|txt|adoc)$/i.test(path) || /(^|[\\/])docs?([\\/]|$)/i.test(path);
}

export function isConfigPath(path: string): boolean {
  const name = (path.split(/[\\/]/).pop() ?? '').toLowerCase();
  return (
    /\.(json|jsonc|ya?ml|toml|ini|cfg|conf|lock|xml)$/.test(name) ||
    /^(package(-lock)?\.json|tsconfig.*\.json|vite\.config\.[cm]?[jt]s|playwright\.config\.ts|vitest\.config\.ts|\.gitignore|\.editorconfig)$/.test(name) ||
    /(^|[\\/])\.github([\\/]|$)/.test(path)
  );
}

export interface DependencyChange {
  added: string[];
  removed: string[];
  changed: string[];
}

/** Compare dependency sections of two package.json files. Returns undefined when not JSON or not package.json. */
export function dependencyChange(oldText: string, newText: string): DependencyChange | null {
  const parse = (t: string): Record<string, unknown> | undefined => {
    try {
      const v: unknown = JSON.parse(t);
      return v && typeof v === 'object' ? (v as Record<string, unknown>) : undefined;
    } catch {
      return undefined;
    }
  };
  const a = parse(oldText);
  const b = parse(newText);
  if (!a || !b) return null;
  const sections = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];
  const out: DependencyChange = { added: [], removed: [], changed: [] };
  for (const sec of sections) {
    const da = (a[sec] && typeof a[sec] === 'object' ? a[sec] : {}) as Record<string, string>;
    const db = (b[sec] && typeof b[sec] === 'object' ? b[sec] : {}) as Record<string, string>;
    for (const k of Object.keys(db)) {
      if (!(k in da)) out.added.push(k);
      else if (String(da[k]) !== String(db[k])) out.changed.push(k);
    }
    for (const k of Object.keys(da)) if (!(k in db)) out.removed.push(k);
  }
  out.added.sort();
  out.removed.sort();
  out.changed.sort();
  return out;
}

// ------------------------------------------------------------------ symbol detection

function braceEnd(maskedLines: string[], startIdx: number): number {
  let depth = 0;
  let seen = false;
  for (let i = startIdx; i < maskedLines.length; i++) {
    for (const ch of maskedLines[i]!) {
      if (ch === '{') {
        depth++;
        seen = true;
      } else if (ch === '}') {
        depth--;
        if (seen && depth <= 0) return i + 1;
      }
    }
  }
  return startIdx + 1;
}

interface Draft {
  name: string;
  kind: string;
  startLine: number;
  endLine: number;
  chain: string;
  signature: string;
  exported: boolean;
}

function jsSymbols(rawLines: string[], maskedLines: string[]): Draft[] {
  const out: Draft[] = [];
  const classStack: Array<{ name: string; start: number; end: number; exported: boolean }> = [];
  for (let i = 0; i < maskedLines.length; i++) {
    const line = maskedLines[i]!;
    const raw = rawLines[i] ?? '';
    if (!line.trim()) continue;
    while (classStack.length && classStack[classStack.length - 1]!.end <= i + 1) classStack.pop();
    const exported = /^\s*export\b/.test(line);
    let m: RegExpExecArray | null;
    if ((m = /^\s*(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*(\([^)]*\)[^{]*)/.exec(line))) {
      const kind = /^\s*(?:export\s+)?(?:default\s+)?(?:declare\s+)?async\b/.test(line) ? 'async function' : 'function';
      out.push({ name: m[1]!, kind, startLine: i + 1, endLine: braceEnd(maskedLines, i), chain: '', signature: raw.trim().replace(/\s+/g, ' '), exported });
      continue;
    }
    if ((m = /^\s*(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/.exec(line))) {
      const end = braceEnd(maskedLines, i);
      classStack.push({ name: m[1]!, start: i + 1, end, exported });
      out.push({ name: m[1]!, kind: 'class', startLine: i + 1, endLine: end, chain: '', signature: raw.trim().replace(/\s+/g, ' '), exported });
      continue;
    }
    if ((m = /^\s*(?:export\s+)?(?:declare\s+)?(?:interface|enum)\s+([A-Za-z_$][\w$]*)/.exec(line))) {
      const kind = /interface/.test(m[0]) ? 'interface' : 'enum';
      out.push({ name: m[1]!, kind, startLine: i + 1, endLine: braceEnd(maskedLines, i), chain: '', signature: raw.trim().replace(/\s+/g, ' '), exported });
      continue;
    }
    if ((m = /^\s*(?:export\s+)?(?:declare\s+)?type\s+([A-Za-z_$][\w$]*)\b[^=]*=/.exec(line))) {
      let end = i + 1;
      if (!/;\s*$/.test(line)) {
        let depth = 0;
        for (let j = i; j < maskedLines.length && j < i + 80; j++) {
          for (const ch of maskedLines[j]!) {
            if ('{([<'.includes(ch)) depth++;
            else if ('})]>'.includes(ch)) depth--;
          }
          end = j + 1;
          if (depth <= 0 && !/[=,|&:<]\s*$/.test(maskedLines[j]!)) break;
        }
      }
      out.push({ name: m[1]!, kind: 'type', startLine: i + 1, endLine: end, chain: '', signature: raw.trim().replace(/\s+/g, ' '), exported });
      continue;
    }
    if ((m = /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:function\b|(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=]+)?=>)/.exec(line))) {
      out.push({
        name: m[1]!,
        kind: /=>/.test(m[0]) ? 'arrow function' : 'function',
        startLine: i + 1,
        endLine: braceEnd(maskedLines, i),
        chain: '',
        signature: raw.trim().replace(/\s+/g, ' '),
        exported,
      });
      continue;
    }
    const owner = classStack.length ? classStack[classStack.length - 1] : undefined;
    if (owner) {
      if (
        (m = /^\s+(?:public\s+|private\s+|protected\s+|static\s+|readonly\s+|async\s+|override\s+|get\s+|set\s+|\*\s*)*([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\(([^)]*)\)\s*(?::\s*[^{]+)?\{/.exec(line))
      ) {
        const name = m[1]!;
        if (!CONTROL.has(name)) {
          out.push({
            name,
            kind: 'method',
            startLine: i + 1,
            endLine: braceEnd(maskedLines, i),
            chain: `${owner.name} > ${name}`,
            signature: raw.trim().replace(/\s+/g, ' '),
            exported: owner.exported,
          });
        }
      }
    }
  }
  return out;
}

function indentOf(line: string): number {
  let n = 0;
  for (const ch of line) {
    if (ch === ' ') n++;
    else if (ch === '\t') n += 4;
    else break;
  }
  return n;
}

function pythonSymbols(rawLines: string[], maskedLines: string[]): Draft[] {
  const out: Draft[] = [];
  const scopes: Array<{ indent: number; name: string; kind: string }> = [];
  for (let i = 0; i < maskedLines.length; i++) {
    const line = maskedLines[i]!;
    if (!line.trim()) continue;
    let m: RegExpExecArray | null;
    const def = (m = /^(\s*)(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/.exec(line));
    const cls = def ? null : (m = /^(\s*)class\s+([A-Za-z_]\w*)/.exec(line));
    if (!def && !cls) continue;
    const match = (def ?? cls)!;
    const indent = indentOf(match[1] ?? '');
    const name = match[2]!;
    const kind = def ? 'function' : 'class';
    let startLine = i + 1;
    while (startLine > 1 && /^\s*@/.test(maskedLines[startLine - 2] ?? '')) startLine--;
    while (scopes.length && scopes[scopes.length - 1]!.indent >= indent) scopes.pop();
    const chain = scopes.map((s) => s.name).join(' > ');
    let end = i + 1;
    for (let j = i + 1; j < maskedLines.length; j++) {
      const l = maskedLines[j]!;
      if (!l.trim()) continue;
      if (indentOf(l) <= indent) break;
      end = j + 1;
    }
    out.push({ name, kind, startLine, endLine: end, chain, signature: (rawLines[i] ?? '').trim(), exported: !chain });
    scopes.push({ indent, name, kind });
  }
  return out;
}

function braceLangSymbols(rawLines: string[], maskedLines: string[], kind: 'rust' | 'go' | 'c'): Draft[] {
  const out: Draft[] = [];
  const containers: Array<{ name: string; start: number; end: number }> = [];
  for (let i = 0; i < maskedLines.length; i++) {
    const line = maskedLines[i]!;
    const raw = rawLines[i] ?? '';
    if (!line.trim()) continue;
    while (containers.length && containers[containers.length - 1]!.end <= i + 1) containers.pop();
    let m: RegExpExecArray | null;
    if (kind === 'rust') {
      if ((m = /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_]\w*)/.exec(line))) {
        const owner = containers.length ? containers[containers.length - 1] : undefined;
        out.push({ name: m[1]!, kind: 'function', startLine: i + 1, endLine: braceEnd(maskedLines, i), chain: owner?.name ?? '', signature: raw.trim(), exported: /^\s*pub\b/.test(line) });
        continue;
      }
      if ((m = /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:struct|enum|trait|impl(?:<[^>]*>)?)\s+([A-Za-z_][\w:<>]*)/.exec(line))) {
        const end = braceEnd(maskedLines, i);
        const name = m[1]!.replace(/<.*$/, '');
        containers.push({ name, start: i + 1, end });
        out.push({ name, kind: /impl/.test(m[0]) ? 'impl' : /trait/.test(m[0]) ? 'trait' : /enum/.test(m[0]) ? 'enum' : 'struct', startLine: i + 1, endLine: end, chain: '', signature: raw.trim(), exported: /^\s*pub\b/.test(line) });
        continue;
      }
    } else if (kind === 'go') {
      if ((m = /^\s*func\s*(?:\([^)]*\)\s*)?([A-Za-z_]\w*)\s*\(/.exec(line))) {
        out.push({ name: m[1]!, kind: 'function', startLine: i + 1, endLine: braceEnd(maskedLines, i), chain: '', signature: raw.trim(), exported: /^[A-Z]/.test(m[1]!) });
        continue;
      }
      if ((m = /^\s*type\s+([A-Za-z_]\w*)\s+(struct|interface)\b/.exec(line))) {
        out.push({ name: m[1]!, kind: m[2]!, startLine: i + 1, endLine: braceEnd(maskedLines, i), chain: '', signature: raw.trim(), exported: /^[A-Z]/.test(m[1]!) });
        continue;
      }
    } else {
      if ((m = /^\s*(?:typedef\s+)?(?:struct|class|enum)\s+([A-Za-z_]\w*)/.exec(line))) {
        const end = braceEnd(maskedLines, i);
        containers.push({ name: m[1]!, start: i + 1, end });
        out.push({ name: m[1]!, kind: 'struct', startLine: i + 1, endLine: end, chain: '', signature: raw.trim(), exported: true });
        continue;
      }
      if ((m = /^\s*(?:static\s+|inline\s+|extern\s+|const\s+|unsigned\s+|signed\s+|long\s+|short\s+)*[A-Za-z_][\w:<>,*&\s]*?\b([A-Za-z_]\w*)\s*\([^;{}]*\)\s*(?:const\s*)?\{/.exec(line))) {
        const name = m[1]!;
        if (!CONTROL.has(name)) {
          const owner = containers.length ? containers[containers.length - 1] : undefined;
          out.push({ name, kind: 'function', startLine: i + 1, endLine: braceEnd(maskedLines, i), chain: owner?.name ?? '', signature: raw.trim(), exported: true });
        }
      }
    }
  }
  return out;
}

function cssSymbols(rawLines: string[], maskedLines: string[]): Draft[] {
  const out: Draft[] = [];
  const media: Array<{ name: string; end: number }> = [];
  for (let i = 0; i < maskedLines.length; i++) {
    const line = maskedLines[i]!;
    const raw = rawLines[i] ?? '';
    while (media.length && i + 1 > media[media.length - 1]!.end) media.pop();
    const trimmed = line.trim();
    if (!trimmed.endsWith('{')) continue;
    const head = trimmed.slice(0, -1).trim();
    if (!head) continue;
    const end = braceEnd(maskedLines, i);
    const m = /^@media\s*(.*)$/i.exec(head);
    if (m) {
      const name = `@media ${m[1]!.trim()}`;
      out.push({ name, kind: 'media', startLine: i + 1, endLine: end, chain: media.map((x) => x.name).join(' > '), signature: raw.trim(), exported: true });
      media.push({ name, end });
    } else if (!head.includes(':') || head.startsWith('&') || head.startsWith('.') || head.startsWith('#')) {
      const chain = [...media.map((x) => x.name), head].join(' > ');
      out.push({ name: head.replace(/\s+/g, ' ').slice(0, 60), kind: 'rule', startLine: i + 1, endLine: end, chain, signature: raw.trim(), exported: true });
    }
  }
  return out;
}

function htmlSymbols(rawLines: string[]): Draft[] {
  const out: Draft[] = [];
  const src = rawLines.join('\n');
  const nl: number[] = [];
  for (let i = 0; i < src.length; i++) if (src.charCodeAt(i) === 10) nl.push(i);
  const lineAt = (offset: number): number => {
    let lo = 0;
    let hi = nl.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (nl[mid]! < offset) lo = mid + 1;
      else hi = mid;
    }
    return lo + 1;
  };
  // ids on elements
  const tagRe = /<([a-zA-Z][\w-]*)\b[^>]*\bid\s*=\s*["']([^"']+)["'][^>]*>/g;
  for (const m of src.matchAll(tagRe)) {
    const line = lineAt(m.index ?? 0);
    out.push({ name: m[2]!, kind: 'element', startLine: line, endLine: line, chain: m[1]!.toLowerCase(), signature: m[0].trim().slice(0, 120), exported: true });
  }
  for (const tag of ['script', 'style'] as const) {
    const open = new RegExp(`<${tag}\\b`, 'i').exec(src);
    if (!open) continue;
    const startLine = lineAt(open.index);
    const close = new RegExp(`</${tag}>`, 'i').exec(src.slice(open.index));
    const endLine = close ? lineAt(open.index + close.index + close[0].length) : startLine;
    out.push({ name: tag, kind: tag, startLine, endLine, chain: '', signature: `<${tag}>`, exported: true });
  }
  return out;
}

function markdownSymbols(rawLines: string[]): Draft[] {
  const heads: Array<{ level: number; name: string; line: number; signature: string }> = [];
  for (let i = 0; i < rawLines.length; i++) {
    const m = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(rawLines[i]!);
    if (m) heads.push({ level: m[1]!.length, name: m[2]!.trim(), line: i + 1, signature: rawLines[i]!.trim() });
  }
  let lastNonEmpty = rawLines.length - 1;
  while (lastNonEmpty >= 0 && !rawLines[lastNonEmpty]!.trim()) lastNonEmpty--;
  // Nearest following heading at the same or a higher level, in one right-to-left pass.
  const nextLine = new Array<number>(heads.length);
  const stack: number[] = [];
  for (let h = heads.length - 1; h >= 0; h--) {
    const cur = heads[h]!;
    while (stack.length && heads[stack[stack.length - 1]!]!.level > cur.level) stack.pop();
    nextLine[h] = stack.length ? heads[stack[stack.length - 1]!]!.line : 0;
    stack.push(h);
  }
  const out: Draft[] = [];
  const open: Array<{ level: number; name: string }> = [];
  for (let h = 0; h < heads.length; h++) {
    const cur = heads[h]!;
    while (open.length && open[open.length - 1]!.level >= cur.level) open.pop();
    const chain = open.map((x) => x.name).join(' > ');
    open.push({ level: cur.level, name: cur.name });
    const next = nextLine[h]!;
    const endLine = next ? next - 1 : Math.max(cur.line, lastNonEmpty + 1);
    out.push({ name: cur.name, kind: 'heading', startLine: cur.line, endLine, chain, signature: cur.signature, exported: true });
  }
  return out;
}

function jsonSymbols(rawLines: string[]): Draft[] {
  const out: Draft[] = [];
  // Match each block value to its closing line in one pass over the lines.
  const blockEnd = new Map<number, number>();
  const pending: Array<{ indent: number; line: number }> = [];
  for (let j = 0; j < rawLines.length; j++) {
    const l = rawLines[j]!;
    const closing = /^\s*[}\]]/.test(l);
    const d = indentOf(l);
    if (closing) {
      while (pending.length && pending[pending.length - 1]!.indent >= d) {
        const p = pending.pop()!;
        blockEnd.set(p.line, j + 1);
      }
    }
    const m = /^(\s*)"(?:\\.|[^"\\])*"\s*:\s*([{\[].*)$/.exec(l);
    if (m) pending.push({ indent: indentOf(m[1] ?? ''), line: j });
  }
  const lastLine = rawLines.length;
  const stack: Array<{ indent: number; name: string; end: number }> = [];
  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i]!;
    const m = /^(\s*)"((?:\\.|[^"\\])*)"\s*:\s*(.*)$/.exec(raw);
    const indent = indentOf(raw);
    while (stack.length && stack[stack.length - 1]!.end < i + 1) stack.pop();
    if (!m) continue;
    const name = m[2]!;
    const value = m[3] ?? '';
    const end = value.startsWith('{') || value.startsWith('[') ? blockEnd.get(i) ?? lastLine : i + 1;
    while (stack.length && stack[stack.length - 1]!.indent >= indent) stack.pop();
    const chain = stack.map((s) => s.name).join('.');
    out.push({ name, kind: 'key', startLine: i + 1, endLine: end, chain, signature: raw.trim().slice(0, 100), exported: true });
    if (value.startsWith('{')) stack.push({ indent, name, end });
  }
  return out;
}

export interface SymbolMap {
  symbols: SymbolInfo[];
  frequencies: Map<string, number>;
  masked: string;
  rawLines: string[];
  maskedLines: string[];
  unterminated: boolean;
  openKind?: string;
}

export interface SymbolMapPrep {
  mask: MaskResult;
  rawLines?: string[];
  maskedLines?: string[];
}

/** Detect nested symbols and whole-file token frequencies. Heuristic: never a syntax tree. */
export function buildSymbolMap(src: string, lang?: string, prep?: SymbolMapPrep): SymbolMap {
  const language = lang ?? 'text';
  const mask = prep?.mask ?? maskSource(src, language);
  const rawLines = prep?.rawLines ?? src.replace(/\r\n?/g, '\n').split('\n');
  const maskedLines = prep?.maskedLines ?? mask.masked.replace(/\r\n?/g, '\n').split('\n');
  let drafts: Draft[] = [];
  if (language === 'typescript' || language === 'javascript') drafts = jsSymbols(rawLines, maskedLines);
  else if (language === 'python') drafts = pythonSymbols(rawLines, maskedLines);
  else if (language === 'rust') drafts = braceLangSymbols(rawLines, maskedLines, 'rust');
  else if (language === 'go') drafts = braceLangSymbols(rawLines, maskedLines, 'go');
  else if (language === 'c' || language === 'cpp') drafts = braceLangSymbols(rawLines, maskedLines, 'c');
  else if (language === 'css') drafts = cssSymbols(rawLines, maskedLines);
  else if (language === 'html') drafts = htmlSymbols(rawLines);
  else if (language === 'markdown') drafts = markdownSymbols(rawLines);
  else if (language === 'json') drafts = jsonSymbols(rawLines);
  const freq = frequencies(mask.masked);
  const symbols: SymbolInfo[] = drafts
    .filter((d) => d.name && d.startLine > 0)
    .map((d) => ({
      name: d.name,
      kind: d.kind,
      startLine: d.startLine,
      endLine: Math.max(d.startLine, Math.min(rawLines.length, d.endLine)),
      chain: d.chain,
      signature: d.signature.slice(0, 140),
      exported: d.exported,
      refs: freq.get(d.name) ?? 0,
    }))
    .sort((a, b) => a.startLine - b.startLine || a.name.localeCompare(b.name));
  return {
    symbols,
    frequencies: freq,
    masked: mask.masked,
    rawLines,
    maskedLines,
    unterminated: mask.unterminated,
    ...(mask.openKind ? { openKind: mask.openKind } : {}),
  };
}

export function displaySymbol(s: { chain: string; name: string }): string {
  return s.chain ? `${s.chain} > ${s.name}` : s.name;
}

function bodyLines(rawLines: string[], s: SymbolInfo): string[] {
  return rawLines.slice(Math.max(0, s.startLine - 1), Math.min(rawLines.length, s.endLine));
}

function bodyKey(rawLines: string[], s: SymbolInfo): string {
  return bodyLines(rawLines, s).map((l) => l.trim()).join('\n');
}

/** Compare symbol tables of two versions of a file: added, removed, renamed, signature, body. */
export function compareSymbols(oldMap: SymbolMap, newMap: SymbolMap): SymbolChange[] {
  const keyOf = (s: SymbolInfo): string => `${s.chain}::${s.name}`;
  const oldBy = new Map(oldMap.symbols.map((s) => [keyOf(s), s]));
  const newBy = new Map(newMap.symbols.map((s) => [keyOf(s), s]));
  const changes: SymbolChange[] = [];
  const removed = oldMap.symbols.filter((s) => !newBy.has(keyOf(s)));
  const added = newMap.symbols.filter((s) => !oldBy.has(keyOf(s)));
  const oldTokens = new Map<SymbolInfo, string[]>();
  const newTokens = new Map<SymbolInfo, string[]>();
  const tokensOf = (map: Map<SymbolInfo, string[]>, lines: string[], s: SymbolInfo): string[] => {
    let t = map.get(s);
    if (!t) {
      t = tokens(bodyKey(lines, s));
      map.set(s, t);
    }
    return t;
  };
  const consumed = new Set<SymbolInfo>();
  for (const n of added) {
    const nTokens = tokensOf(newTokens, newMap.rawLines, n);
    let best: SymbolInfo | undefined;
    let bestScore = 0.8;
    for (const o of removed) {
      if (consumed.has(o) || o.kind !== n.kind) continue;
      const score = similarity(tokensOf(oldTokens, oldMap.rawLines, o), nTokens);
      if (score >= bestScore) {
        best = o;
        bestScore = score;
      }
    }
    if (best) {
      consumed.add(best);
      changes.push({ name: n.name, kind: 'renamed', from: best.name, detail: `renamed from ${best.name}` });
    } else {
      changes.push({ name: n.name, kind: 'added', detail: `added ${displaySymbol(n)}` });
    }
  }
  for (const o of removed) {
    if (!consumed.has(o)) changes.push({ name: o.name, kind: 'removed', detail: `removed ${displaySymbol(o)}` });
  }
  for (const [key, n] of newBy) {
    const o = oldBy.get(key);
    if (!o) continue;
    if (o.signature.replace(/\s+/g, ' ').trim() !== n.signature.replace(/\s+/g, ' ').trim()) {
      changes.push({ name: n.name, kind: 'signature', detail: `signature of ${displaySymbol(n)} changed` });
    } else if (bodyKey(oldMap.rawLines, o) !== bodyKey(newMap.rawLines, n)) {
      changes.push({ name: n.name, kind: 'body', detail: `body of ${displaySymbol(n)} changed` });
    }
  }
  return changes;
}

export function changedSymbolNames(changes: SymbolChange[]): Set<string> {
  const out = new Set<string>();
  for (const c of changes) if (c.kind !== 'removed') out.add(c.name);
  return out;
}

/** Formatting-only change: identical token streams (not meaningful for Python or YAML indentation). */
export function rawTokens(text: string): string[] {
  return text.match(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|[\p{L}\p{N}_$]+|[^\s]/gu) ?? [];
}

export function formattingOnly(oldText: string, newText: string, lang: string): boolean {
  if (lang === 'python' || lang === 'yaml' || lang === 'markdown' || lang === 'text') return false;
  const a = rawTokens(oldText);
  const b = rawTokens(newText);
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function commentsOnly(oldMasked: string, newMasked: string): boolean {
  const norm = (s: string): string => s.replace(/\s+/g, ' ').trim();
  return norm(oldMasked) === norm(newMasked);
}

const IMPORT_LINE =
  /^\s*(?:import\b|from\s+\S+\s+import\b|export\s+(?:type\s+)?(?:\*|\{[^}]*\})\s+from\b|const\s+\S+\s*=\s*require\(|let\s+\S+\s*=\s*require\(|require\(|#include\b|use\s+[\w:]+|package\s+[\w.]+|using\s+[\w.:]+)/;

export function importsOnly(ops: Array<{ type: string; text: string }>): boolean {
  let seen = false;
  for (const op of ops) {
    if (op.type === 'equal') continue;
    const t = op.text.trim();
    if (!t) continue;
    seen = true;
    if (!IMPORT_LINE.test(t)) return false;
  }
  return seen;
}

/** Find text matches of the given symbol names across reference files. */
export function findImpacted(
  targets: Array<{ symbol: string; note: string }>,
  files: Array<{ path: string; text: string }>,
  capPerSymbol = 20,
): { callers: Array<{ symbol: string; path: string; line: number; note: string }>; more: Record<string, number> } {
  const callers: Array<{ symbol: string; path: string; line: number; note: string }> = [];
  const more: Record<string, number> = {};
  if (!targets.length) return { callers, more };
  const patterns = targets.map((t) => ({ ...t, re: new RegExp(`(?<![\\p{L}\\p{N}_$])${t.symbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_$])`, 'u') }));
  const counts = new Map<string, number>();
  for (const file of files) {
    const masked = maskSource(file.text, languageOf(file.path)).masked.replace(/\r\n?/g, '\n');
    const lines = masked.split('\n');
    for (const target of patterns) {
      if ((more[target.symbol] ?? 0) > 0) continue;
      let count = counts.get(target.symbol) ?? 0;
      for (let i = 0; i < lines.length; i++) {
        if (!target.re.test(lines[i]!)) continue;
        if (count >= capPerSymbol) {
          more[target.symbol] = (more[target.symbol] ?? 0) + 1;
          continue;
        }
        callers.push({ symbol: target.symbol, path: file.path, line: i + 1, note: target.note });
        count++;
      }
      counts.set(target.symbol, count);
    }
  }
  return { callers, more };
}
