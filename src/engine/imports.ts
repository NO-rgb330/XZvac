/** Deterministic import resolution across the languages the engine understands. */
import type { ImportSpec, ResolvedImport, SourceModel } from './model';
import { dirName, splitPath } from './heuristics';

export interface ResolverOptions {
  /** Files that exist in the project (paths relative to the project root). */
  files: readonly string[];
  /** Prefix aliases such as `@/` -> `src/`, `~` -> `src/`, `#` -> `src/`. */
  aliases?: Record<string, string>;
  /** Bare module names known to be runtime builtins. */
  builtins?: ReadonlySet<string>;
  /** Package name -> dependency names, used to mark workspace-linked packages. */
  packages?: Record<string, { manifest: string; dependencies: string[]; devDependencies: string[] }>;
}

interface PreparedResolver {
  files: Set<string>;
  aliasKeys: string[];
  packages: Array<[string, { manifest: string; dependencies: string[]; devDependencies: string[] }]>;
  goByDir: Map<string, string>;
  goFiles: string[];
  pyInitDirs: Set<string>;
}

const preparedCache = new WeakMap<ResolverOptions, PreparedResolver>();

function prepareResolver(opts: ResolverOptions): PreparedResolver {
  const hit = preparedCache.get(opts);
  if (hit) return hit;
  const files = new Set(opts.files);
  const goFiles = [...files].filter((f) => f.endsWith('.go')).sort();
  const goByDir = new Map<string, string>();
  for (const f of goFiles) {
    const d = dirName(f);
    if (!goByDir.has(d)) goByDir.set(d, f);
  }
  const pyInitDirs = new Set<string>();
  for (const f of files) {
    if (f.endsWith('/__init__.py')) pyInitDirs.add(f.slice(0, -'/__init__.py'.length));
  }
  const prepared: PreparedResolver = {
    files,
    aliasKeys: Object.keys(opts.aliases ?? {}).sort((a, b) => b.length - a.length),
    packages: Object.entries(opts.packages ?? {}),
    goByDir,
    goFiles,
    pyInitDirs,
  };
  preparedCache.set(opts, prepared);
  return prepared;
}

const JS_EXTS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.json'];
const BUILTIN_JS = new Set([
  'assert', 'async_hooks', 'buffer', 'child_process', 'cluster', 'console', 'constants', 'crypto', 'dgram', 'diagnostics_channel',
  'dns', 'domain', 'events', 'fs', 'http', 'http2', 'https', 'inspector', 'module', 'net', 'os', 'path', 'perf_hooks', 'process',
  'punycode', 'querystring', 'readline', 'repl', 'stream', 'string_decoder', 'timers', 'tls', 'trace_events', 'tty', 'url', 'util',
  'v8', 'vm', 'wasi', 'worker_threads', 'zlib', 'node:test', 'node:fs', 'node:path', 'node:url', 'node:os', 'node:crypto',
  'node:http', 'node:https', 'node:stream', 'node:util', 'node:worker_threads', 'node:child_process', 'node:module',
]);
const BUILTIN_PY = new Set([
  'os', 'sys', 're', 'json', 'math', 'time', 'datetime', 'pathlib', 'typing', 'collections', 'itertools', 'functools', 'subprocess',
  'threading', 'multiprocessing', 'socket', 'http', 'urllib', 'sqlite3', 'unittest', 'logging', 'argparse', 'dataclasses', 'enum',
  'io', 'shutil', 'tempfile', 'traceback', 'warnings', 'weakref', 'contextlib', 'abc', 'copy', 'csv', 'hashlib', 'hmac', 'base64',
  'random', 'statistics', 'string', 'textwrap', 'struct', 'pickle', 'queue', 'signal', 'ssl', 'select', 'asyncio', 'concurrent',
  'decimal', 'fractions', 'heapq', 'bisect', 'operator', 'inspect', 'importlib', 'types', 'uuid', 'zlib', 'gzip', 'tarfile', 'zipfile',
]);
const BUILTIN_GO = new Set([
  'fmt', 'os', 'io', 'net', 'net/http', 'net/url', 'time', 'strings', 'strconv', 'bytes', 'bufio', 'context', 'errors', 'flag',
  'log', 'math', 'path', 'path/filepath', 'reflect', 'regexp', 'runtime', 'sort', 'sync', 'sync/atomic', 'testing', 'encoding/json',
  'encoding/hex', 'crypto/sha256', 'database/sql', 'embed', 'html/template', 'text/template', 'unicode', 'unicode/utf8', 'slices', 'maps',
]);
const BUILTIN_C = new Set([
  'stdio.h', 'stdlib.h', 'string.h', 'stdint.h', 'stdbool.h', 'stddef.h', 'math.h', 'time.h', 'ctype.h', 'errno.h', 'limits.h',
  'assert.h', 'signal.h', 'locale.h', 'setjmp.h', 'stdarg.h', 'inttypes.h', 'wchar.h', 'unistd.h', 'fcntl.h', 'pthread.h',
  'iostream', 'vector', 'string', 'map', 'unordered_map', 'set', 'unordered_set', 'memory', 'algorithm', 'utility', 'functional',
  'optional', 'variant', 'tuple', 'array', 'deque', 'list', 'queue', 'stack', 'thread', 'mutex', 'atomic', 'chrono', 'fstream',
  'sstream', 'iomanip', 'cstdint', 'cstdio', 'cstdlib', 'cstring', 'cmath', 'cassert', 'numeric', 'iterator', 'type_traits', 'span',
]);

