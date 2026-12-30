/** Deterministic language, framework, naming and wording heuristics. No network, no model. */
import type { ChangeIntent, FrameworkHit, LayerKind } from './model';
import { languageOf } from './symbols';

export const LANGUAGE_BY_EXT: Record<string, string> = {
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  py: 'python', pyw: 'python', pyi: 'python',
  rb: 'ruby', rake: 'ruby', gemspec: 'ruby',
  go: 'go', rs: 'rust',
  c: 'c', h: 'c', cc: 'cpp', cpp: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp', hxx: 'cpp', ino: 'cpp',
  html: 'html', htm: 'html', xhtml: 'html',
  css: 'css', scss: 'css', sass: 'css', less: 'css',
  md: 'markdown', markdown: 'markdown', mdx: 'markdown', mdown: 'markdown',
  json: 'json', jsonc: 'json', json5: 'json',
  yml: 'yaml', yaml: 'yaml', toml: 'toml',
  sh: 'shell', bash: 'shell', zsh: 'shell', fish: 'shell',
  sql: 'sql', xml: 'xml', svg: 'xml', vue: 'vue', svelte: 'svelte',
  java: 'java', kt: 'kotlin', kts: 'kotlin', swift: 'swift', php: 'php', cs: 'csharp',
  lua: 'lua', pl: 'perl', r: 'r', dart: 'dart', scala: 'scala', ex: 'elixir', exs: 'elixir',
  txt: 'text', log: 'text', csv: 'text', tsv: 'text', ini: 'ini', cfg: 'ini', conf: 'ini',
};

const SPECIAL_FILENAMES: Record<string, string> = {
  dockerfile: 'docker', containerfile: 'docker', makefile: 'make', gnumakefile: 'make',
  cmakelists: 'cmake', 'cmakelists.txt': 'cmake', gemfile: 'ruby', rakefile: 'ruby',
  'guardfile': 'ruby', 'vagrantfile': 'ruby', 'podfile': 'ruby', 'fastfile': 'ruby',
  'package.json': 'json', 'tsconfig.json': 'json', 'jsconfig.json': 'json', 'cargo.toml': 'toml',
  'go.mod': 'go-mod', 'go.sum': 'go-sum', 'pyproject.toml': 'toml', 'requirements.txt': 'text',
  '.gitignore': 'text', '.gitattributes': 'text', '.editorconfig': 'ini', '.env': 'ini',
  'nginx.conf': 'nginx', 'procfile': 'text',
};

export function detectLanguage(path: string): string {
  const base = (path.split(/[\\/]/).pop() ?? path).toLowerCase();
  if (SPECIAL_FILENAMES[base]) return SPECIAL_FILENAMES[base]!;
  if (base.startsWith('dockerfile.')) return 'docker';
  if (base.startsWith('.env.')) return 'ini';
  if (base.endsWith('.d.ts')) return 'typescript';
  const dot = base.lastIndexOf('.');
  if (dot > 0) {
    const ext = base.slice(dot + 1);
    const hit = LANGUAGE_BY_EXT[ext];
    if (hit) return hit;
  }
  if (/^(?:readme|license|licence|changelog|changes|notice|authors|contributors|copying)(?:\.|$)/i.test(base)) return 'markdown';
  return languageOf(path);
}

export function fileExtension(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? path;
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return '';
  return base.slice(dot + 1).toLowerCase();
}

