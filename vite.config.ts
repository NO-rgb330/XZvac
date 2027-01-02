import { defineConfig, type Plugin } from 'vite';
import { readFileSync } from 'node:fs';

function escapeHtml(s: string): string {
  return s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

/** The splash art is plain monochrome text, inlined so it shows before any module loads. */
function splashHtml(art: string): string {
  return escapeHtml(art);
}

function skullPlugin(): Plugin {
  const artPath = 'public/art/skull.txt';
  const read = () => readFileSync(artPath, 'utf8').replace(/\r\n?/g, '\n');
  return {
    name: 'xzvac-skull',
    resolveId(id) {
      if (id === 'virtual:skull-art') return '\0virtual:skull-art';
      return null;
    },
    load(id) {
      if (id === '\0virtual:skull-art') return `export default ${JSON.stringify(read())};`;
      return null;
    },
    transformIndexHtml(html) {
      const art = read().trimEnd();
      return html.replace('<!-- SKULL -->', () => splashHtml(art));
    },
    handleHotUpdate(ctx) {
      if (ctx.file.replaceAll('\\', '/').endsWith('public/art/skull.txt')) {
        ctx.server.ws.send({ type: 'full-reload' });
      }
    },
  };
}

const SHIKI_DEPS = new RegExp(
  [
    'node_modules[\\\\/]',
    '(?:',
    'shiki',
    '|@shikijs',
    '|@types[\\\\/]hast',
    '|@types[\\\\/]unist',
    '|oniguruma-to-es',
    '|oniguruma-parser',
    '|regex',
    '|regex-recursion',
    '|regex-utilities',
    '|hast-util-[^\\\\/]+',
    '|mdast-util-[^\\\\/]+',
    '|micromark[^\\\\/]*',
    '|property-information',
    '|space-separated-tokens',
    '|comma-separated-tokens',
    '|html-void-elements',
    '|stringify-entities',
    '|character-entities[^\\\\/]*',
    '|entities',
    '|zwitch',
    '|web-namespaces',
    '|unist-util-[^\\\\/]+',
    '|vfile[^\\\\/]*',
    '|ccount',
    '|escape-string-regexp',
    '|longest-streak',
    '|markdown-table',
    '|decode-named-character-reference',
    '|devlop',
    ')',
  ].join(''),
);

/**
 * Keep the deterministic engine, the editor/Shiki runtime and each language grammar
 * out of the command chunks and out of the boot graph. The groups only capture the
 * modules they match directly, so a lazy chunk never drags unrelated modules with it.
 */
const SPLIT_GROUPS = [
  {
    debugName: 'xz-lang',
    name: (id: string) => {
      const norm = id.replaceAll('\\', '/');
      const m = /(?:^|\/)node_modules\/@shikijs\/langs\/dist\/([^/]+)\.mjs$/.exec(norm);
      return m ? `xz-lang-${m[1]}` : null;
    },
    includeDependenciesRecursively: false,
    priority: 30,
  },
  {
    name: 'xz-shiki',
    test: SHIKI_DEPS,
    includeDependenciesRecursively: false,
    priority: 20,
  },
  {
    name: 'xz-engine',
    test: /[\\/]src[\\/]engine[\\/]/,
    includeDependenciesRecursively: false,
    priority: 20,
  },
  {
    // Signature parsers and streaming scanner, shared lazily by the hex worker
    // and the `scan` command; carve helpers, custom-schema compiler and UI exports stay out of it.
    name: 'xz-signatures',
    test: /[\\/]src[\\/]hex[\\/]signatures[\\/](?!carve\.ts$|export\.ts$|custom\.ts$).+\.ts$/,
    includeDependenciesRecursively: false,
    priority: 25,
  },
  {
    // Declarative custom signature compiler (v1/v2) shared by the hex worker,
    // the `scan` command and the lazy Analyze/Case pages.
    name: 'xz-hex-custom-sig',
    test: /[\\/]src[\\/]hex[\\/]signatures[\\/]custom\.ts$/,
    includeDependenciesRecursively: false,
    priority: 25,
  },
  {
    // Pure structured-format parsers shared by the Info, Containers and Case pages.
    name: 'xz-hex-formats',
    test: /[\\/]src[\\/]hex[\\/]formats[\\/](?!il\.ts$|wasm-disasm\.ts$|dex-disasm\.ts$)/,
    includeDependenciesRecursively: false,
    priority: 25,
  },
  {
    // Container listing/extraction core shared by the Containers page and Case recipes.
    name: 'xz-hex-containers-core',
    test: /[\\/]src[\\/]hex[\\/]containers\.ts$/,
    includeDependenciesRecursively: false,
    priority: 25,
  },
  {
    // Vendored Capstone WASM glue, lazily imported by the disassembly worker.
    name: 'xz-capstone',
    test: /[\\/]src[\\/]hex[\\/]disasm[\\/]vendor[\\/]capstone\.js$/,
    includeDependenciesRecursively: false,
    priority: 26,
  },
  {
    // Lazy Hex Analyze page (histogram, digraph, pointer/checksum finders, SquashFS, split view).
    name: 'xz-hex-analyze',
    test: /[\\/]src[\\/]ui[\\/]hex[\\/]analyze\.ts$/,
    includeDependenciesRecursively: false,
    priority: 25,
  },
  {
    name: 'xz-hex-case',
    test: /[\\/]src[\\/]ui[\\/]hex[\\/]case\.ts$/,
    includeDependenciesRecursively: false,
    priority: 25,
  },
  {
    name: 'xz-hex-info',
    test: /[\\/]src[\\/]ui[\\/]hex[\\/]info\.ts$/,
    includeDependenciesRecursively: false,
    priority: 25,
  },
  {
    name: 'xz-hex-containers',
    test: /[\\/]src[\\/]ui[\\/]hex[\\/]containers\.ts$/,
    includeDependenciesRecursively: false,
    priority: 25,
  },
  {
    // Lazy Hex tools chunk (edit/address/bookmarks/templates/session); loaded on
    // demand from the Hex tab, so it is a lazy xz- runtime chunk, not a cmd- chunk.
    name: 'xz-hex-tools',
    test: /[\\/]src[\\/]ui[\\/]hex[\\/]tools\.ts$/,
    includeDependenciesRecursively: false,
    priority: 25,
  },
  {
    // Dedicated reverse-engineering Toolkit workspace tab (Info, Containers,
    // Templates, Analyze, Disasm, Diff and Case pages).
    name: 'xz-toolkit',
    test: /[\\/]src[\\/]ui[\\/]toolkit[\\/]/,
    includeDependenciesRecursively: false,
    priority: 25,
  },
  {
    name: 'xz-notepad',
    test: /[\\/]src[\\/]ui[\\/]notepad[\\/]/,
    includeDependenciesRecursively: false,
    priority: 20,
  },
  {
    name: 'xz-format',
    test: /[\\/]src[\\/]shell[\\/]format\.ts$/,
    includeDependenciesRecursively: false,
    priority: 20,
  },
  {
    name: 'xz-languages',
    test: /[\\/]src[\\/]lib[\\/]languages\.ts$/,
    includeDependenciesRecursively: false,
    priority: 20,
  },
];

function chunkFileNames(chunk: { name: string }): string {
  return chunk.name.startsWith('xz-') ? 'assets/[name]-[hash].js' : 'assets/cmd-[name]-[hash].js';
}

export default defineConfig({
  base: './',
  plugins: [skullPlugin()],
  build: {
    outDir: 'dist',
    target: 'chrome120',
    sourcemap: true,
    modulePreload: { polyfill: false },
    rollupOptions: {
      output: {
        chunkFileNames,
        codeSplitting: { groups: SPLIT_GROUPS, includeDependenciesRecursively: false },
      },
    },
  },
  worker: {
    format: 'es',
    // Worker builds do not see the app's plugins, so the virtual skull module is registered here too.
    plugins: () => [skullPlugin()],
    rollupOptions: {
      output: {
        chunkFileNames,
        codeSplitting: { groups: SPLIT_GROUPS, includeDependenciesRecursively: false },
      },
    },
  },
  server: {
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },
  preview: {
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },
  define: {
    __VERSION__: JSON.stringify(process.env.npm_package_version ?? '1.1.0'),
    __BUILD_HASH__: JSON.stringify(process.env.GITHUB_SHA?.slice(0, 7) ?? 'dev'),
    __BUILD_DATE__: JSON.stringify(process.env.BUILD_DATE ?? new Date().toISOString().slice(0, 10)),
  },
});