export function makeBuiltins(lang: string): ReadonlySet<string> {
  if (lang === 'python') return BUILTIN_PY;
  if (lang === 'go') return BUILTIN_GO;
  if (lang === 'c' || lang === 'cpp') return BUILTIN_C;
  return BUILTIN_JS;
}

function normalizePath(p: string): string {
  const parts: string[] = [];
  for (const seg of p.replace(/\\/g, '/').split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (parts.length) parts.pop();
      continue;
    }
    parts.push(seg);
  }
  return parts.join('/');
}

function joinPath(base: string, rel: string): string {
  return normalizePath(base ? `${base}/${rel}` : rel);
}

function pickFile(candidates: string[], files: Set<string>, exactFirst = true): string | undefined {
  for (const c of candidates) {
    if (exactFirst && files.has(c)) return c;
  }
  for (const c of candidates) {
    if (files.has(c)) return c;
  }
  return undefined;
}

function resolveJs(from: string, source: string, p: PreparedResolver, opts: ResolverOptions): ResolvedImport['kind'] | { target?: string; kind: ResolvedImport['kind'] } {
  const files = p.files;
  const s = source.split('?')[0]!.split('#')[0]!;
  if (s.startsWith('node:')) return 'builtin';
  if (BUILTIN_JS.has(s)) return 'builtin';
  const base = dirName(from);
  const tryBase = (target: string): string | undefined => {
    const candidates: string[] = [target, ...JS_EXTS.map((e) => target + e)];
    if (target.endsWith('.js')) candidates.push(target.replace(/\.js$/, '.ts'), target.replace(/\.js$/, '.tsx'));
    if (target.endsWith('.mjs')) candidates.push(target.replace(/\.mjs$/, '.mts'));
    if (target.endsWith('.cjs')) candidates.push(target.replace(/\.cjs$/, '.cts'));
    candidates.push(...JS_EXTS.map((e) => `${target}/index${e}`));
    return pickFile(candidates, files);
  };
  if (s.startsWith('./') || s.startsWith('../') || s === '.' || s === '..') {
    const target = tryBase(joinPath(base, s));
    return target ? { kind: 'internal', target } : { kind: 'unresolved' };
  }
  if (s.startsWith('/')) {
    const target = tryBase(normalizePath(s.replace(/^\/+/, '')));
    return target ? { kind: 'internal', target } : { kind: 'unresolved' };
  }
  const aliases = opts.aliases ?? {};
  for (const key of p.aliasKeys) {
    if (s === key || s.startsWith(key.endsWith('/') ? key : `${key}/`)) {
      const rest = s.slice(key.length).replace(/^\/+/, '');
      const target = tryBase(joinPath(aliases[key]!, rest));
      if (target) return { kind: 'alias', target };
      return { kind: 'unresolved' };
    }
  }
  for (const [pkg, manifest] of p.packages) {
    if (s === pkg || s.startsWith(`${pkg}/`)) {
      const rest = s.slice(pkg.length).replace(/^\/+/, '');
      const pkgDir = dirName(manifest.manifest);
      const target = tryBase(rest ? joinPath(pkgDir, rest) : pkgDir) ?? tryBase(joinPath(joinPath(pkgDir, 'src'), rest || 'index'));
      return target ? { kind: 'internal', target } : { kind: 'unresolved' };
    }
  }
  const first = s.startsWith('@') ? s.split('/').slice(0, 2).join('/') : s.split('/')[0]!;
  if (p.packages.some(([, m]) => [...m.dependencies, ...m.devDependencies].includes(first))) return { kind: 'external', target: s };
  return { kind: 'external', target: first };
}

