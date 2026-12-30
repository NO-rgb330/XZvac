/**
 * Smart file-type detection for the Notepad tab. Shared by the core worker (which
 * annotates text files in the VFS) and the UI (which picks the Shiki grammar to load).
 * Pure string logic: no dependencies, no network, no grammar bundles.
 */

export type LanguageConfidence = 'high' | 'medium' | 'low';
export type LanguageSource = 'filename' | 'extension' | 'content' | 'fallback';

export interface DetectedLanguage {
  id: string;
  label: string;
  confidence: LanguageConfidence;
  source: LanguageSource;
}

export interface LanguageDef {
  id: string;
  label: string;
  extensions: readonly string[];
  filenames?: readonly string[];
}

/** Plain text is the fallback; it has no grammar and never triggers a Shiki load. */
export const PLAIN_TEXT: DetectedLanguage = { id: 'text', label: 'Plain text', confidence: 'low', source: 'fallback' };

export const LANGUAGES: readonly LanguageDef[] = [
  { id: 'text', label: 'Plain text', extensions: ['txt', 'text', 'log'] },
  { id: 'html', label: 'HTML', extensions: ['html', 'htm', 'xhtml'] },
  { id: 'javascript', label: 'JavaScript', extensions: ['js', 'mjs', 'cjs'] },
  { id: 'typescript', label: 'TypeScript', extensions: ['ts', 'mts', 'cts'] },
  { id: 'tsx', label: 'TSX', extensions: ['tsx'] },
  { id: 'jsx', label: 'JSX', extensions: ['jsx'] },
  { id: 'css', label: 'CSS', extensions: ['css'] },
  { id: 'scss', label: 'SCSS', extensions: ['scss'] },
  { id: 'sass', label: 'Sass', extensions: ['sass'] },
  { id: 'less', label: 'Less', extensions: ['less'] },
  { id: 'stylus', label: 'Stylus', extensions: ['styl'] },
  { id: 'python', label: 'Python', extensions: ['py', 'pyw', 'pyi'] },
  { id: 'c', label: 'C', extensions: ['c', 'h'] },
  { id: 'cpp', label: 'C++', extensions: ['cpp', 'cc', 'cxx', 'c++', 'hpp', 'hh', 'hxx', 'h++', 'ino'] },
  { id: 'objective-c', label: 'Objective-C', extensions: ['m'] },
  { id: 'objective-cpp', label: 'Objective-C++', extensions: ['mm'] },
  { id: 'markdown', label: 'Markdown', extensions: ['md', 'markdown', 'mkd'] },
  { id: 'mdx', label: 'MDX', extensions: ['mdx'] },
  { id: 'ruby', label: 'Ruby', extensions: ['rb', 'rake', 'gemspec', 'ru'], filenames: ['gemfile', 'rakefile'] },
  { id: 'go', label: 'Go', extensions: ['go'], filenames: ['go.mod', 'go.sum'] },
  { id: 'rust', label: 'Rust', extensions: ['rs'] },
  { id: 'json', label: 'JSON', extensions: ['json', 'geojson', 'webmanifest'] },
  { id: 'jsonc', label: 'JSON with comments', extensions: ['jsonc', 'json5'] },
  { id: 'yaml', label: 'YAML', extensions: ['yml', 'yaml'] },
  { id: 'toml', label: 'TOML', extensions: ['toml'], filenames: ['cargo.toml'] },
  { id: 'ini', label: 'INI', extensions: ['ini', 'cfg', 'conf', 'properties', 'editorconfig'] },
  { id: 'xml', label: 'XML', extensions: ['xml', 'xsl', 'xslt', 'xsd', 'svg', 'plist', 'csproj', 'props', 'targets'] },
  { id: 'shellscript', label: 'Shell', extensions: ['sh', 'bash', 'zsh', 'ksh', 'fish'], filenames: ['.bashrc', '.bash_profile', '.bash_aliases', '.zshrc', '.zprofile', '.profile', '.kshrc'] },
  { id: 'powershell', label: 'PowerShell', extensions: ['ps1', 'psm1', 'psd1'] },
  { id: 'bat', label: 'Batch', extensions: ['bat', 'cmd'] },
  { id: 'sql', label: 'SQL', extensions: ['sql'] },
  { id: 'java', label: 'Java', extensions: ['java', 'jsp'] },
  { id: 'kotlin', label: 'Kotlin', extensions: ['kt', 'kts'] },
  { id: 'swift', label: 'Swift', extensions: ['swift'] },
  { id: 'php', label: 'PHP', extensions: ['php', 'phtml', 'php3', 'php5'] },
  { id: 'csharp', label: 'C#', extensions: ['cs', 'csx'] },
  { id: 'lua', label: 'Lua', extensions: ['lua'] },
  { id: 'vue', label: 'Vue', extensions: ['vue'] },
  { id: 'svelte', label: 'Svelte', extensions: ['svelte'] },
  { id: 'docker', label: 'Dockerfile', extensions: ['dockerfile'], filenames: ['dockerfile', 'containerfile'] },
  { id: 'diff', label: 'Diff', extensions: ['diff', 'patch'] },
  { id: 'graphql', label: 'GraphQL', extensions: ['graphql', 'gql'] },
  { id: 'dart', label: 'Dart', extensions: ['dart'] },
  { id: 'perl', label: 'Perl', extensions: ['pl', 'pm', 't'] },
  { id: 'r', label: 'R', extensions: ['r'] },
  { id: 'scala', label: 'Scala', extensions: ['scala', 'sc'] },
  { id: 'haskell', label: 'Haskell', extensions: ['hs', 'lhs'] },
  { id: 'zig', label: 'Zig', extensions: ['zig'] },
  { id: 'elixir', label: 'Elixir', extensions: ['ex', 'exs'] },
  { id: 'erlang', label: 'Erlang', extensions: ['erl', 'hrl'] },
  { id: 'clojure', label: 'Clojure', extensions: ['clj', 'cljs', 'cljc', 'edn'] },
  { id: 'groovy', label: 'Groovy', extensions: ['groovy', 'gradle'] },
  { id: 'julia', label: 'Julia', extensions: ['jl'] },
  { id: 'nim', label: 'Nim', extensions: ['nim'] },
  { id: 'ocaml', label: 'OCaml', extensions: ['ml', 'mli'] },
  { id: 'fsharp', label: 'F#', extensions: ['fs', 'fsi', 'fsx'] },
  { id: 'elm', label: 'Elm', extensions: ['elm'] },
  { id: 'tcl', label: 'Tcl', extensions: ['tcl'] },
  { id: 'viml', label: 'Vim script', extensions: ['vim'], filenames: ['.vimrc'] },
  { id: 'jq', label: 'jq', extensions: ['jq'] },
  { id: 'handlebars', label: 'Handlebars', extensions: ['hbs', 'handlebars'] },
  { id: 'jinja', label: 'Jinja', extensions: ['jinja', 'jinja2', 'j2'] },
  { id: 'astro', label: 'Astro', extensions: ['astro'] },
  { id: 'blade', label: 'Blade', extensions: ['blade.php'] },
  { id: 'erb', label: 'ERB', extensions: ['erb'] },
  { id: 'haml', label: 'Haml', extensions: ['haml'] },
  { id: 'pug', label: 'Pug', extensions: ['pug', 'jade'] },
  { id: 'makefile', label: 'Makefile', extensions: ['mk', 'mak'], filenames: ['makefile', 'gnumakefile'] },
  { id: 'cmake', label: 'CMake', extensions: ['cmake'], filenames: ['cmakelists.txt'] },
  { id: 'nginx', label: 'Nginx', extensions: ['nginxconf'], filenames: ['nginx.conf'] },
  { id: 'hcl', label: 'HCL', extensions: ['tf', 'tfvars', 'hcl'] },
  { id: 'prisma', label: 'Prisma', extensions: ['prisma'] },
  { id: 'solidity', label: 'Solidity', extensions: ['sol'] },
  { id: 'proto', label: 'Protocol Buffers', extensions: ['proto'] },
  { id: 'dotenv', label: 'dotenv', extensions: ['env'], filenames: ['.env'] },
];

