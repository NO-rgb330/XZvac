/** Lightweight deterministic source parsing used by the richer context and commit engine. */
import type {
  CallSite,
  CommentFact,
  ComplexityFact,
  EnvFact,
  ExportSpec,
  FeatureFlagFact,
  ImportBinding,
  ImportSpec,
  RouteFact,
  SourceFeature,
  SourceModel,
  StringLiteral,
} from './model';
import { detectLanguage, stripQuotes, packageNameFromPath } from './heuristics';
import { maskSource } from './mask';
import { buildSymbolMap, displaySymbol } from './symbols';

const CONTROL_NAMES = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'with', 'else', 'do', 'try', 'typeof', 'new',
  'import', 'export', 'constructor', 'await', 'yield', 'case', 'default', 'throw', 'delete', 'void', 'in', 'of',
  'instanceof', 'super', 'this', 'class', 'extends', 'implements', 'interface', 'type', 'enum', 'namespace', 'declare',
  'def', 'lambda', 'elif', 'except', 'finally', 'with', 'as', 'assert', 'raise', 'from', 'pass', 'global', 'nonlocal',
  'fn', 'let', 'mut', 'const', 'static', 'struct', 'trait', 'impl', 'match', 'loop', 'unsafe', 'extern', 'crate', 'mod',
  'pub', 'use', 'where', 'unsafe', 'sizeof', 'typedef', 'sizeof', 'go', 'defer', 'select', 'range', 'chan', 'func',
  'var', 'package', 'map', 'begin', 'rescue', 'ensure', 'end', 'module', 'require', 'require_relative', 'unless', 'until',
  'and', 'or', 'not', 'print', 'println', 'sizeof', 'alignof', 'typeof', 'defined', 'null', 'true', 'false', 'None',
  'True', 'False', 'nil', 'undefined', 'NaN', 'Infinity',
]);

const SPLIT_IDENT = /[A-Za-z_$][\w$]*/g;

function lineCountAt(src: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < src.length; i++) if (src.charCodeAt(i) === 10) line++;
  return line;
}

function splitLines(text: string): string[] {
  return text.replace(/\r\n?/g, '\n').split('\n');
}

function uniq<T>(items: T[]): T[] {
  return [...new Set(items)];
}

function parseNamedList(list: string, kind: 'named'): ImportBinding[] {
  const out: ImportBinding[] = [];
  for (const raw of list.split(',')) {
    let part = raw.trim();
    if (!part) continue;
    let typeOnly = false;
    if (/^type\s+/.test(part)) {
      typeOnly = true;
      part = part.replace(/^type\s+/, '').trim();
    }
    const m = /^([\w$]+)(?:\s+as\s+([\w$]+))?$/.exec(part);
    if (!m) continue;
    out.push({ imported: m[1]!, local: m[2] ?? m[1]!, kind, typeOnly });
  }
  return out;
}