function resolvePython(from: string, source: string, p: PreparedResolver): { kind: ResolvedImport['kind']; target?: string } {
  const files = p.files;
  const s = source.trim();
  if (!s) return { kind: 'unresolved' };
  const dir = dirName(from);
  const root = splitPath(dir);
  const dotted = s.replace(/^\.+/, '');
  const dots = s.length - s.replace(/^\.+/, '').length;
  const tryPy = (base: string, mod: string): string | undefined => {
    if (!mod) return undefined;
    const rel = mod.replace(/\./g, '/');
    return pickFile([`${base}/${rel}.py`, `${base}/${rel}/__init__.py`, `${base}/${rel}.pyi`, `${base}/${rel}/mod.py`], files, false);
  };
  if (dots > 0) {
    const up = root.slice(0, Math.max(0, root.length - (dots - 1)));
    const target = tryPy(up.join('/'), dotted);
    return target ? { kind: 'internal', target } : { kind: 'unresolved' };
  }
  const head = s.split('.')[0]!;
  if (BUILTIN_PY.has(head)) return { kind: 'builtin' };
  const candidates: string[] = [];
  let probe = root;
  for (let i = probe.length; i >= 0; i--) {
    const base = probe.slice(0, i).join('/');
    const rel = s.replace(/\./g, '/');
    candidates.push(`${base ? `${base}/` : ''}${rel}.py`, `${base ? `${base}/` : ''}${rel}/__init__.py`);
  }
  const target = pickFile(candidates, files, false);
  if (target) return { kind: 'internal', target };
  const topDir = s.replace(/\./g, '/').split('/')[0]!;
  if (p.pyInitDirs.has(topDir)) return { kind: 'internal', target: `${topDir}/__init__.py` };
  return { kind: 'external', target: head };
}

function resolveGo(from: string, source: string, p: PreparedResolver, modulePath?: string): { kind: ResolvedImport['kind']; target?: string } {
  const s = source.trim();
  if (BUILTIN_GO.has(s) || !s.includes('.')) return { kind: 'builtin' };
  if (modulePath && (s === modulePath || s.startsWith(`${modulePath}/`))) {
    const rel = s.slice(modulePath.length).replace(/^\/+/, '');
    const target = p.goByDir.get(rel);
    return target ? { kind: 'internal', target } : { kind: 'unresolved' };
  }
  const dir = dirName(from);
  if (s.startsWith('.')) {
    const target = p.goByDir.get(joinPath(dir, s));
    return target ? { kind: 'internal', target } : { kind: 'unresolved' };
  }
  const match = p.goFiles.find((f) => {
    const fd = dirName(f);
    return !!fd && (fd === s || fd.endsWith(`/${s}`) || s.endsWith(`/${fd}`));
  });
  if (match) return { kind: 'internal', target: match };
  return { kind: 'external', target: s };
}

function resolveRust(from: string, source: string, files: Set<string>): { kind: ResolvedImport['kind']; target?: string } {
  const s = source.trim();
  const dir = dirName(from);
  if (s.startsWith('crate::')) {
    const rel = s.slice('crate::'.length).replace(/::/g, '/');
    const target = pickFile([`src/${rel}.rs`, `src/${rel}/mod.rs`, `${rel}.rs`, `${rel}/mod.rs`], files, false);
    return target ? { kind: 'internal', target } : { kind: 'unresolved' };
  }
  if (s.startsWith('self::') || s.startsWith('super::')) {
    const ups = s.startsWith('super::') ? (s.match(/^super::/) ? 1 : 0) : 0;
    const rel = s.replace(/^(?:self|super)::/, '').replace(/::/g, '/');
    let root = dir;
    for (let i = 0; i < ups; i++) root = dirName(root);
    const target = pickFile([`${root}/${rel}.rs`, `${root}/${rel}/mod.rs`, `${root}/${rel.replace(/\/[^/]+$/, '')}.rs`], files, false);
    return target ? { kind: 'internal', target } : { kind: 'unresolved' };
  }
  const first = s.split('::')[0]!;
  if (['std', 'core', 'alloc', 'proc_macro', 'test'].includes(first)) return { kind: 'builtin' };
  if (files.has('src/lib.rs') || files.has('src/main.rs')) return { kind: 'external', target: first };
  return { kind: 'external', target: first };
}