export function fileBaseName(path: string, stripTests = false): string {
  const base = path.split(/[\\/]/).pop() ?? path;
  let name = base;
  if (stripTests) {
    name = name
      .replace(/\.(?:test|spec)\.[^.]+$/i, '')
      .replace(/^(?:test_|spec_)/i, '')
      .replace(/_(?:test|spec)\.[^.]+$/i, '');
  }
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

export function dirName(path: string): string {
  const norm = path.replace(/\\/g, '/');
  const i = norm.lastIndexOf('/');
  return i < 0 ? '' : norm.slice(0, i);
}

export function splitPath(path: string): string[] {
  return path.replace(/\\/g, '/').split('/').filter(Boolean);
}

export function moduleNameOf(path: string): string {
  const parts = splitPath(path);
  const base = fileBaseName(path, false);
  const parent = parts.length >= 2 ? parts[parts.length - 2]! : '';
  if (['index', 'mod', 'main', 'lib', '__init__'].includes(base.toLowerCase()) && parent) return parent;
  return base;
}

const LAYER_RULES: Array<{ layer: LayerKind; test: RegExp }> = [
  { layer: 'test', test: /(^|\/)(tests?|__tests__|spec|specs|e2e|fixtures?|mocks?)(\/|$)|\.(test|spec)\.[^/]+$|(^|\/)test_[^/]+\.py$/i },
  { layer: 'docs', test: /(^|\/)(docs?|documentation|guides?)(\/|$)|\.(md|markdown|mdx|rst|adoc|txt)$/i },
  { layer: 'style', test: /\.(css|scss|sass|less|styl|pcss)$/i },
  { layer: 'config', test: /(^|\/)(config|configs|settings)(\/|$)|\.(json|jsonc|ya?ml|toml|ini|cfg|conf|env|lock)$|^(package(-lock)?\.json|tsconfig.*\.json|vite\.config\..*|playwright\.config\..*|vitest\.config\..*|dockerfile|makefile|cmakelists\.txt)$/i },
  { layer: 'worker', test: /(^|\/)(workers?|jobs?|queues?)(\/|$)|\.worker\.[^/]+$|_worker\.[^/]+$/i },
  { layer: 'route', test: /(^|\/)(routes?|pages|screens|views|controllers?|handlers?|endpoints?|api)(\/|$)/i },
  { layer: 'ui', test: /(^|\/)(components?|ui|widgets?|templates?|layouts?|drawer|dialog|modal|panel)(\/|$)|\.(tsx|jsx|vue|svelte|html?)$/i },
  { layer: 'storage', test: /(^|\/)(db|database|storage|store|vfs|persistence|repository|repositories|migrations?)(\/|$)/i },
  { layer: 'engine', test: /(^|\/)(engine|compiler|parser|lexer|diff|codec|crypto|math|algorithm|algorithms|wasm)(\/|$)/i },
  { layer: 'service', test: /(^|\/)(services?|clients?|adapters?|providers?|sdk|integrations?)(\/|$)/i },
  { layer: 'api', test: /(^|\/)(api|types|interfaces|contracts|schema|protocol|dto|models?)(\/|$)/i },
  { layer: 'util', test: /(^|\/)(utils?|helpers?|common|shared|lib|libs|format|formatters?)(\/|$)/i },
  { layer: 'cli', test: /(^|\/)(cli|commands?|cmd|bin|scripts?|tools?)(\/|$)/i },
  { layer: 'core', test: /(^|\/)(core|runtime|boot|main|app|shell|system)(\/|$)/i },
];

export function layerOf(path: string, isTest = false, isDocs = false, isConfig = false): LayerKind {
  const p = path.replace(/\\/g, '/');
  if (isTest) return 'test';
  if (isDocs) return 'docs';
  if (isConfig) return 'config';
  for (const rule of LAYER_RULES) {
    if (rule.test.test(p)) return rule.layer;
  }
  return 'unknown';
}

export function isTestFileName(path: string): boolean {
  const base = path.split(/[\\/]/).pop() ?? path;
  const p = path.replace(/\\/g, '/');
  return (
    /(^|\/)(tests?|__tests__|spec|specs|e2e)(\/|$)/i.test(p) ||
    /\.(?:test|spec)\.[^.]+$/i.test(base) ||
    /^(?:test_|spec_)[^.]+\.py$/i.test(base) ||
    /_test\.(?:go|rb)$/i.test(base) ||
    /(?:Test|Tests|Spec)\.(?:java|kt|swift|cs)$/.test(base) ||
    /Test\.php$/i.test(base)
  );
}

export function isDocsFileName(path: string): boolean {
  return /(^|\/)(docs?|documentation|guides?)(\/|$)/i.test(path) || /\.(md|markdown|mdx|rst|adoc)$/i.test(path);
}

export function isConfigFileName(path: string): boolean {
  const base = (path.split(/[\\/]/).pop() ?? '').toLowerCase();
  return (
    /\.(json|jsonc|ya?ml|toml|ini|cfg|conf|lock|xml|env)$/.test(base) ||
    /^(?:package(?:-lock)?\.json|tsconfig.*\.json|jsconfig\.json|vite\.config\.[cm]?[jt]s|playwright\.config\.[cm]?[jt]s|vitest\.config\.[cm]?[jt]s|eslint\.config\.[cm]?[jt]s|dockerfile|makefile|cmakelists\.txt)$/.test(base) ||
    /(^|\/)(\.github|\.gitlab|ci|configs?)(\/|$)/.test(path.replace(/\\/g, '/'))
  );
}

export function isGeneratedPath(path: string): boolean {
  return (
    /(^|\/)(dist|build|out|coverage|node_modules|vendor|third_party|generated|gen|__generated__)(\/|$)/i.test(path.replace(/\\/g, '/')) ||
    /\.(?:min\.js|min\.css|map|bundle\.js|snap)$/i.test(path) ||
    /(?:\.generated|\.gen)\.[^.]+$/i.test(path)
  );
}

export function isEntryPath(path: string): boolean {
  const base = (path.split(/[\\/]/).pop() ?? '').toLowerCase();
  return /^(?:index|main|app|server|client|cli|entry|bootstrap|init|mod|lib)\.(?:[cm]?[jt]sx?|py|rb|go|rs|c|cc|cpp)$/.test(base) || /(^|\/)(bin|cmd)\/[^/]+\.(?:go|rs|ts|js)$/.test(path);
}

export function commonDir(paths: string[]): string {
  const dirs = paths.map((p) => splitPath(dirName(p)));
  if (!dirs.length) return '';
  let common = dirs[0]!;
  for (const d of dirs.slice(1)) {
    let i = 0;
    while (i < common.length && i < d.length && common[i] === d[i]) i++;
    common = common.slice(0, i);
  }
  return common.join('/');
}

export function relativeToRoot(path: string, root: string): string {
  const p = path.replace(/\\/g, '/').replace(/^\/+/, '');
  const r = root.replace(/\\/g, '/').replace(/^\/+/, '');
  if (r && p.startsWith(r + '/')) return p.slice(r.length + 1);
  return p;
}

export const INTENT_LABELS: Record<ChangeIntent, string> = {
  feature: 'feature',
  bugfix: 'bug fix',
  hardening: 'hardening',
  performance: 'performance',
  refactor: 'refactor',
  documentation: 'documentation',
  testing: 'tests',
  styling: 'formatting',
  dependency: 'dependency',
  configuration: 'configuration',
  build: 'build',
  security: 'security',
  data: 'data',
  cleanup: 'cleanup',
  other: 'change',
};

export const CONVENTIONAL_TYPES: Record<ChangeIntent, string> = {
  feature: 'feat',
  bugfix: 'fix',
  hardening: 'fix',
  performance: 'perf',
  refactor: 'refactor',
  documentation: 'docs',
  testing: 'test',
  styling: 'style',
  dependency: 'chore',
  configuration: 'chore',
  build: 'build',
  security: 'fix',
  data: 'feat',
  cleanup: 'chore',
  other: 'chore',
};

export const INTENT_DESCRIPTIONS: Record<string, string> = {
  feat: 'A new capability visible to callers or users.',
  fix: 'Corrects wrong behaviour, crashes or unsafe edge cases.',
  perf: 'Reduces work, memory or latency without changing intent.',
  refactor: 'Restructures code without changing observable behaviour.',
  docs: 'Documentation or comments only.',
  test: 'Test code only.',
  style: 'Formatting or whitespace only.',
  chore: 'Maintenance, configuration or dependencies.',
  build: 'Build, packaging or tooling pipeline.',
  ci: 'Continuous integration configuration.',
  revert: 'Reverts an earlier change.',
};

export const VERB_FOR_INTENT: Record<string, string> = {
  feat: 'add',
  fix: 'fix',
  perf: 'optimise',
  refactor: 'refactor',
  docs: 'document',
  test: 'test',
  style: 'format',
  chore: 'update',
  build: 'update',
  ci: 'update',
  revert: 'revert',
};

export const WEAK_TARGETS = new Set([
  'files', 'file', 'stuff', 'things', 'code', 'changes', 'update', 'updates', 'misc', 'various', 'work', 'stuff', 'logic',
]);

export const STOP_WORDS = new Set([
  'the', 'and', 'for', 'that', 'this', 'with', 'from', 'into', 'onto', 'when', 'then', 'than', 'have', 'has', 'had', 'not',
  'are', 'was', 'were', 'will', 'would', 'can', 'could', 'should', 'but', 'its', 'it', 'is', 'to', 'of', 'in', 'on', 'at',
  'by', 'as', 'or', 'if', 'be', 'an', 'a', 'we', 'you', 'they', 'our', 'your', 'their', 'use', 'used', 'using', 'new',
  'some', 'more', 'most', 'less', 'just', 'only', 'also', 'very', 'much', 'many', 'all', 'any', 'each', 'per', 'via',
]);

export const DOMAIN_ACRONYMS: Record<string, string> = {
  api: 'API', cli: 'CLI', ui: 'UI', ux: 'UX', db: 'DB', fs: 'FS', http: 'HTTP', https: 'HTTPS', json: 'JSON', yaml: 'YAML',
  html: 'HTML', css: 'CSS', js: 'JS', ts: 'TS', py: 'PY', sql: 'SQL', url: 'URL', uri: 'URI', uuid: 'UUID', id: 'ID',
  ids: 'IDs', ipc: 'IPC', wasm: 'WASM', vfs: 'VFS', os: 'OS', dom: 'DOM', ssr: 'SSR', spa: 'SPA', pwa: 'PWA', wasm32: 'WASM32',
  csrf: 'CSRF', xss: 'XSS', jwt: 'JWT', oauth: 'OAuth', aws: 'AWS', gpu: 'GPU', cpu: 'CPU', io: 'IO', eof: 'EOF', eol: 'EOL',
};

export const ACTION_WORDS: Record<string, string[]> = {
  add: ['add', 'adds', 'added', 'adding', 'create', 'creates', 'created', 'creating', 'introduce', 'introduces', 'introduced', 'implement', 'implements', 'implemented', 'support', 'supports', 'enable', 'enables', 'enabled', 'new', 'allow', 'allows'],
  fix: ['fix', 'fixes', 'fixed', 'fixing', 'bug', 'bugfix', 'correct', 'corrects', 'corrected', 'repair', 'repairs', 'resolve', 'resolves', 'resolved', 'prevent', 'prevents', 'prevented', 'avoid', 'avoids', 'handle', 'handles', 'handled', 'guard', 'guards', 'guarded', 'crash', 'error', 'issue', 'broken', 'regression', 'wrong', 'leak', 'race', 'deadlock', 'overflow', 'underflow', 'null', 'undefined', 'edge', 'patch', 'patches', 'retry', 'fallback'],
  optimize: ['optimise', 'optimize', 'optimised', 'optimized', 'performance', 'perf', 'faster', 'fast', 'speed', 'latency', 'memory', 'cache', 'cached', 'caching', 'memo', 'memoize', 'batch', 'debounce', 'throttle', 'lazy', 'preload', 'prefetch', 'compress', 'minify', 'reduce', 'avoid', 'stream', 'streaming', 'chunk', 'virtual', 'virtualised', 'virtualized', 'incremental', 'benchmark', 'bench'],
  refactor: ['refactor', 'refactored', 'rename', 'renamed', 'move', 'moved', 'extract', 'extracted', 'split', 'simplify', 'simplified', 'clean', 'cleanup', 'clean-up', 'reorganise', 'reorganize', 'restructure', 'replace', 'extract', 'dedupe', 'deduplicate', 'inline', 'consolidate', 'tidy', 'tidy-up'],
  document: ['doc', 'docs', 'document', 'documented', 'documentation', 'readme', 'comment', 'comments', 'jsdoc', 'docstring', 'guide', 'explain', 'note', 'changelog'],
  test: ['test', 'tests', 'tested', 'testing', 'spec', 'specs', 'coverage', 'fixture', 'mock', 'e2e', 'unit', 'assert', 'assertion', 'regression'],
  security: ['security', 'secure', 'sanitize', 'sanitise', 'escape', 'validate', 'validation', 'auth', 'authorise', 'authorize', 'permission', 'csrf', 'xss', 'injection', 'secret', 'redact', 'encrypt', 'decrypt', 'hash', 'salt', 'token', 'password', 'credential', 'csp', 'origin', 'allowlist', 'whitelist', 'deny'],
  dependency: ['dependency', 'dependencies', 'package', 'packages', 'bump', 'upgrade', 'downgrade', 'pin', 'lockfile', 'npm', 'pip', 'cargo', 'go.mod', 'gem', 'version'],
  config: ['config', 'configuration', 'setting', 'settings', 'option', 'flag', 'env', 'environment', 'ini', 'yaml', 'toml', 'json', 'default', 'toggle'],
};

export const RISK_WORDS: Array<{ id: string; re: RegExp; weight: number; label: string; detail: string }> = [
  { id: 'auth', re: /\b(?:auth|login|logout|session|token|password|credential|permission|acl|rbac|oauth|jwt)\b/i, weight: 12, label: 'Authentication or authorisation code touched', detail: 'Check missing, bypassed or widened checks.' },
  { id: 'crypto', re: /\b(?:encrypt|decrypt|cipher|sign|verify|hmac|sha|md5|aes|rsa|nonce|iv|salt|secret)\b/i, weight: 14, label: 'Cryptography or secret handling touched', detail: 'Check key lifetime, IV reuse, comparison and redaction.' },
  { id: 'sql', re: /\b(?:select|insert|update|delete|exec|query|rawQuery|prepare|transaction)\b/i, weight: 10, label: 'Database or query logic touched', detail: 'Check parameterisation, migrations and rollback.' },
  { id: 'input', re: /\b(?:parse|decode|deserialize|fromJSON|JSON\.parse|eval|exec|innerHTML|dangerouslySetInnerHTML|readFile|upload|unmarshal)\b/i, weight: 9, label: 'Parsing or untrusted input touched', detail: 'Check bounds, size limits and hostile input.' },
  { id: 'async', re: /\b(?:await|Promise|async|setTimeout|setInterval|queueMicrotask|requestAnimationFrame|AbortController)\b/, weight: 6, label: 'Asynchronous control flow changed', detail: 'Check ordering, cancellation and unhandled rejection.' },
  { id: 'state', re: /\b(?:useState|useReducer|store|dispatch|subscribe|emit|publish|mutex|lock|semaphore)\b/, weight: 6, label: 'Shared or reactive state changed', detail: 'Check stale closures, races and cleanup.' },
  { id: 'storage', re: /\b(?:localStorage|sessionStorage|indexedDB|IDB|OPFS|cache|quota|persist|snapshot|migrate)\b/, weight: 8, label: 'Persistence or cache format changed', detail: 'Check old data, quota, corruption recovery and wipe paths.' },
  { id: 'network', re: /\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|http|https|url|origin|cors|csp)\b/i, weight: 6, label: 'Network or origin boundary touched', detail: 'Check CSP, offline behaviour and error handling.' },
  { id: 'worker', re: /\b(?:Worker|MessageChannel|postMessage|Comlink|SharedArrayBuffer|Atomics)\b/, weight: 8, label: 'Worker or cross-thread boundary changed', detail: 'Check serialisation, startup failure and teardown.' },
  { id: 'fs', re: /\b(?:readFile|writeFile|unlink|rmdir|mkdir|rename|fs\.|node:fs|Blob|File|stream)\b/, weight: 7, label: 'Filesystem or stream handling touched', detail: 'Check path traversal, partial writes and permissions.' },
  { id: 'regex', re: /new\s+RegExp|\.match\(|\.replace\(\/|\.exec\(/, weight: 4, label: 'Regular expression logic changed', detail: 'Check catastrophic backtracking and escaping.' },
  { id: 'loop', re: /\b(?:for|while|forEach|map|reduce|filter)\b/, weight: 2, label: 'Iteration or collection logic changed', detail: 'Check empty inputs and complexity bounds.' },
  { id: 'dates', re: /\b(?:Date|now\(\)|toISOString|timezone|locale|Intl)\b/, weight: 3, label: 'Date, time or locale logic touched', detail: 'Check time zones and deterministic tests.' },
  { id: 'numbers', re: /\b(?:Math\.|round|floor|ceil|toFixed|parseInt|parseFloat|Number\()\b/, weight: 2, label: 'Numeric conversion or rounding changed', detail: 'Check NaN, infinity and boundary values.' },
];

export const PERF_HINTS: Array<{ re: RegExp; detail: string }> = [
  { re: /\b(?:memo|useMemo|useCallback|React\.memo|cache|LRU|memoise|memoize)\b/i, detail: 'caching or memoisation' },
  { re: /\b(?:batch|queue|debounce|throttle|idle|requestIdleCallback|scheduler)\b/i, detail: 'work scheduling or batching' },
  { re: /\b(?:virtual|virtualise|virtualize|windowed|viewport|IntersectionObserver|ResizeObserver)\b/i, detail: 'virtualised or viewport work' },
  { re: /\b(?:lazy|dynamic import|import\(|prefetch|preload|code-split|splitChunks)\b/i, detail: 'lazy loading or code splitting' },
  { re: /\b(?:TypedArray|Uint8Array|Int32Array|ArrayBuffer|SharedArrayBuffer|WebAssembly|WASM|worker|OffscreenCanvas)\b/, detail: 'low-level or off-main-thread work' },
  { re: /\b(?:stream|ReadableStream|WritableStream|TransformStream|chunk|slice)\b/, detail: 'streaming or chunked processing' },
];

export const SECURITY_HINTS: Array<{ re: RegExp; detail: string }> = [
  { re: /\b(?:sanitize|sanitise|escapeHtml|escapeHTML|encodeURIComponent|textContent|createTextNode)\b/, detail: 'output sanitisation' },
  { re: /\b(?:validate|validateInput|isValid|assert|schema|zod|yup|joi)\b/i, detail: 'input validation' },
  { re: /\b(?:csrf|sameSite|httpOnly|secure|origin|allowlist|allowList|CSP|Content-Security-Policy)\b/i, detail: 'origin or policy restriction' },
  { re: /\b(?:timingSafeEqual|constantTime|bcrypt|argon2|scrypt|pbkdf2|randomBytes|crypto\.subtle)\b/i, detail: 'safe credential handling' },
  { re: /\b(?:redact|maskSecret|scrub|secret)\b/i, detail: 'secret redaction' },
  { re: /\b(?:Path\.resolve|path\.normalize|basename|realpath|preventTraversal|\.\.\/)\b/, detail: 'path normalisation' },
];

export const VALIDATION_PATTERNS: RegExp[] = [
  /\bif\s*\([^)]*(?:length|size|count|index|limit|max|min|range|bounds)/i,
  /\b(?:typeof|instanceof|Array\.isArray|Number\.isFinite|Number\.isNaN)\b/,
  /[?&]{2}|\?\./,
  /\b(?:try|catch|finally|throw|reject|rejectWith|Result|Either|Option)\b/,
  /\b(?:assert|invariant|requireNonNull|checkNotNull|guard)\b/i,
];

export const ERROR_HANDLING_PATTERNS: RegExp[] = [
  /\btry\s*\{/, /\bcatch\s*(?:\(|\{)/, /\bfinally\s*\{/, /\bthrow\b/, /\bexcept\b/, /\braise\b/, /\brescue\b/,
  /\berr\s*!=\s*nil\b/, /\bif\s+err\b/, /\bResult</, /\bunwrap_or\b/, /\?;?\s*$/, /\bPromise\.(?:reject|allSettled)\b/,
  /\b(?:error|err|failure|failed)\b/i,
];

export const ASYNC_PATTERNS: RegExp[] = [
  /\basync\b/, /\bawait\b/, /\.then\s*\(/, /\.catch\s*\(/, /new\s+Promise\b/, /Promise\.(?:all|race|any|allSettled|resolve|reject)\b/,
  /\.subscribe\s*\(/, /yield\b/, /\bgo\s+func\b/, /tokio::/, /\basync\s+fn\b/, /spawn\b/,
];

export function normalizeWhitespace(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

export function stripQuotes(s: string): string {
  const t = s.trim();
  if (t.length >= 2 && ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")) || (t.startsWith('`') && t.endsWith('`')))) {
    return t.slice(1, -1);
  }
  return t;
}

export function splitIdentifier(name: string): string[] {
  if (!name) return [];
  const s = name.replace(/^[_.$]+|[_.$]+$/g, '');
  if (!s) return [];
  const parts = s
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/);
  return parts.map((p) => p.toLowerCase()).filter(Boolean);
}

export function humanizeIdentifier(name: string): string {
  const parts = splitIdentifier(name);
  if (!parts.length) return name;
  return parts
    .map((p, i) => {
      if (DOMAIN_ACRONYMS[p]) return DOMAIN_ACRONYMS[p]!;
      if (i === 0) return p;
      return p;
    })
    .join(' ');
}

export function titleCase(s: string): string {
  return s
    .split(/(\s+)/)
    .map((w) => {
      const lower = w.toLowerCase();
      if (DOMAIN_ACRONYMS[lower]) return DOMAIN_ACRONYMS[lower]!;
      return w ? w[0]!.toUpperCase() + w.slice(1) : w;
    })
    .join('');
}

export function kebabCase(s: string): string {
  return splitIdentifier(s).join('-');
}

export function snakeCase(s: string): string {
  return splitIdentifier(s).join('_');
}

export function pluralize(word: string, count: number): string {
  if (count === 1) return word;
  if (/[^aeiou]y$/i.test(word)) return word.slice(0, -1) + 'ies';
  if (/(?:s|x|z|ch|sh)$/i.test(word)) return word + 'es';
  if (/[^s]$/i.test(word)) return word + 's';
  return word;
}

export function countPhrase(n: number, singular: string, plural?: string): string {
  return `${n} ${n === 1 ? singular : (plural ?? pluralize(singular, 2))}`;
}

export function firstSentence(text: string, max = 160): string {
  const flat = normalizeWhitespace(text).replace(/^[-*#>\s]+/, '');
  if (!flat) return '';
  const m = /^(.{1,160}?[.!?])(?:\s|$)/.exec(flat);
  const cut = m ? m[1]! : flat;
  if (cut.length <= max) return cut;
  const slice = cut.slice(0, max - 1);
  const lastSpace = slice.lastIndexOf(' ');
  return (lastSpace > max * 0.6 ? slice.slice(0, lastSpace) : slice) + '...';
}

export function trimToLength(text: string, max: number): string {
  const flat = normalizeWhitespace(text);
  if (flat.length <= max) return flat;
  const slice = flat.slice(0, Math.max(1, max - 1));
  const space = slice.lastIndexOf(' ');
  return (space > max * 0.55 ? slice.slice(0, space) : slice).replace(/[,;:.\-]+$/, '') + '...';
}

export function truncateMiddle(text: string, max: number): string {
  if (text.length <= max) return text;
  const side = Math.max(2, Math.floor((max - 3) / 2));
  return `${text.slice(0, side)}...${text.slice(text.length - side)}`;
}

export function quoteList(items: string[], max = 4): string {
  const shown = items.slice(0, max);
  const extra = items.length - shown.length;
  if (!shown.length) return '';
  if (shown.length === 1) return shown[0]!;
  return shown.slice(0, -1).join(', ') + ' and ' + shown[shown.length - 1]! + (extra > 0 ? ` (+${extra} more)` : '');
}

export function uniqueBy<T>(items: T[], key: (item: T) => string): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    const k = key(item);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(item);
  }
  return out;
}

export function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

export function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

export function riskGrade(score: number): 'low' | 'medium' | 'high' | 'critical' {
  if (score >= 70) return 'critical';
  if (score >= 45) return 'high';
  if (score >= 22) return 'medium';
  return 'low';
}

export function detectFrameworks(paths: string[], packageJsonTexts: string[], allText: string): FrameworkHit[] {
  const hits: FrameworkHit[] = [];
  const add = (name: string, kind: FrameworkHit['kind'], evidence: string, confidence: FrameworkHit['confidence']): void => {
    if (!hits.some((h) => h.name === name)) hits.push({ name, kind, evidence, confidence });
  };
  const names = paths.map((p) => (p.split(/[\\/]/).pop() ?? '').toLowerCase());
  const joined = packageJsonTexts.join('\n');
  const hasDep = (dep: string): boolean => new RegExp(`["']${dep.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["']\\s*:`).test(joined);
  if (hasDep('react') || paths.some((p) => /\.(?:tsx|jsx)$/i.test(p))) add('React', 'frontend', hasDep('react') ? 'package.json dependency' : 'JSX/TSX files', hasDep('react') ? 'high' : 'medium');
  if (hasDep('next')) add('Next.js', 'frontend', 'package.json dependency', 'high');
  if (hasDep('vue')) add('Vue', 'frontend', 'package.json dependency', 'high');
  if (hasDep('svelte')) add('Svelte', 'frontend', 'package.json dependency', 'high');
  if (hasDep('vite')) add('Vite', 'build', 'package.json dependency', 'high');
  if (hasDep('webpack')) add('Webpack', 'build', 'package.json dependency', 'high');
  if (hasDep('typescript')) add('TypeScript', 'language', 'package.json dependency', 'high');
  if (hasDep('vitest')) add('Vitest', 'test', 'package.json dependency', 'high');
  if (hasDep('jest')) add('Jest', 'test', 'package.json dependency', 'high');
  if (hasDep('@playwright/test') || hasDep('playwright')) add('Playwright', 'test', 'package.json dependency', 'high');
  if (hasDep('express')) add('Express', 'backend', 'package.json dependency', 'high');
  if (hasDep('fastify')) add('Fastify', 'backend', 'package.json dependency', 'high');
  if (hasDep('koa')) add('Koa', 'backend', 'package.json dependency', 'high');
  if (hasDep('@nestjs/core')) add('NestJS', 'backend', 'package.json dependency', 'high');
  if (hasDep('electron')) add('Electron', 'frontend', 'package.json dependency', 'high');
  if (hasDep('django') || /from django\b/.test(allText)) add('Django', 'backend', 'import or dependency evidence', 'high');
  if (/from flask\b|import flask\b/.test(allText)) add('Flask', 'backend', 'Python import', 'high');
  if (/from fastapi\b|import fastapi\b/.test(allText)) add('FastAPI', 'backend', 'Python import', 'high');
  if (/from pandas\b|import pandas\b/.test(allText)) add('pandas', 'language', 'Python import', 'medium');
  if (/from numpy\b|import numpy\b/.test(allText)) add('NumPy', 'language', 'Python import', 'medium');
  if (/from torch\b|import torch\b/.test(allText)) add('PyTorch', 'language', 'Python import', 'medium');
  if (/from sqlalchemy\b/.test(allText)) add('SQLAlchemy', 'backend', 'Python import', 'high');
  if (/\buse\s+actix_web\b/.test(allText)) add('Actix Web', 'backend', 'Rust use statement', 'high');
  if (/\buse\s+axum\b/.test(allText)) add('Axum', 'backend', 'Rust use statement', 'high');
  if (/\buse\s+rocket\b/.test(allText)) add('Rocket', 'backend', 'Rust use statement', 'high');
  if (/\buse\s+tokio\b/.test(allText)) add('Tokio', 'language', 'Rust use statement', 'medium');
  if (/github\.com\/gin-gonic\/gin/.test(allText)) add('Gin', 'backend', 'Go import', 'high');
  if (/github\.com\/gofiber\/fiber/.test(allText)) add('Fiber', 'backend', 'Go import', 'high');
  if (/github\.com\/spf13\/cobra/.test(allText)) add('Cobra', 'backend', 'Go import', 'high');
  if (/\brequire\s+['"]rails['"]|Rails\.application/.test(allText) || hasDep('rails')) add('Ruby on Rails', 'backend', 'Rails evidence', 'high');
  if (/\b(?:describe|it|test)\s+['"`]/.test(allText) && names.some((n) => /\.(?:test|spec)\./.test(n))) add('Jest-style tests', 'test', 'test file syntax', 'medium');
  if (/\[\.\.\.\]/.test(allText) && paths.some((p) => p.endsWith('.py'))) add('pytest', 'test', 'Python test conventions', 'low');
  if (paths.some((p) => /(^|\/)CMakeLists\.txt$/i.test(p)) || /\bcmake_minimum_required\b/.test(allText)) add('CMake', 'build', 'CMakeLists.txt', 'high');
  if (paths.some((p) => /(^|\/)Cargo\.toml$/i.test(p))) add('Cargo', 'build', 'Cargo.toml', 'high');
  if (paths.some((p) => /(^|\/)go\.mod$/i.test(p))) add('Go modules', 'build', 'go.mod', 'high');
  if (paths.some((p) => /(^|\/)Gemfile$/i.test(p))) add('Bundler', 'build', 'Gemfile', 'high');
  if (paths.some((p) => /(^|\/)Makefile$/i.test(p))) add('Make', 'build', 'Makefile', 'high');
  return hits.sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
}

export function classifyFileNamePurpose(path: string): string {
  const base = (path.split(/[\\/]/).pop() ?? '').toLowerCase();
  if (/^readme/.test(base)) return 'project overview';
  if (/^license|^licence|^copying/.test(base)) return 'licence';
  if (/^changelog|^changes|^history/.test(base)) return 'change history';
  if (/^contributing/.test(base)) return 'contribution guide';
  if (/^package\.json$/.test(base)) return 'Node package manifest';
  if (/^tsconfig/.test(base)) return 'TypeScript configuration';
  if (/^(?:vite|webpack|rollup|esbuild)\.config/.test(base)) return 'bundler configuration';
  if (/^(?:playwright|vitest|jest|cypress)\.config/.test(base)) return 'test configuration';
  if (/^dockerfile|^compose\.ya?ml$/.test(base)) return 'container definition';
  if (/^cargo\.toml$/.test(base)) return 'Rust package manifest';
  if (/^go\.mod$/.test(base)) return 'Go module definition';
  if (/^pyproject\.toml$|^requirements\.txt$|^setup\.(?:py|cfg)$/.test(base)) return 'Python package manifest';
  if (/^gemfile$/.test(base)) return 'Ruby dependency manifest';
  if (/^makefile$/.test(base)) return 'build recipe';
  if (/^cmakelists\.txt$/.test(base)) return 'CMake build definition';
  if (/^\.env/.test(base)) return 'environment defaults';
  if (/^\.gitignore$|^\.gitattributes$|^\.editorconfig$/.test(base)) return 'repository configuration';
  if (/\.d\.ts$/.test(base)) return 'TypeScript declarations';
  if (/\.(?:test|spec)\.[^.]+$/.test(base)) return 'test suite';
  if (/\.(?:stories|story)\.[^.]+$/.test(base)) return 'component stories';
  if (/\.(?:md|mdx|markdown)$/.test(base)) return 'documentation page';
  return 'source file';
}

export function confidenceLabel(score: number, gap: number): 'low' | 'medium' | 'high' {
  if (score >= 6 && gap >= 3) return 'high';
  if (score >= 3 && gap >= 1.2) return 'medium';
  return 'low';
}

export function intentFromType(type: string): ChangeIntent {
  switch (type) {
    case 'feat': return 'feature';
    case 'fix': return 'bugfix';
    case 'perf': return 'performance';
    case 'refactor': return 'refactor';
    case 'docs': return 'documentation';
    case 'test': return 'testing';
    case 'style': return 'styling';
    case 'build': return 'build';
    case 'ci': return 'configuration';
    case 'chore': return 'cleanup';
    case 'revert': return 'cleanup';
    default: return 'other';
  }
}

export function conventionalTypeForIntent(intent: ChangeIntent): string {
  return CONVENTIONAL_TYPES[intent] ?? 'chore';
}

export function scopeFromPaths(paths: string[], layers: LayerKind[]): string | undefined {
  if (!paths.length) return undefined;
  const dir = commonDir(paths);
  const last = dir ? dir.split('/').pop() : '';
  if (last && !['src', 'lib', 'app', 'home', 'user', 'main', 'tests', 'test'].includes(last.toLowerCase())) {
    return last.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 24) || undefined;
  }
  const counts = new Map<string, number>();
  for (const l of layers) {
    if (l === 'unknown' || l === 'test' || l === 'docs') continue;
    counts.set(l, (counts.get(l) ?? 0) + 1);
  }
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
  return top && top[1] >= Math.max(1, Math.ceil(paths.length / 2)) ? top[0].slice(0, 24) : undefined;
}

export function extractKeywords(text: string, limit = 12): string[] {
  const counts = new Map<string, number>();
  for (const m of text.matchAll(/[A-Za-z][A-Za-z0-9_-]{2,}/g)) {
    const w = m[0].toLowerCase();
    if (STOP_WORDS.has(w) || w.length < 3) continue;
    counts.set(w, (counts.get(w) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit).map(([w]) => w);
}

export function phrasesIn(text: string, words: string[]): string[] {
  const lower = text.toLowerCase();
  return words.filter((w) => lower.includes(w.toLowerCase()));
}

export function safeJsonParse<T>(text: string, fallback: T): T {
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

export function packageNameFromPath(path: string): string | undefined {
  const m = /(?:^|\/)(?:packages|libs|apps|modules|plugins)\/([^/]+)\//.exec(path.replace(/\\/g, '/'));
  return m ? m[1] : undefined;
}

export function looksLikeTestName(name: string): boolean {
  return /^(?:test|it|describe|should|\s*#\[test\]|\s*func Test|\s*def test_|\s*@Test)/i.test(name.trim());
}

export function summarizeList(items: string[], max = 3): string {
  if (!items.length) return '';
  if (items.length <= max) return quoteList(items, max);
  return `${items.slice(0, max).join(', ')} (+${items.length - max} more)`;
}

export function joinNatural(items: string[]): string {
  if (!items.length) return '';
  if (items.length === 1) return items[0]!;
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(', ')}, and ${items[items.length - 1]}`;
}