export function parseImportLine(line: string, lineNo: number, lang: string, prevState?: { inImportBlock: boolean; goBlockParens: number }): ImportSpec[] {
  const out: ImportSpec[] = [];
  const raw = line.trim();
  if (!raw || raw.startsWith('//') || raw.startsWith('#') && lang !== 'python' && lang !== 'ruby') return out;
  if (lang === 'typescript' || lang === 'javascript' || lang === 'vue' || lang === 'svelte') {
    if (/^\s*import\s+['"]/.test(line)) {
      const m = /import\s+['"]([^'"]+)['"]/.exec(line);
      if (m) out.push({ source: m[1]!, specifiers: [{ imported: '*', local: '', kind: 'side-effect', typeOnly: false }], line: lineNo, dynamic: false, require: false, typeOnly: false, sideEffect: true, raw });
      return out;
    }
    if (/^\s*import\s+type\b/.test(line) || /^\s*import\b/.test(line)) {
      const fromM = /from\s+['"]([^'"]+)['"]/.exec(line);
      if (fromM) {
        const clause = line.slice(line.indexOf('import') + 6, fromM.index).trim();
        const typeOnly = /^type\b/.test(clause) || /^\s*import\s+type\b/.test(line);
        const body = clause.replace(/^type\s+/, '').trim();
        const specs: ImportBinding[] = [];
        const ns = /\*\s+as\s+([\w$]+)/.exec(body);
        if (ns) specs.push({ imported: '*', local: ns[1]!, kind: 'namespace', typeOnly });
        const namedM = /\{([\s\S]*)\}/.exec(body);
        if (namedM) specs.push(...parseNamedList(namedM[1]!, 'named').map((b) => ({ ...b, typeOnly: b.typeOnly || typeOnly })));
        const head = body.replace(/\{[^}]*\}/, '').replace(/\*\s+as\s+[\w$]+/, '').replace(/,/g, '').trim();
        if (head && /^[\w$]+$/.test(head)) specs.push({ imported: 'default', local: head, kind: 'default', typeOnly });
        if (!specs.length) specs.push({ imported: '*', local: '', kind: 'side-effect', typeOnly: false });
        out.push({ source: fromM[1]!, specifiers: specs, line: lineNo, dynamic: false, require: false, typeOnly, sideEffect: false, raw });
        return out;
      }
    }
    if (/\brequire\s*\(\s*['"][^'"]+['"]\s*\)/.test(line)) {
      const m = /(?:const|let|var)?\s*([\w${}[\],\s:]+)?=?\s*require\s*\(\s*['"]([^'"]+)['"]\s*\)/.exec(line);
      if (m) {
        const lhs = (m[1] ?? '').trim();
        let specs: ImportBinding[] = [];
        if (lhs.startsWith('{')) {
          specs = parseNamedList(lhs.replace(/[{}]/g, ''), 'named');
        } else if (/^[\w$]+$/.test(lhs)) {
          specs = [{ imported: 'default', local: lhs, kind: 'default', typeOnly: false }];
        }
        out.push({ source: m[2]!, specifiers: specs, line: lineNo, dynamic: false, require: true, typeOnly: false, sideEffect: specs.length === 0, raw });
      }
    }
    for (const m of line.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      out.push({ source: m[1]!, specifiers: [{ imported: '*', local: '', kind: 'namespace', typeOnly: false }], line: lineNo, dynamic: true, require: false, typeOnly: false, sideEffect: false, raw });
    }
    for (const m of line.matchAll(/\bexport\s+(?:type\s+)?(?:\*|\{[^}]*\})\s+from\s+['"]([^'"]+)['"]/g)) {
      out.push({ source: m[1]!, specifiers: [], line: lineNo, dynamic: false, require: false, typeOnly: /\bexport\s+type\b/.test(m[0]), sideEffect: false, raw });
    }
    return out;
  }
  if (lang === 'python') {
    const m = /^\s*from\s+([.\w]+)\s+import\s+(.+)$/.exec(line);
    if (m) {
      const specs: ImportBinding[] = [];
      for (const rawPart of m[2]!.replace(/[()]/g, '').split(',')) {
        const part = rawPart.trim();
        if (!part) continue;
        const nm = /^([\w*]+)(?:\s+as\s+([\w]+))?$/.exec(part);
        if (nm) specs.push({ imported: nm[1]!, local: nm[2] ?? nm[1]!, kind: nm[1] === '*' ? 'namespace' : 'named', typeOnly: false });
      }
      out.push({ source: m[1]!, specifiers: specs, line: lineNo, dynamic: false, require: false, typeOnly: false, sideEffect: false, raw });
      return out;
    }
    const im = /^\s*import\s+(.+)$/.exec(line);
    if (im) {
      for (const rawPart of im[1]!.split(',')) {
        const part = rawPart.trim();
        const nm = /^([\w.]+)(?:\s+as\s+([\w]+))?$/.exec(part);
        if (nm) out.push({ source: nm[1]!, specifiers: [{ imported: nm[2] ?? nm[1]!, local: nm[2] ?? nm[1]!.split('.').pop()!, kind: 'module', typeOnly: false }], line: lineNo, dynamic: false, require: false, typeOnly: false, sideEffect: false, raw });
      }
    }
    return out;
  }
  if (lang === 'rust') {
    const m = /^\s*(?:pub(?:\([^)]*\))?\s+)?use\s+([^;]+);/.exec(line);
    if (m) {
      const path = m[1]!.trim();
      const brace = /\{([^}]*)\}/.exec(path);
      const base = path.replace(/\{.*$/, '').replace(/::\s*$/, '');
      const specs: ImportBinding[] = [];
      if (brace) {
        for (const part of brace[1]!.split(',')) {
          const p = part.trim().replace(/^self$/, '');
          if (!p) continue;
          const nm = /^([\w]+)(?:\s+as\s+([\w]+))?$/.exec(p);
          if (nm) specs.push({ imported: nm[1]!, local: nm[2] ?? nm[1]!, kind: 'named', typeOnly: false });
        }
      } else {
        const leaf = path.split('::').pop() ?? path;
        specs.push({ imported: leaf, local: leaf, kind: '*', typeOnly: false } as unknown as ImportBinding);
      }
      out.push({ source: base, specifiers: specs, line: lineNo, dynamic: false, require: false, typeOnly: false, sideEffect: false, raw });
    }
    const ex = /^\s*extern\s+crate\s+([\w]+)/.exec(line);
    if (ex) out.push({ source: ex[1]!, specifiers: [], line: lineNo, dynamic: false, require: false, typeOnly: false, sideEffect: false, raw });
    return out;
  }
  if (lang === 'go') {
    const single = /^\s*import\s+(?:([\w.]+)\s+)?["`]([^"`]+)["`]/.exec(line);
    if (single) {
      out.push({ source: single[2]!, specifiers: [{ imported: '*', local: single[1] ?? single[2]!.split('/').pop()!, kind: 'module', typeOnly: false }], line: lineNo, dynamic: false, require: false, typeOnly: false, sideEffect: false, raw });
      return out;
    }
    if (/^\s*import\s*\(/.test(line)) {
      if (prevState) prevState.goBlockParens = 1;
      return out;
    }
    if (prevState && prevState.goBlockParens > 0) {
      if (/^\s*\)/.test(line)) {
        prevState.goBlockParens = 0;
        return out;
      }
      const inBlock = /^\s*(?:([\w.]+)\s+)?["`]([^"`]+)["`]/.exec(line);
      if (inBlock) out.push({ source: inBlock[2]!, specifiers: [{ imported: '*', local: inBlock[1] ?? inBlock[2]!.split('/').pop()!, kind: 'module', typeOnly: false }], line: lineNo, dynamic: false, require: false, typeOnly: false, sideEffect: false, raw });
    }
    return out;
  }
  if (lang === 'c' || lang === 'cpp' || lang === 'csharp') {
    const m = /^\s*#\s*include\s*([<"])([^>"]+)[>"]/.exec(line);
    if (m) out.push({ source: m[2]!, specifiers: [], line: lineNo, dynamic: false, require: false, typeOnly: false, sideEffect: true, raw });
    return out;
  }
  if (lang === 'ruby') {
    const m = /^\s*require(?:_relative)?\s*\(?\s*['"]([^'"]+)['"]/.exec(line);
    if (m) out.push({ source: m[1]!, specifiers: [], line: lineNo, dynamic: false, require: /require_relative/.test(line), typeOnly: false, sideEffect: true, raw });
    return out;
  }
  if (lang === 'css') {
    const m = /@import\s+(?:url\()?['"]([^'"]+)['"]/.exec(line);
    if (m) out.push({ source: m[1]!, specifiers: [], line: lineNo, dynamic: false, require: false, typeOnly: false, sideEffect: true, raw });
    return out;
  }
  if (lang === 'html') {
    for (const m of line.matchAll(/<script[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)) out.push({ source: m[1]!, specifiers: [], line: lineNo, dynamic: false, require: false, typeOnly: false, sideEffect: true, raw });
    for (const m of line.matchAll(/<link[^>]*\bhref\s*=\s*["']([^"']+)["']/gi)) out.push({ source: m[1]!, specifiers: [], line: lineNo, dynamic: false, require: false, typeOnly: false, sideEffect: true, raw });
    return out;
  }
  return out;
}

function parseJsExports(line: string, lineNo: number, raw: string): ExportSpec[] {
  const out: ExportSpec[] = [];
  if (!/^\s*export\b/.test(line) && !/^\s*module\.exports\b/.test(line) && !/^\s*exports\.[\w$]+\s*=/.test(line)) return out;
  if (/^\s*export\s+default\b/.test(line)) {
    const m = /export\s+default\s+(?:(?:async\s+)?function\s*\*?\s*([\w$]+)|class\s+([\w$]+)|([\w$]+))?/.exec(line);
    out.push({ name: m?.[1] ?? m?.[2] ?? m?.[3] ?? 'default', local: m?.[1] ?? m?.[2] ?? m?.[3] ?? 'default', kind: 'default', line: lineNo, typeOnly: false, signature: raw.trim().slice(0, 140) });
    return out;
  }
  const decl = /^\s*export\s+(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:const\s+|let\s+|var\s+|function\s*\*?\s*|class\s+|interface\s+|type\s+|enum\s+|namespace\s+)([\w$]+)/.exec(line);
  if (decl) {
    const kind = /\binterface\b|\btype\b/.test(line) ? 'type' : /\bclass\b/.test(line) ? 'default' : 'value';
    out.push({ name: decl[1]!, local: decl[1]!, kind: kind === 'default' ? 'value' : kind, line: lineNo, typeOnly: /\binterface\b|\btype\b/.test(line), signature: raw.trim().slice(0, 140) });
    return out;
  }
  const list = /^\s*export\s+(?:type\s+)?\{([^}]*)\}(?:\s+from\s+['"]([^'"]+)['"])?/.exec(line);
  if (list) {
    const typeOnly = /^\s*export\s+type\b/.test(line);
    for (const part of list[1]!.split(',')) {
      const t = part.trim();
      if (!t) continue;
      const m = /^(?:type\s+)?([\w$]+)(?:\s+as\s+([\w$]+))?$/.exec(t);
      if (!m) continue;
      out.push({
        name: m[2] ?? m[1]!,
        local: m[1]!,
        kind: list[2] ? 're-export' : 'value',
        line: lineNo,
        typeOnly: typeOnly || /^type\s+/.test(t),
        ...(list[2] ? { from: list[2] } : {}),
        signature: raw.trim().slice(0, 140),
      });
    }
    return out;
  }
  const star = /^\s*export\s+(?:type\s+)?\*\s*(?:as\s+([\w$]+)\s*)?from\s+['"]([^'"]+)['"]/.exec(line);
  if (star) out.push({ name: star[1] ?? '*', local: '*', kind: 'namespace', line: lineNo, typeOnly: /^\s*export\s+type\b/.test(line), from: star[2]!, signature: raw.trim().slice(0, 140) });
  const cjs = /^\s*(?:module\.)?exports(?:\.([\w$]+))?\s*=/.exec(line);
  if (cjs) out.push({ name: cjs[1] ?? 'default', local: cjs[1] ?? 'default', kind: cjs[1] ? 'value' : 'default', line: lineNo, typeOnly: false, signature: raw.trim().slice(0, 140) });
  return out;
}

function parseExports(lines: string[], masked: string[], lang: string): ExportSpec[] {
  const out: ExportSpec[] = [];
  if (lang === 'typescript' || lang === 'javascript' || lang === 'vue' || lang === 'svelte') {
    for (let i = 0; i < lines.length; i++) out.push(...parseJsExports(lines[i]!, i + 1, lines[i]!));
    return out;
  }
  if (lang === 'python') {
    for (let i = 0; i < lines.length; i++) {
      const line = masked[i]!;
      const m = /^(?:async\s+)?(?:def|class)\s+([A-Za-z_]\w*)/.exec(line);
      if (m && !m[1]!.startsWith('_')) out.push({ name: m[1]!, local: m[1]!, kind: 'value', line: i + 1, typeOnly: false, signature: lines[i]!.trim().slice(0, 140) });
    }
    const joined = lines.join('\n');
    const all = /__all__\s*=\s*\[([^\]]*)\]/m.exec(joined);
    if (all) {
      const names = [...all[1]!.matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]!);
      if (names.length) {
        const line = lineCountAt(joined, all.index);
        return names.map((name) => ({ name, local: name, kind: 're-export' as const, line, typeOnly: false }));
      }
    }
    return out;
  }
  if (lang === 'rust') {
    for (let i = 0; i < lines.length; i++) {
      const line = masked[i]!;
      const m = /^\s*pub(?:\([^)]*\))?\s+(?:async\s+|unsafe\s+|const\s+|extern\s+"[^"]+"\s+)*(fn|struct|enum|trait|type|const|static|mod|use)\s+([A-Za-z_]\w*)/.exec(line);
      if (m) out.push({ name: m[2]!, local: m[2]!, kind: m[1] === 'type' ? 'type' : 'value', line: i + 1, typeOnly: m[1] === 'type', signature: lines[i]!.trim().slice(0, 140) });
    }
    return out;
  }
  if (lang === 'go') {
    for (let i = 0; i < lines.length; i++) {
      const line = masked[i]!;
      const fn = /^\s*func\s+(?:\([^)]*\)\s*)?([A-Z]\w*)\s*\(/.exec(line);
      if (fn) out.push({ name: fn[1]!, local: fn[1]!, kind: 'value', line: i + 1, typeOnly: false, signature: lines[i]!.trim().slice(0, 140) });
      const ty = /^\s*type\s+([A-Z]\w*)\s+(struct|interface|\w+)/.exec(line);
      if (ty) out.push({ name: ty[1]!, local: ty[1]!, kind: 'type', line: i + 1, typeOnly: ty[2] === 'interface', signature: lines[i]!.trim().slice(0, 140) });
      const vc = /^\s*(?:var|const)\s+([A-Z]\w*)/.exec(line);
      if (vc) out.push({ name: vc[1]!, local: vc[1]!, kind: 'value', line: i + 1, typeOnly: false, signature: lines[i]!.trim().slice(0, 140) });
    }
    return out;
  }
  if (lang === 'c' || lang === 'cpp') {
    for (let i = 0; i < lines.length; i++) {
      const line = masked[i]!;
      if (/^\s*static\b/.test(line) || /^\s*#/.test(line)) continue;
      const st = /^\s*(?:typedef\s+)?(struct|class|enum)\s+([A-Za-z_]\w*)/.exec(line);
      if (st) out.push({ name: st[2]!, local: st[2]!, kind: 'type', line: i + 1, typeOnly: true, signature: lines[i]!.trim().slice(0, 140) });
      const fn = /^\s*(?:[A-Za-z_][\w:<>,*&\s]+?)\b([A-Za-z_]\w*)\s*\([^;{}]*\)\s*(?:const\s*)?(?::[^{]+)?\{/.exec(line);
      if (fn && !CONTROL_NAMES.has(fn[1]!) && !/^\s*(?:if|for|while|switch|catch)\b/.test(line)) {
        out.push({ name: fn[1]!, local: fn[1]!, kind: 'value', line: i + 1, typeOnly: false, signature: lines[i]!.trim().slice(0, 140) });
      }
    }
    return out;
  }
  if (lang === 'ruby') {
    for (let i = 0; i < lines.length; i++) {
      const line = masked[i]!;
      const m = /^\s*(?:def\s+(?:self\.)?|class\s+|module\s+)([A-Za-z_]\w*[!?=]?)/.exec(line);
      if (m && !m[1]!.startsWith('_')) out.push({ name: m[1]!, local: m[1]!, kind: /^\s*class|^\s*module/.test(line) ? 'type' : 'value', line: i + 1, typeOnly: false, signature: lines[i]!.trim().slice(0, 140) });
      const c = /^\s*([A-Z][A-Z0-9_]+)\s*=/.exec(line);
      if (c) out.push({ name: c[1]!, local: c[1]!, kind: 'value', line: i + 1, typeOnly: false, signature: lines[i]!.trim().slice(0, 140) });
    }
    return out;
  }
  return out;
}

function parseCalls(lines: string[], masked: string[], lang: string, symbols: SourceModel['symbols']): CallSite[] {
  const out: CallSite[] = [];
  const limit = Math.min(lines.length, 20000);
  let symIdx = 0;
  for (let i = 0; i < limit; i++) {
    const line = masked[i]!;
    const raw = lines[i]!;
    if (!line.trim()) continue;
    while (symIdx + 1 < symbols.length && symbols[symIdx + 1]!.startLine <= i + 1) symIdx++;
    const current = symbols[symIdx];
    const inSymbol = current && current.startLine <= i + 1 && current.endLine >= i + 1 ? displaySymbol(current) : undefined;
    for (const m of line.matchAll(/([A-Za-z_$][\w$]*)\s*\(/g)) {
      const name = m[1]!;
      const at = m.index ?? 0;
      if (CONTROL_NAMES.has(name)) continue;
      const before = line.slice(Math.max(0, at - 28), at);
      if (/\b(?:function|def|fn|func|class|struct|interface|type|new|enum|import)\s*$/.test(before)) continue;
      if (/\b(?:if|for|while|switch|catch|elseif|elif|with|match|return\s+typeof)\s*$/.test(before)) continue;
      const recvM = /([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\.$/.exec(before);
      const receiver = recvM ? recvM[1] : undefined;
      const col = at - (receiver ? receiver.length + 1 : 0) + 1;
      const open = at + m[0].length;
      const close = line.indexOf(')', open);
      const snippet = close >= 0 ? line.slice(open, close) : line.slice(open, Math.min(line.length, open + 200));
      if (snippet.includes(';') || snippet.includes('=>') || /^\s*$/.test(snippet) && !close) continue;
      const args = snippet.trim() ? snippet.split(',').length : 0;
      const pre = line.slice(Math.max(0, at - 40), at);
      const awaited = /\bawait\s+$/.test(pre) || (receiver !== undefined && /\bawait\s+[\w$.]+\s*\.$/.test(pre));
      const chain = /\)\s*\.\s*$/.test(line.slice(0, m.index ?? 0).trimEnd()) || /\.\w+\s*\([^)]*\)\s*\.$/.test(before);
      const assign = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:await\s+)?(?:[\w$.]+\.)?$/.exec(line.slice(0, m.index ?? 0));
      out.push({
        name,
        ...(receiver ? { receiver } : {}),
        line: i + 1,
        column: Math.max(1, col),
        args,
        awaited,
        chained: chain,
        ...(assign ? { assignedTo: assign[1]! } : {}),
        ...(inSymbol ? { inSymbol } : {}),
      });
      if (out.length >= 6000) return out;
    }
    void raw;
    void lang;
  }
  return out;
}

function parseStrings(lines: string[], masked: string[], lang: string): StringLiteral[] {
  const out: StringLiteral[] = [];
  const limit = Math.min(lines.length, 20000);
  for (let i = 0; i < limit; i++) {
    const raw = lines[i]!;
    if (lang === 'css' || lang === 'html' || lang === 'markdown' || lang === 'text') {
      // still collect quoted values in markup for route/env hints
    }
    const assignM = /(?:const|let|var|=|:|\(|,)\s*([A-Za-z_$][\w$]*)?\s*$/.exec(raw.slice(0, Math.max(0, raw.search(/['"`]/)))) ;
    const lineMask = masked[i]!;
    let idx = 0;
    while (idx < raw.length) {
      const ch = raw[idx]!;
      if (ch !== '"' && ch !== "'" && ch !== '`') {
        idx++;
        continue;
      }
      if (idx > 0 && raw[idx - 1] === '\\') {
        idx++;
        continue;
      }
      // Skip quotes that the masker left untouched (they are probably comments in text/CSS selectors).
      if (lineMask[idx] !== ' ') {
        idx++;
        continue;
      }
      let j = idx + 1;
      let closed = false;
      let value = '';
      while (j < raw.length) {
        const c = raw[j]!;
        if (c === '\\') {
          value += raw[j + 1] ?? '';
          j += 2;
          continue;
        }
        if (c === ch) {
          closed = true;
          break;
        }
        value += c;
        j++;
      }
      if (closed && value.length >= 0) {
        const prefix = raw.slice(Math.max(0, idx - 48), idx);
        const am = /([A-Za-z_$][\w$]*)\s*(?::[^=]+)?\s*[:=]\s*$/.exec(prefix);
        out.push({
          value,
          line: i + 1,
          quote: ch,
          template: ch === '`' && /\$\{/.test(value),
          ...(am ? { assignedTo: am[1]! } : {}),
        });
      }
      idx = closed ? j + 1 : raw.length;
      if (out.length >= 4000) return out;
    }
    void assignM;
  }
  return out;
}

function parseComments(lines: string[], lang: string): CommentFact[] {
  const out: CommentFact[] = [];
  const markerRe = /\b(TODO|FIXME|HACK|XXX|NOTE|SAFETY)\b[: -]*(.*)$/;
  const cStyle = ['typescript', 'javascript', 'rust', 'go', 'c', 'cpp', 'java', 'csharp', 'php', 'css', 'scss', 'kotlin', 'swift', 'vue', 'svelte', 'astro'].includes(lang);
  const hashStyle = ['python', 'ruby', 'shell', 'yaml', 'toml'].includes(lang);
  const dashStyle = ['sql', 'lua'].includes(lang);
  const htmlStyle = ['html', 'xml', 'markdown'].includes(lang);
  let inBlock = false;
  let blockStart = 0;
  let blockLines: string[] = [];
  let blockDoc = false;
  for (let i = 0; i < lines.length && i < 20000; i++) {
    const line = lines[i]!;
    if (inBlock) {
      const end = line.indexOf('*/');
      if (end >= 0) {
        blockLines.push(line.slice(0, end));
        const text = blockLines.join('\n').replace(/^\s*\*\s?/gm, '').trim();
        if (text) {
          const marker = markerRe.exec(text);
          out.push({ kind: blockDoc ? 'doc' : 'block', text, line: blockStart, ...(marker && marker[1] ? { marker: marker[1] as NonNullable<CommentFact['marker']> } : {}) });
        }
        inBlock = false;
        blockLines = [];
        continue;
      }
      blockLines.push(line);
      continue;
    }
    const t = line.trim();
    if (!t) continue;
    if (cStyle) {
      const start = line.indexOf('/*');
      if (start >= 0) {
        const rest = line.slice(start + 2);
        const end = rest.indexOf('*/');
        if (end >= 0) {
          const text = rest.slice(0, end).trim();
          if (text) {
            const marker = markerRe.exec(text);
            out.push({ kind: t.startsWith('/**') ? 'doc' : 'block', text, line: i + 1, ...(marker && marker[1] ? { marker: marker[1] as NonNullable<CommentFact['marker']> } : {}) });
          }
        } else {
          inBlock = true;
          blockStart = i + 1;
          blockLines = [rest];
          blockDoc = t.startsWith('/**');
        }
        continue;
      }
      const m = /^\s*\/\/(.*)$/.exec(line);
      if (m) {
        const text = m[1]!.trim();
        if (!text) continue;
        const marker = markerRe.exec(text);
        out.push({ kind: 'line', text, line: i + 1, ...(marker && marker[1] ? { marker: marker[1] as NonNullable<CommentFact['marker']> } : {}) });
        if (out.length >= 2000) break;
      }
    } else if (hashStyle) {
      const m = /^\s*#(.*)$/.exec(line);
      if (m) {
        const text = m[1]!.trim();
        if (!text) continue;
        const marker = markerRe.exec(text);
        out.push({ kind: 'line', text, line: i + 1, ...(marker && marker[1] ? { marker: marker[1] as NonNullable<CommentFact['marker']> } : {}) });
        if (out.length >= 2000) break;
      }
    } else if (dashStyle) {
      const m = /^\s*--\s?(.*)$/.exec(line);
      if (m) {
        const text = m[1]!.trim();
        if (!text) continue;
        const marker = markerRe.exec(text);
        out.push({ kind: 'line', text, line: i + 1, ...(marker && marker[1] ? { marker: marker[1] as NonNullable<CommentFact['marker']> } : {}) });
        if (out.length >= 2000) break;
      }
    } else if (htmlStyle) {
      const m = /^\s*<!--(.*?)(?:-->)?\s*$/.exec(line);
      if (m) {
        const text = m[1]!.replace(/-->\s*$/, '').trim();
        if (!text) continue;
        const marker = markerRe.exec(text);
        out.push({ kind: 'line', text, line: i + 1, ...(marker && marker[1] ? { marker: marker[1] as NonNullable<CommentFact['marker']> } : {}) });
        if (out.length >= 2000) break;
      }
    }
  }
  return out;
}

const ROUTE_PATTERNS: Array<{ re: RegExp; make: (m: RegExpExecArray, i: number, line: string) => RouteFact | undefined }> = [
  {
    re: /\b(?:app|router|server|api|bp|blueprint)\.(get|post|put|patch|delete|options|head|all)\s*\(\s*['"`]([^'"`]+)['"`]/i,
    make: (m, i, line) => {
      const handler = handlerAfter(line.slice(m.index + m[0].length));
      return { method: m[1]!.toUpperCase(), path: m[2]!, line: i + 1, ...(handler ? { handler } : {}) };
    },
  },
  {
    re: /@(?:app|router|bp|blueprint)\.(route|get|post|put|patch|delete)\s*\(\s*['"]([^'"]+)['"]/,
    make: (m, i) => ({ method: m[1]!.toLowerCase() === 'route' ? 'ANY' : m[1]!.toUpperCase(), path: m[2]!, line: i + 1, framework: 'python' }),
  },
  {
    re: /\b(?:app|server)\.(get|post|put|patch|delete|use)\s*\(\s*['"`](\/[^'"`]*)['"`]/,
    make: (m, i) => ({ method: m[1]!.toUpperCase(), path: m[2]!, line: i + 1, framework: 'node' }),
  },
  {
    re: /\.route\s*\(\s*['"]([^'"]+)['"]\s*,\s*(?:get|post|put|patch|delete)\s*\(/i,
    make: (m, i) => ({ method: 'ANY', path: m[1]!, line: i + 1, framework: 'rust' }),
  },
  {
    re: /\b(?:http\.HandleFunc|mux\.HandleFunc|app\.(?:GET|POST|PUT|PATCH|DELETE))\s*\(\s*["']([^"']+)["']/,
    make: (m, i) => ({ method: /GET|POST|PUT|PATCH|DELETE/.test(m[0]) ? /(GET|POST|PUT|PATCH|DELETE)/.exec(m[0])![1]! : 'ANY', path: m[1]!, line: i + 1, framework: 'go' }),
  },
  {
    re: /^\s*(get|post|put|patch|delete)\s+['"]([^'"]+)['"]/i,
    make: (m, i) => ({ method: m[1]!.toUpperCase(), path: m[2]!, line: i + 1, framework: 'ruby' }),
  },
];

function handlerAfter(s: string): string | undefined {
  const m = /,\s*([A-Za-z_$][\w$.]*)\s*\)?\s*;?\s*$/.exec(s);
  return m ? m[1] : undefined;
}

function parseRoutes(lines: string[], masked: string[], lang: string): RouteFact[] {
  const out: RouteFact[] = [];
  if (!['typescript', 'javascript', 'python', 'rust', 'go', 'ruby'].includes(lang)) return out;
  for (let i = 0; i < Math.min(lines.length, 20000); i++) {
    const line = lines[i]!;
    const maskedLine = masked[i] ?? '';
    if (!maskedLine.trim()) continue;
    if (!line.includes('/') && !line.includes('@')) continue;
    for (const p of ROUTE_PATTERNS) {
      const m = p.re.exec(line);
      if (!m) continue;
      // The pattern must start in live code, not in a string or comment (blanked in the mask).
      if (!(maskedLine[m.index] ?? ' ').trim()) continue;
      const fact = p.make(m, i, line);
      if (fact && fact.path.startsWith('/')) {
        out.push(fact);
        break;
      }
    }
  }
  return dedupeRoutes(out);
}

function dedupeRoutes(routes: RouteFact[]): RouteFact[] {
  const seen = new Set<string>();
  const out: RouteFact[] = [];
  for (const r of routes) {
    const key = `${r.method} ${r.path} ${r.line}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(r);
    }
  }
  return out;
}

function parseEnv(lines: string[], lang: string): EnvFact[] {
  const out: EnvFact[] = [];
  const seen = new Set<string>();
  const push = (name: string, line: number, access: EnvFact['access']): void => {
    const key = `${name}:${line}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ name, line, access });
  };
  for (let i = 0; i < Math.min(lines.length, 20000); i++) {
    const line = lines[i]!;
    if (!line.includes('env') && !line.includes('ENV') && !line.includes('process.') && !line.includes('getenv')) continue;
    for (const m of line.matchAll(/\bprocess\.env\.([A-Za-z_][\w]*)/g)) push(m[1]!, i + 1, 'read');
    for (const m of line.matchAll(/\bprocess\.env\[\s*['"]([^'"]+)['"]\s*\]/g)) push(m[1]!, i + 1, 'read');
    for (const m of line.matchAll(/\bimport\.meta\.env\.([A-Za-z_][\w]*)/g)) push(m[1]!, i + 1, 'read');
    for (const m of line.matchAll(/\b(?:os\.environ\.get|os\.getenv|os\.environ\[)\s*\(?\s*['"]([^'"]+)['"]/g)) push(m[1]!, i + 1, 'read');
    for (const m of line.matchAll(/\b(?:os\.environ)\[\s*['"]([^'"]+)['"]\s*\]\s*=/g)) push(m[1]!, i + 1, 'write');
    for (const m of line.matchAll(/\b(?:os\.Getenv|env::var|std::env::var)\s*\(\s*"([^"]+)"/g)) push(m[1]!, i + 1, 'read');
    for (const m of line.matchAll(/\bENV\[\s*['"]([^'"]+)['"]\s*\]/g)) push(m[1]!, i + 1, 'read');
    for (const m of line.matchAll(/\$([A-Z][A-Z0-9_]{2,})\b/g)) if (lang === 'shell' || lang === 'yaml' || lang === 'docker') push(m[1]!, i + 1, 'read');
    if (lang === 'ini' || lang === 'docker' || lang === 'yaml') {
      const kv = /^\s*([A-Z][A-Z0-9_]{2,})\s*[:=]/.exec(line);
      if (kv) push(kv[1]!, i + 1, 'config');
    }
  }
  return out.slice(0, 600);
}

function parseFlags(lines: string[]): FeatureFlagFact[] {
  const out: FeatureFlagFact[] = [];
  for (let i = 0; i < Math.min(lines.length, 20000); i++) {
    const line = lines[i]!;
    for (const m of line.matchAll(/\b(?:featureFlag|flag|flags\.|isFeatureEnabled)\s*\(?\s*['"`]?([A-Za-z_][\w.-]*)['"`]?(?:\s*,\s*(true|false))?/g)) {
      if (m[1] && !['true', 'false', 'enabled'].includes(m[1])) out.push({ name: m[1], line: i + 1, enabled: m[2] !== 'false' });
    }
  }
  return out.slice(0, 120);
}

function collectDeclared(lines: string[], masked: string[], lang: string): { declared: string[]; assigned: string[]; returns: string[]; throws: string[]; classes: string[]; functions: string[] } {
  const declared = new Set<string>();
  const assigned = new Set<string>();
  const returns: string[] = [];
  const throws: string[] = [];
  const classes = new Set<string>();
  const functions = new Set<string>();
  for (let i = 0; i < Math.min(lines.length, 20000); i++) {
    const raw = lines[i]!;
    const line = masked[i]!;
    if (!line.trim()) continue;
    const patterns: RegExp[] = lang === 'python' || lang === 'ruby'
      ? [/\b(?:def|class|module)\s+([A-Za-z_]\w*)/g, /^\s*([A-Za-z_]\w*)\s*=/g]
      : lang === 'go'
        ? [/\b(?:func|type|var|const)\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/g, /^\s*([A-Za-z_]\w*)\s*:=/g]
        : lang === 'rust'
          ? [/\b(?:fn|struct|enum|trait|type|const|static|mod|let\s+(?:mut\s+)?)\s*([A-Za-z_]\w*)/g]
          : [/\b(?:const|let|var|function|class|interface|type|enum|struct|typedef)\s+([A-Za-z_$][\w$]*)/g, /^\s*([A-Za-z_$][\w$]*)\s*=(?!=)/g];
    for (const re of patterns) {
      for (const m of line.matchAll(re)) {
        const name = m[1];
        if (!name || CONTROL_NAMES.has(name)) continue;
        declared.add(name);
        if (/^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\b|\bclass\s+[A-Za-z_]\w*|^\s*(?:pub\s+)?struct\b|^\s*(?:pub\s+)?enum\b/.test(line) && new RegExp(`\\b(?:class|struct|enum)\\s+${name}\\b`).test(line)) classes.add(name);
        if (/\b(?:function|def|fn|func)\b/.test(line) && new RegExp(`\\b(?:function|def|fn|func)\\s+${name}\\b`).test(line)) functions.add(name);
      }
    }
    for (const m of line.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=/g)) assigned.add(m[1]!);
    for (const m of line.matchAll(/^\s*([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=(?!=)/g)) assigned.add(m[1]!);
    if (/\breturn\b|\breturns?\b/.test(line) && !/^\s*\/\//.test(raw.trim())) returns.push(raw.trim().slice(0, 160));
    if (/\bthrow\b|\braise\b|\bpanic!?\b|\bError\(|\bErr\(|\breturn\s+err\b/.test(line)) throws.push(raw.trim().slice(0, 160));
  }
  return { declared: [...declared], assigned: [...assigned], returns: returns.slice(0, 200), throws: throws.slice(0, 120), classes: [...classes], functions: [...functions] };
}

function computeComplexity(maskedLines: string[]): ComplexityFact {
  let decisions = 0;
  let loops = 0;
  let returns = 0;
  let awaits = 0;
  let throws = 0;
  let matches = 0;
  for (const line of maskedLines) {
    const code = line;
    if (!code.trim()) continue;
    decisions += (code.match(/\b(?:if|else\s+if|elif|unless|case|catch|except|rescue|when)\b/g) ?? []).length;
    decisions += (code.match(/&&|\|\||\?\.|\?(?![.?])/g) ?? []).length * 0.5;
    loops += (code.match(/\b(?:for|while|until|foreach)\b/g) ?? []).length;
    returns += (code.match(/\breturn\b/g) ?? []).length;
    awaits += (code.match(/\b(?:await|yield)\b/g) ?? []).length;
    throws += (code.match(/\b(?:throw|raise|panic!?|reject)\b/g) ?? []).length;
    matches += (code.match(/\bmatch\b/g) ?? []).length;
  }
  const score = Math.round((1 + decisions + loops * 1.2 + returns * 0.25 + throws * 0.5 + awaits * 0.15 + matches * 0.8) * 10) / 10;
  const grade: ComplexityFact['grade'] = score >= 55 ? 'very-high' : score >= 30 ? 'high' : score >= 15 ? 'moderate' : 'low';
  return { decisions: Math.round(decisions), loops, returns, awaits, throws, matches, lines: maskedLines.length, score, grade };
}

function detectFeatures(lines: string[], lang: string): SourceFeature[] {
  const out: SourceFeature[] = [];
  const seen = new Set<string>();
  const push = (kind: SourceFeature['kind'], line: number, detail: string): void => {
    const key = `${kind}:${Math.floor(line / 10)}:${detail.slice(0, 30)}`;
    if (seen.has(key) || out.length >= 400) return;
    seen.add(key);
    out.push({ kind, line, detail });
  };
  const checks: Array<[SourceFeature['kind'], RegExp, string]> = [
    ['async', /\b(?:async|await|Promise|then\s*\(|spawn|tokio::)/, 'async control flow'],
    ['generator', /\b(?:function\s*\*|yield\b)/, 'generator or yield'],
    ['class', /\bclass\s+[A-Za-z_$]/, 'class declaration'],
    ['hook', /\buse[A-Z][A-Za-z0-9_]*\s*\(/, 'hook call'],
    ['route', /\b(?:app|router|server|bp)\.(?:get|post|put|patch|delete)\s*\(/, 'HTTP route'],
    ['dynamic-import', /\bimport\s*\(/, 'dynamic import'],
    ['worker', /\bnew\s+(?:Shared)?Worker\b|\bpostMessage\b|\bComlink\b/, 'worker boundary'],
    ['webgl', /\bWebGL(?:2)?RenderingContext\b|\bgetContext\s*\(\s*['"]webgl/, 'WebGL usage'],
    ['canvas', /getContext\s*\(\s*['"]2d['"]|OffscreenCanvas|HTMLCanvasElement/, '2D canvas usage'],
    ['storage', /\blocalStorage\b|\bsessionStorage\b|\bindexedDB\b|\bcaches\.open\b|\bOPFS\b|\bFileSystemDirectoryHandle\b/, 'browser storage'],
    ['crypto', /\bcrypto\.subtle\b|\bcreateHash\b|\bHMAC\b|\bAES\b|\bsha256\b|\bbcrypt\b/, 'cryptography'],
    ['fetch', /\bfetch\s*\(|\baxios\b|\bXMLHttpRequest\b|\bhttp\.request\b|\brequests\.(?:get|post)\b/, 'network request'],
    ['websocket', /\bWebSocket\b|\bEventSource\b|\bws\.Server\b/, 'realtime socket'],
    ['regex', /\bnew\s+RegExp\b|\.match\(|\.replace\(\s*\//, 'regular expression'],
    ['eval', /\beval\s*\(|\bnew\s+Function\s*\(|\bvm\.runIn/, 'dynamic evaluation'],
    ['mutation', /\.(?:push|pop|splice|shift|unshift|sort|reverse|set|delete|clear)\s*\(/, 'collection mutation'],
    ['test', /\b(?:describe|it|test|expect|assert)\s*\(|^\s*def test_|\[Test\]|#\[test\]/, 'test assertion'],
    ['i18n', /\b(?:i18n|locale|translation|t\s*\(\s*['"]|\bIntl\.)/, 'localisation'],
    ['accessibility', /\baria-[a-z-]+|\brole\s*=|\btabIndex\b|\balt\s*=/, 'accessibility attribute'],
    ['animation', /\brequestAnimationFrame\b|\banimation\b|\btransition\b|@keyframes/, 'animation'],
    ['wasm', /\bWebAssembly\b|\b\.wasm\b|\bWASM\b/, 'WebAssembly'],
  ];
  for (let i = 0; i < Math.min(lines.length, 20000); i++) {
    const line = lines[i]!;
    for (const [kind, re, detail] of checks) {
      if (re.test(line)) push(kind, i + 1, detail);
    }
  }
  if (lang === 'css') push('mutation', 1, 'stylesheet');
  return out;
}

function parseJsxTags(lines: string[], lang: string): string[] {
  if (!['typescript', 'javascript', 'html', 'vue', 'svelte'].includes(lang)) return [];
  const tags = new Set<string>();
  for (const line of lines.slice(0, 10000)) {
    for (const m of line.matchAll(/<([A-Z][A-Za-z0-9_.]*|[a-z][a-z0-9-]*)\b/g)) {
      const tag = m[1]!;
      if (!['div', 'span', 'p', 'a', 'ul', 'ol', 'li', 'table', 'tr', 'td', 'th', 'input', 'button', 'select', 'option', 'form', 'label', 'textarea', 'img', 'video', 'audio', 'canvas', 'script', 'style', 'link', 'meta', 'head', 'body', 'html', 'pre', 'code', 'br', 'hr', 'section', 'article', 'header', 'footer', 'nav', 'main', 'aside', 'strong', 'em', 'small', 'b', 'i', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'].includes(tag) || /^[A-Z]/.test(tag)) {
        tags.add(tag);
      }
    }
  }
  return [...tags].slice(0, 200);
}

/** Parse a source file into a deterministic, heuristic model. */
export function parseSource(path: string, text: string, languageOverride?: string): SourceModel {
  const language = languageOverride ?? detectLanguage(path);
  const normalized = text.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const mask = maskSource(normalized, language);
  const maskedLines = mask.masked.split('\n');
  const symbolMap = buildSymbolMap(normalized, language, { mask, rawLines: lines, maskedLines });
  const imports: ImportSpec[] = [];
  const state = { inImportBlock: false, goBlockParens: 0 };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.trim()) continue;
    if (line.length > 4000) {
      // Very long lines (minified bundles) are summarised without regex blowups.
      const m = /\bimport\s*\(?\s*['"]([^'"]+)['"]/.exec(line.slice(0, 200));
      if (m) imports.push({ source: m[1]!, specifiers: [], line: i + 1, dynamic: true, require: false, typeOnly: false, sideEffect: false, raw: line.slice(0, 120) });
      continue;
    }
    imports.push(...parseImportLine(line, i + 1, language, state));
  }
  const exports = parseExports(lines, maskedLines, language);
  const calls = parseCalls(lines, maskedLines, language, symbolMap.symbols);
  const strings = parseStrings(lines, maskedLines, language);
  const comments = parseComments(lines, language);
  const routes = parseRoutes(lines, maskedLines, language);
  const env = parseEnv(lines, language);
  const flags = parseFlags(lines);
  const decl = collectDeclared(lines, maskedLines, language);
  const hooks = uniq(calls.filter((c) => /^use[A-Z]/.test(c.name) || c.name === 'inject').map((c) => c.name)).slice(0, 100);
  const features = detectFeatures(lines, language);
  const jsxTags = parseJsxTags(lines, language);
  const complexity = computeComplexity(maskedLines);
  return {
    path,
    language,
    text: normalized,
    lines,
    maskedLines,
    symbols: symbolMap.symbols,
    imports,
    exports,
    calls,
    strings,
    comments,
    routes,
    env,
    flags,
    declared: decl.declared,
    assigned: decl.assigned,
    returns: decl.returns,
    throws: decl.throws,
    classes: decl.classes,
    functions: decl.functions,
    hooks,
    jsxTags,
    complexity,
    unterminated: mask.unterminated,
    features,
    ...(packageNameFromPath(path) ? { packageName: packageNameFromPath(path) } : {}),
  } as SourceModel;
}

export function sourceSummary(model: SourceModel): { exports: string[]; imports: string[]; routes: string[]; calls: string[]; env: string[] } {
  return {
    exports: model.exports.map((e) => e.name),
    imports: uniq(model.imports.map((i) => i.source)),
    routes: model.routes.map((r) => `${r.method} ${r.path}`),
    calls: uniq(model.calls.map((c) => (c.receiver ? `${c.receiver}.${c.name}` : c.name))),
    env: uniq(model.env.map((e) => e.name)),
  };
}

export function splitDeclaredLine(raw: string): string[] {
  return raw.match(SPLIT_IDENT) ?? [];
}

export function stripLiteralQuotes(value: string): string {
  return stripQuotes(value);
}