function resolveC(from: string, source: string, files: Set<string>, dirs: string[]): { kind: ResolvedImport['kind']; target?: string } {
  const s = source.trim();
  if (BUILTIN_C.has(s)) return { kind: 'builtin' };
  const base = dirName(from);
  const candidates = [joinPath(base, s), joinPath('include', s), joinPath('src', s), normalizePath(s)];
  for (const d of dirs) candidates.push(joinPath(d, s));
  const target = pickFile(candidates, files, true);
  if (target) return { kind: 'internal', target };
  if (!s.includes('/') && /\.(?:h|hpp|hh|hxx)$/.test(s)) return { kind: 'builtin', target: s };
  return { kind: 'external', target: s };
}

function resolveAsset(from: string, source: string, files: Set<string>, kind: 'web' | 'css' | 'ruby' | 'other'): { kind: ResolvedImport['kind']; target?: string } {
  const s = source.split(/[?#]/)[0]!;
  if (!s || /^(?:https?:|data:|mailto:|javascript:|#)/i.test(s)) return { kind: 'external', target: s || source };
  const base = dirName(from);
  const candidates: string[] = [];
  if (kind === 'ruby') {
    candidates.push(`${s}.rb`, `${s}.rb`, `lib/${s}.rb`);
  } else {
    const target = s.startsWith('/') ? normalizePath(s.slice(1)) : joinPath(base, s);
    candidates.push(target, joinPath('public', target.replace(/^\//, '')), joinPath('src', s));
  }
  const target = pickFile(candidates, files, true);
  return target ? { kind: 'internal', target } : { kind: 'unresolved' };
}

export function resolveSpec(fromPath: string, spec: ImportSpec, lang: string, opts: ResolverOptions, modulePath?: string): ResolvedImport {
  const p = prepareResolver(opts);
  const files = p.files;
  const base = { source: spec.source, names: spec.specifiers.map((s) => s.imported).filter((n) => n !== '*'), line: spec.line, typeOnly: spec.typeOnly, dynamic: spec.dynamic };
  if (!spec.source) return { ...base, kind: 'unresolved' };
  if (lang === 'typescript' || lang === 'javascript' || lang === 'vue' || lang === 'svelte' || lang === 'astro') {
    const r = resolveJs(fromPath, spec.source, p, opts);
    if (typeof r === 'string') return { ...base, kind: r };
    return { ...base, kind: r.kind, ...(r.target ? { target: r.target } : {}) };
  }
  if (lang === 'python') {
    const r = resolvePython(fromPath, spec.source, p);
    return { ...base, kind: r.kind, ...(r.target ? { target: r.target } : {}) };
  }
  if (lang === 'go') {
    const r = resolveGo(fromPath, spec.source, p, modulePath);
    return { ...base, kind: r.kind, ...(r.target ? { target: r.target } : {}) };
  }
  if (lang === 'rust') {
    const r = resolveRust(fromPath, spec.source, files);
    return { ...base, kind: r.kind, ...(r.target ? { target: r.target } : {}) };
  }
  if (lang === 'c' || lang === 'cpp' || lang === 'csharp') {
    const r = resolveC(fromPath, spec.source, files, ['include', 'src', 'third_party']);
    return { ...base, kind: r.kind, ...(r.target ? { target: r.target } : {}) };
  }
  if (lang === 'ruby') {
    const r = resolveAsset(fromPath, spec.source, files, 'ruby');
    return { ...base, kind: r.kind, ...(r.target ? { target: r.target } : {}) };
  }
  if (lang === 'css' || lang === 'html') {
    const r = resolveAsset(fromPath, spec.source, files, lang === 'css' ? 'css' : 'web');
    return { ...base, kind: r.kind, ...(r.target ? { target: r.target } : {}) };
  }
  return { ...base, kind: 'external', target: spec.source };
}

/** Extract alias prefixes from tsconfig-like JSON text (paths + baseUrl) with a safe fallback. */
export function extractAliases(texts: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  const ts = texts['tsconfig.json'] ?? texts['jsconfig.json'];
  if (ts) {
    try {
      const parsed = JSON.parse(ts.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/,\s*([}\]])/g, '$1')) as { compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> } };
      const base = parsed.compilerOptions?.baseUrl ?? '.';
      for (const [key, targets] of Object.entries(parsed.compilerOptions?.paths ?? {})) {
        const first = targets[0];
        if (!first) continue;
        const prefix = key.replace(/\*$/, '');
        const target = normalizePath(joinPath(base === '.' ? '' : base, first.replace(/\*$/, '')));
        out[prefix || '@'] = target || 'src';
      }
    } catch {
      /* malformed tsconfig is ignored */
    }
  }
  for (const f of Object.keys(texts)) {
    const m = /(?:^|\/)(?:vite|vitest|webpack|rollup)\.config\.[cm]?[jt]s$/.exec(f);
    if (!m) continue;
    const raw = texts[f]!;
    for (const am of raw.matchAll(/['"]([@~#][\w-]*\/?)['"]\s*:\s*(?:path\.)?(?:resolve|join)\([^)]*['"]([^'"]+)['"]/g)) out[am[1]!] = normalizePath(am[2]!);
  }
  return out;
}

/** Collect package manifests from workspace texts. */
export function extractPackages(texts: Record<string, string>): Record<string, { manifest: string; dependencies: string[]; devDependencies: string[]; scripts: string[] }> {
  const out: Record<string, { manifest: string; dependencies: string[]; devDependencies: string[]; scripts: string[] }> = {};
  for (const [path, text] of Object.entries(texts)) {
    const base = path.split('/').pop() ?? '';
    if (base !== 'package.json') continue;
    try {
      const p = JSON.parse(text) as { name?: string; dependencies?: Record<string, string>; devDependencies?: Record<string, string>; scripts?: Record<string, string> };
      const key = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '.';
      out[key] = {
        manifest: path,
        dependencies: Object.keys(p.dependencies ?? {}).sort(),
        devDependencies: Object.keys(p.devDependencies ?? {}).sort(),
        scripts: Object.keys(p.scripts ?? {}).sort(),
      };
    } catch {
      out[path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '.'] = { manifest: path, dependencies: [], devDependencies: [], scripts: [] };
    }
  }
  return out;
}

export function modulePathFromGoMod(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const m = /^\s*module\s+(\S+)/m.exec(text);
  return m ? m[1] : undefined;
}

export function importBareName(source: string): string {
  if (source.startsWith('.') || source.startsWith('/') || source.startsWith('node:')) return source;
  if (source.startsWith('@')) return source.split('/').slice(0, 2).join('/');
  return source.split('/')[0] ?? source;
}

export function isRelativeSource(source: string): boolean {
  return source.startsWith('./') || source.startsWith('../') || source === '.' || source === '..';
}

/** Summarise unresolved imports for review; relative imports that cannot be resolved are usually mistakes. */
export function suspiciousImports(resolved: ResolvedImport[]): ResolvedImport[] {
  return resolved.filter((r) => r.kind === 'unresolved' && isRelativeSource(r.source));
}

/** Map each import to an explanatory label for terminal / prompt output. */
export function describeResolved(r: ResolvedImport): string {
  if (r.kind === 'internal' || r.kind === 'alias') return `${r.source} -> ${r.target ?? '?'}`;
  if (r.kind === 'external') return `${r.source} (external${r.target && r.target !== r.source ? `: ${r.target}` : ''})`;
  if (r.kind === 'builtin') return `${r.source} (builtin)`;
  return `${r.source} (unresolved)`;
}

export function resolvedKey(r: ResolvedImport): string {
  return `${r.kind}:${r.target ?? r.source}`;
}

/** Count how many imports point at each target file (used for hub weighting in reading order). */
export function importTargetCounts(nodes: Record<string, { imports: ResolvedImport[] }>): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const node of Object.values(nodes)) {
    for (const imp of node.imports) {
      if ((imp.kind === 'internal' || imp.kind === 'alias') && imp.target) counts[imp.target] = (counts[imp.target] ?? 0) + 1;
    }
  }
  return counts;
}

/** Extract imports from a set of reference texts that were not part of the change. */
export function referenceImportSources(referenceFiles: Array<{ path: string; text: string }>, parse: (path: string, text: string) => SourceModel): Record<string, ResolvedImport[]> {
  const out: Record<string, ResolvedImport[]> = {};
  for (const f of referenceFiles) {
    try {
      const model = parse(f.path, f.text);
      out[f.path] = model.imports.map((i) => ({ source: i.source, kind: 'external' as const, names: i.specifiers.map((s) => s.imported), line: i.line, typeOnly: i.typeOnly, dynamic: i.dynamic }));
    } catch {
      out[f.path] = [];
    }
  }
  return out;
}

export function findPackageForFile(path: string, packages: Record<string, { manifest: string }>): string | undefined {
  let best: string | undefined;
  let bestLen = -1;
  for (const [dir, p] of Object.entries(packages)) {
    const prefix = dir === '.' || dir === '' ? '' : `${dir}/`;
    if (prefix === '' || path.startsWith(prefix)) {
      if (prefix.length > bestLen) {
        best = p.manifest;
        bestLen = prefix.length;
      }
    }
  }
  return best;
}