const LABELS = new Map<string, string>(LANGUAGES.map((l) => [l.id, l.label]));
const BY_EXT = new Map<string, LanguageDef>();
const BY_NAME = new Map<string, LanguageDef>();

for (const def of LANGUAGES) {
  for (const ext of def.extensions) if (!BY_EXT.has(ext)) BY_EXT.set(ext, def);
  for (const name of def.filenames ?? []) if (!BY_NAME.has(name)) BY_NAME.set(name, def);
}

export function languageLabel(id: string): string {
  return LABELS.get(id) ?? 'Plain text';
}

export function isKnownLanguage(id: string): boolean {
  return id === 'text' || LABELS.has(id);
}

interface ContentHit {
  id: string;
  confidence: LanguageConfidence;
}

const SAMPLE_LIMIT = 8192;

function hit(id: string, confidence: LanguageConfidence = 'medium'): ContentHit {
  return { id, confidence };
}

function shebangHit(firstLine: string): ContentHit | undefined {
  if (!firstLine.startsWith('#!')) return undefined;
  const line = firstLine.toLowerCase();
  if (/\bpython[0-9.]*\b/.test(line)) return hit('python', 'high');
  if (/\bnode(js)?\b/.test(line)) return hit('javascript', 'high');
  if (/\bruby\b/.test(line)) return hit('ruby', 'high');
  if (/\b(?:ba|z|da|k)?sh\b/.test(line)) return hit('shellscript', 'high');
  if (/\bperl\b/.test(line)) return hit('perl', 'high');
  if (/\bphp\b/.test(line)) return hit('php', 'high');
  if (/\blua\b/.test(line)) return hit('lua', 'high');
  if (/\bdeno\b|\bbun\b/.test(line)) return hit('typescript', 'medium');
  if (/\bawk\b/.test(line)) return hit('shellscript', 'medium');
  return undefined;
}

/** Content-only heuristics. Runs on the first ~8 KB so it is cheap on huge files. */
export function detectLanguageFromContent(sample: string): ContentHit | undefined {
  const s = sample.replace(/^\uFEFF/, '');
  if (!s || s.includes('\u0000')) return undefined;
  const firstLine = s.slice(0, s.indexOf('\n') === -1 ? s.length : s.indexOf('\n')).trim();

  const shebang = shebangHit(firstLine);
  if (shebang) return shebang;

  if (/^\s*<\?php\b/i.test(s)) return hit('php', 'high');
  if (/^\s*<!doctype\s+html\b/i.test(s) || /^\s*<html[\s>]/i.test(s)) return hit('html', 'high');
  if (/^\s*<\?xml\b/i.test(s)) return hit('xml', 'high');
  if (/^\s*(?:diff --git\b|---\s+\S[^\n]*\n\+\+\+\s+\S)/m.test(s)) {
    if (/^diff --git /m.test(s) || (/^--- /m.test(s) && /^\+\+\+ /m.test(s) && /^@@ /m.test(s))) return hit('diff', 'high');
  }

  if (/\b@interface\b|\b@implementation\b|^\s*#import\s+[<"]/m.test(s)) return hit('objective-c', 'high');

  if (/^\s*FROM\s+\S+/m.test(s) && /^\s*(?:RUN|CMD|COPY|ENTRYPOINT|WORKDIR)\s+/m.test(s)) return hit('docker', 'high');
  if (/^\s*@echo\s+off\b/im.test(s) || (/^\s*(?:echo|set)\s+.*%/im.test(s) && /^\s*(?:if|goto|call)\b/im.test(s))) return hit('bat', 'high');

  if (/<template[\s>]/i.test(s) && /<script[\s>]/i.test(s)) return hit('vue', 'high');
  if (/^\s*<script[\s>]/im.test(s) && /<style[\s>]|<template[\s>]/i.test(s)) return hit('svelte', 'medium');
  if (/^\s*<(?:!doctype\s+html|html|head|body|div|section|main|article|header|footer|nav|p|span|a|ul|ol|li|table|form|script|style)\b/im.test(s) && /<\/[a-z][\w-]*>/i.test(s)) {
    return hit('html', 'medium');
  }

  if (/^\s*(?:package\s+[\w.]+\s*;|import\s+java\.[\w.*]+\s*;)/m.test(s) || (/\bpublic\s+(?:final\s+)?class\s+\w+/.test(s) && /\bpublic\s+static\s+void\s+main\s*\(/.test(s))) {
    return hit('java', 'high');
  }
  if (/^\s*using\s+System(?:\.[\w.]+)*\s*;/m.test(s) || (/\bnamespace\s+[\w.]+\s*\{/.test(s) && /\bConsole\.WriteLine\s*\(/.test(s))) {
    return hit('csharp', 'high');
  }
  if (/^\s*import\s+['"]package:[\w/]+['"]/m.test(s) || (/\bvoid\s+main\s*\(\s*\)/.test(s) && /\bfinal\s+\w+\s+\w+\s*=/.test(s))) {
    return hit('dart', 'medium');
  }
  if (/^\s*package\s+[a-z_]\w*\s*$/m.test(s) && /^\s*func\s+(?:\([^)]*\)\s*)?\w+\s*\(/m.test(s)) return hit('go', 'high');
  if (/^\s*use\s+std::/m.test(s) || /\bfn\s+main\s*\(\s*\)/.test(s) || /^\s*(?:pub\s+)?(?:fn|struct|enum|impl|trait)\s+\w+/m.test(s)) return hit('rust', 'medium');
  if (/^\s*\{[\s\S]*"[^"\n]+"\s*:[\s\S]*\}\s*$/.test(s)) return hit('json', 'medium');
  if (/^\s*\[[\s\S]*"[^"\n]+"\s*:[\s\S]*\]\s*$/.test(s)) return hit('json', 'medium');

  if (
    /^\s*def\s+\w+\s*\([^)]*\)\s*(?:->\s*[^:\n]+)?:\s*$/m.test(s) ||
    /^\s*from\s+[\w.]+\s+import\s+/m.test(s) ||
    /^\s*if\s+__name__\s*==\s*['"]__main__['"]\s*:/m.test(s) ||
    (/^\s*import\s+[\w.]+(?:\s+as\s+\w+)?\s*$/m.test(s) && /^\s*(?:class|def)\s+\w+[^\n]*:\s*$/m.test(s)) ||
    (/^\s*(?:elif|except)\b[^\n]*:\s*$/m.test(s) && /^\s*(?:def|class)\s+\w+/m.test(s))
  ) {
    return hit('python', 'high');
  }
  if (/^\s*def\s+[\w!?=]+(?:\([^)]*\))?\s*$/m.test(s) && /^\s*end\s*$/m.test(s) && /^\s*(?:require|require_relative|puts|attr_\w+)\b|^\s*class\s+\w+\s*<\s*\w+/m.test(s)) {
    return hit('ruby', 'medium');
  }
  if (/^\s*(?:function\s+\w+|local\s+function\s+\w+)/m.test(s) && /\bend\b/.test(s) && /\blocal\s+\w+\s*=/.test(s)) {
    return hit('lua', 'medium');
  }
  if (/^\s*(?:use\s+strict\s*;|use\s+warnings\s*;)/m.test(s) && /\bmy\s+[$@%]\w+/.test(s)) return hit('perl', 'medium');
  if (/^\s*defmodule\s+[\w.]+/.test(s) || /^\s*defp?\s+\w+.*\bdo\s*$/m.test(s)) return hit('elixir', 'medium');
  if (/^\s*-module\s*\(/m.test(s)) return hit('erlang', 'medium');
  if (/^\s*\(defn?-?\s+[\w-]+/m.test(s)) return hit('clojure', 'medium');
  if (/^\s*const\s+\w+\s*=\s*@import\s*\(/m.test(s)) return hit('zig', 'medium');
  if (/^\s*main\s*::\s*IO\s*\(\s*\)/m.test(s) || /^\s*module\s+[A-Z]\w*\s+where\s*$/m.test(s)) return hit('haskell', 'medium');
  if (/^\s*object\s+\w+\s+(?:extends\s+\w+|with\s+\w+)/m.test(s) || /^\s*import\s+scala\./m.test(s)) return hit('scala', 'medium');
  if (/^\s*let\s+\w+\s*<-/.test(s) || /^\s*open\s+[A-Z]\w*\s*$/m.test(s)) return hit('ocaml', 'low');
  if (/^\s*import\s+(?:Foundation|UIKit|SwiftUI|AppKit)\b/m.test(s) || (/\bfunc\s+\w+\s*\(/.test(s) && /\blet\s+\w+\s*:\s*[A-Z]\w*/.test(s) && /->/.test(s))) {
    return hit('swift', 'medium');
  }
  if (/\bfun\s+main\s*\(/.test(s) || (/\bfun\s+\w+\s*\(/.test(s) && /\bval\s+\w+/.test(s))) return hit('kotlin', 'medium');

  if (/^\s*#\s*include\s*[<"]/m.test(s)) {
    if (/\bstd::|^\s*template\s*<|^\s*namespace\s+\w+|^\s*class\s+\w+/m.test(s)) return hit('cpp', 'medium');
    return hit('c', 'medium');
  }

  if (/^\s*#include\s+[<"]/m.test(s)) return hit('c', 'low');

  if (
    /^\s*class\s+\w+(?:\s+extends\s+\w+)?\s*\{/m.test(s) &&
    /^\s*(?:constructor|public|private|protected)\s+\w*\s*\(/m.test(s)
  ) {
    if (/:\s*(?:string|number|boolean|void|unknown|any)\b/.test(s) || /^\s*(?:public|private|protected|readonly)\s+\w+\s*:/.test(s)) return hit('typescript', 'medium');
    return hit('javascript', 'medium');
  }

  const tsHints = /^\s*(?:export\s+)?(?:interface|type|enum)\s+\w+/m.test(s) || /:\s*(?:string|number|boolean|void|unknown|any|never)\b/.test(s) || /^\s*import\s+type\s+/m.test(s);
  const jsHints = /\b(?:const|let|var)\s+\w+\s*=|\bfunction\s+\w*\s*\(|=>|\bmodule\.exports\b|\brequire\s*\(|\bexport\s+(?:default|const|function|class)\b/.test(s);
  if (tsHints && (jsHints || /^\s*(?:export\s+)?(?:interface|type|enum)\s+\w+/m.test(s))) return hit('typescript', 'medium');
  if (jsHints) return hit('javascript', 'medium');

  if (/^\s*@(?:media|import|keyframes|font-face|supports|layer)\b/m.test(s) || /^[.#]?[A-Za-z][\w-]*(?:\s+[.#]?[A-Za-z][\w-]*)*\s*\{\s*[^}\n]*:[^}\n]*;?/m.test(s)) {
    if (/^\s*\$[\w-]+\s*:/m.test(s) || /@(?:mixin|include|extend)\b/.test(s)) return hit('scss', 'medium');
    return hit('css', 'medium');
  }
  if (/^\s*\$[\w-]+\s*:/m.test(s) && /^\s*[.#&][\w-]+\s*\{/m.test(s)) return hit('scss', 'medium');

  if (/^\s*(?:SELECT\s+[\s\S]{0,400}?\s+FROM|INSERT\s+INTO|UPDATE\s+\w+\s+SET|CREATE\s+(?:TABLE|DATABASE|INDEX|VIEW)|DELETE\s+FROM|ALTER\s+TABLE)\b/im.test(s)) {
    return hit('sql', 'medium');
  }
  if (/^\s*(?:type\s+Query|schema\s*\{|input\s+\w+\s*\{|scalar\s+\w+|interface\s+\w+\s*\{)/m.test(s)) return hit('graphql', 'medium');

  if (/^\s*#!\/|^\s*(?:echo|export\s+\w+=|fi\b|done\b|set\s+-[euxo]|if\s+\[\[?)\b/m.test(s) && /\$\(|\$\{?\w+|\[\[?\s/.test(s)) {
    return hit('shellscript', 'medium');
  }
  if (/\b(?:Get|Set|New|Remove|Test)-(?:Item|Content|ChildItem|Location|Variable|Path)\b/i.test(s) || /^\s*param\s*\(/im.test(s)) return hit('powershell', 'medium');
  if (/^\s*(?:Get|Set|New|Remove)-[A-Z]\w+/m.test(s)) return hit('powershell', 'medium');

  if (/^---\s*\n[\s\S]*?\n---\s*$/m.test(s) && /^\s*#{1,6}\s+\S/m.test(s)) return hit('markdown', 'high');
  if (/^#{1,6}\s+\S/m.test(s) && (/\*\*[^*]+\*\*/.test(s) || /\[[^\]\n]+\]\([^)\n]+\)/.test(s) || /^```/m.test(s) || /^\s*[-*+]\s+\S/m.test(s))) return hit('markdown', 'medium');

  if (/^\s*\[[A-Za-z0-9_.-]+\]\s*$/m.test(s) && /^\s*[A-Za-z0-9_.-]+\s*=\s*\S/m.test(s)) {
    if (/"""|'''|^\s*\[\[[^\]]+\]\]/m.test(s)) return hit('toml', 'medium');
    return hit('ini', 'low');
  }
  const kv = s.split('\n').filter((l) => /^\s*[A-Za-z_][\w.-]*\s*:\s*(?:\S.*)?$/.test(l) && !/^\s*[A-Za-z_]\w*\s*\(/.test(l));
  if (kv.length >= 2 && !/[;{}]/.test(s)) {
    if (/^---\s*$/m.test(s) || /^\s*-\s+\S/m.test(s) || /^\s*[A-Za-z_][\w.-]*\s*:\s*$/m.test(s)) return hit('yaml', 'medium');
  }
  if (/^---\s*$\n[\s\S]*?^\s*[A-Za-z_][\w.-]*\s*:/m.test(s)) return hit('yaml', 'low');

  if (/^\s*<\w+(?:\s[^>]*)?>[\s\S]*<\/\w+>/m.test(s)) return hit('xml', 'low');

  return undefined;
}

function baseName(path: string): string {
  const norm = path.replaceAll('\\', '/');
  const idx = norm.lastIndexOf('/');
  return idx === -1 ? norm : norm.slice(idx + 1);
}

function extensionOf(base: string): string | undefined {
  const idx = base.lastIndexOf('.');
  if (idx <= 0 || idx === base.length - 1) return undefined;
  return base.slice(idx + 1).toLowerCase();
}

/**
 * Detect a file's language from its name first, then from content when the name is
 * unknown or generic (`.txt`), or when the extension is ambiguous (`.h`).
 */
export function detectLanguage(pathOrName: string, contentSample = ''): DetectedLanguage {
  const base = baseName(pathOrName);
  const lower = base.toLowerCase();
  const sample = contentSample.length > SAMPLE_LIMIT ? contentSample.slice(0, SAMPLE_LIMIT) : contentSample;
  const content = sample ? detectLanguageFromContent(sample) : undefined;

  const named = BY_NAME.get(lower);
  if (named) return { id: named.id, label: named.label, confidence: 'high', source: 'filename' };

  if (lower.endsWith('.blade.php')) {
    return { id: 'blade', label: 'Blade', confidence: 'high', source: 'extension' };
  }

  const ext = extensionOf(base);
  if (ext) {
    const def = BY_EXT.get(ext);
    if (def && def.id !== 'text') {
      if ((ext === 'h' || ext === 'm') && content && (content.id === 'cpp' || content.id === 'c' || content.id === 'objective-c')) {
        return { id: content.id, label: languageLabel(content.id), confidence: 'medium', source: 'content' };
      }
      return { id: def.id, label: def.label, confidence: 'high', source: 'extension' };
    }
    if (def && def.id === 'text' && content && (content.confidence === 'high' || content.confidence === 'medium')) {
      return { id: content.id, label: languageLabel(content.id), confidence: content.confidence, source: 'content' };
    }
  }

  if (content) {
    return { id: content.id, label: languageLabel(content.id), confidence: content.confidence, source: 'content' };
  }
  return { ...PLAIN_TEXT };
}
