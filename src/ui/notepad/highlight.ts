/**
 * Lazy Shiki highlighter backed by the Oniguruma WASM engine.
 *
 * Nothing here loads at boot: the engine, the wasm and each grammar are fetched
 * only when the smart file system asks for a language. Token output is plain
 * data ({ text, color, fontStyle }) so the editor renders it with textContent,
 * never innerHTML.
 */
import type { HighlighterCore, LanguageRegistration, ThemeRegistration } from 'shiki/core';

export interface HlToken {
  text: string;
  color: string;
  fontStyle: number;
}

type GrammarLoader = () => Promise<{ default: LanguageRegistration[] }>;

/** Explicit literal imports so Vite/Rollup emits one lazy chunk per language. */
const LANGUAGE_LOADERS: Record<string, GrammarLoader> = {
  html: () => import('@shikijs/langs/html'),
  javascript: () => import('@shikijs/langs/javascript'),
  typescript: () => import('@shikijs/langs/typescript'),
  tsx: () => import('@shikijs/langs/tsx'),
  jsx: () => import('@shikijs/langs/jsx'),
  css: () => import('@shikijs/langs/css'),
  scss: () => import('@shikijs/langs/scss'),
  sass: () => import('@shikijs/langs/sass'),
  less: () => import('@shikijs/langs/less'),
  stylus: () => import('@shikijs/langs/stylus'),
  python: () => import('@shikijs/langs/python'),
  c: () => import('@shikijs/langs/c'),
  cpp: () => import('@shikijs/langs/cpp'),
  'objective-c': () => import('@shikijs/langs/objective-c'),
  'objective-cpp': () => import('@shikijs/langs/objective-cpp'),
  markdown: () => import('@shikijs/langs/markdown'),
  mdx: () => import('@shikijs/langs/mdx'),
  ruby: () => import('@shikijs/langs/ruby'),
  go: () => import('@shikijs/langs/go'),
  rust: () => import('@shikijs/langs/rust'),
  json: () => import('@shikijs/langs/json'),
  jsonc: () => import('@shikijs/langs/jsonc'),
  yaml: () => import('@shikijs/langs/yaml'),
  toml: () => import('@shikijs/langs/toml'),
  ini: () => import('@shikijs/langs/ini'),
  xml: () => import('@shikijs/langs/xml'),
  shellscript: () => import('@shikijs/langs/shellscript'),
  powershell: () => import('@shikijs/langs/powershell'),
  bat: () => import('@shikijs/langs/bat'),
  sql: () => import('@shikijs/langs/sql'),
  java: () => import('@shikijs/langs/java'),
  kotlin: () => import('@shikijs/langs/kotlin'),
  swift: () => import('@shikijs/langs/swift'),
  php: () => import('@shikijs/langs/php'),
  csharp: () => import('@shikijs/langs/csharp'),
  lua: () => import('@shikijs/langs/lua'),
  vue: () => import('@shikijs/langs/vue'),
  svelte: () => import('@shikijs/langs/svelte'),
  docker: () => import('@shikijs/langs/docker'),
  diff: () => import('@shikijs/langs/diff'),
  graphql: () => import('@shikijs/langs/graphql'),
  dart: () => import('@shikijs/langs/dart'),
  perl: () => import('@shikijs/langs/perl'),
  r: () => import('@shikijs/langs/r'),
  scala: () => import('@shikijs/langs/scala'),
  haskell: () => import('@shikijs/langs/haskell'),
  zig: () => import('@shikijs/langs/zig'),
  elixir: () => import('@shikijs/langs/elixir'),
  erlang: () => import('@shikijs/langs/erlang'),
  clojure: () => import('@shikijs/langs/clojure'),
  groovy: () => import('@shikijs/langs/groovy'),
  julia: () => import('@shikijs/langs/julia'),
  nim: () => import('@shikijs/langs/nim'),
  ocaml: () => import('@shikijs/langs/ocaml'),
  fsharp: () => import('@shikijs/langs/fsharp'),
  elm: () => import('@shikijs/langs/elm'),
  tcl: () => import('@shikijs/langs/tcl'),
  viml: () => import('@shikijs/langs/viml'),
  jq: () => import('@shikijs/langs/jq'),
  handlebars: () => import('@shikijs/langs/handlebars'),
  jinja: () => import('@shikijs/langs/jinja'),
  astro: () => import('@shikijs/langs/astro'),
  blade: () => import('@shikijs/langs/blade'),
  erb: () => import('@shikijs/langs/erb'),
  haml: () => import('@shikijs/langs/haml'),
  pug: () => import('@shikijs/langs/pug'),
  makefile: () => import('@shikijs/langs/makefile'),
  cmake: () => import('@shikijs/langs/cmake'),
  nginx: () => import('@shikijs/langs/nginx'),
  hcl: () => import('@shikijs/langs/hcl'),
  prisma: () => import('@shikijs/langs/prisma'),
  solidity: () => import('@shikijs/langs/solidity'),
  proto: () => import('@shikijs/langs/proto'),
  dotenv: () => import('@shikijs/langs/dotenv'),
};

export function hasGrammar(id: string): boolean {
  return Object.prototype.hasOwnProperty.call(LANGUAGE_LOADERS, id);
}

const THEME_NAME = 'xz-cmd';

/** Flat command prompt colours (Windows console 16-colour palette). */
const CMD_THEME: ThemeRegistration = {
  name: THEME_NAME,
  type: 'dark',
  colors: {
    'editor.background': '#0c0c0c',
    'editor.foreground': '#cccccc',
  },
  tokenColors: [
    { settings: { foreground: '#cccccc', background: '#0c0c0c' } },
    { scope: ['comment', 'punctuation.definition.comment', 'string.comment'], settings: { foreground: '#767676', fontStyle: 'italic' } },
    { scope: ['string', 'string.quoted', 'string.template', 'punctuation.definition.string', 'markup.inline.raw'], settings: { foreground: '#16c60c' } },
    { scope: ['constant.numeric', 'constant.character', 'constant.other.placeholder', 'keyword.other.unit'], settings: { foreground: '#f9f1a5' } },
    { scope: ['constant.language', 'constant.other', 'support.constant', 'variable.other.constant'], settings: { foreground: '#b4009e' } },
    { scope: ['keyword', 'keyword.control', 'keyword.operator.new', 'keyword.operator.expression', 'keyword.operator.logical', 'storage.modifier', 'storage.type'], settings: { foreground: '#3b78ff' } },
    { scope: ['storage.type.function', 'keyword.control.directive', 'meta.preprocessor', 'entity.name.function', 'support.function', 'meta.function-call'], settings: { foreground: '#f9f1a5' } },
    { scope: ['entity.name.type', 'entity.name.class', 'entity.name.struct', 'entity.name.interface', 'entity.name.enum', 'support.type', 'support.class', 'support.type.primitive', 'entity.other.inherited-class'], settings: { foreground: '#61d6d6' } },
    { scope: ['entity.name.tag', 'punctuation.definition.tag', 'entity.name.section', 'markup.heading'], settings: { foreground: '#3b78ff' } },
    { scope: ['entity.other.attribute-name', 'entity.other.attribute-name.class', 'entity.other.attribute-name.id'], settings: { foreground: '#61d6d6' } },
    { scope: ['variable', 'variable.other.readwrite', 'variable.parameter', 'variable.other.property', 'support.variable', 'meta.object-literal.key'], settings: { foreground: '#cccccc' } },
    { scope: ['variable.language', 'variable.language.this', 'variable.language.super', 'variable.language.self'], settings: { foreground: '#b4009e', fontStyle: 'italic' } },
    { scope: ['punctuation', 'meta.brace', 'keyword.operator'], settings: { foreground: '#a0a0a0' } },
    { scope: ['keyword.operator', 'keyword.operator.arithmetic', 'keyword.operator.assignment', 'keyword.operator.comparison'], settings: { foreground: '#cccccc' } },
    { scope: ['regexp', 'string.regexp', 'constant.other.character-class.regexp'], settings: { foreground: '#e74856' } },
    { scope: ['invalid', 'invalid.illegal'], settings: { foreground: '#e74856', fontStyle: 'underline' } },
    { scope: ['markup.bold'], settings: { fontStyle: 'bold' } },
    { scope: ['markup.italic'], settings: { fontStyle: 'italic' } },
    { scope: ['markup.inserted', 'meta.diff.range.inserted'], settings: { foreground: '#16c60c' } },
    { scope: ['markup.deleted', 'meta.diff.range.deleted'], settings: { foreground: '#e74856' } },
    { scope: ['markup.changed', 'meta.diff.header', 'meta.diff.range'], settings: { foreground: '#3b78ff' } },
    { scope: ['markup.underline.link', 'string.other.link'], settings: { foreground: '#61d6d6', fontStyle: 'underline' } },
    { scope: ['markup.quote'], settings: { foreground: '#767676', fontStyle: 'italic' } },
    { scope: ['markup.list'], settings: { foreground: '#f9f1a5' } },
    { scope: ['support.type.property-name.json', 'support.type.property-name.css'], settings: { foreground: '#61d6d6' } },
    { scope: ['support.constant.property-value.css', 'keyword.other.unit.css'], settings: { foreground: '#f9f1a5' } },
  ],
};

/** Fetch the local wasm (same origin, served by the app / service worker). */
async function loadOnigWasm(): Promise<ArrayBuffer> {
  const url = new URL('shiki/onig.wasm', document.baseURI).href;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`onig.wasm request failed (${res.status})`);
  return res.arrayBuffer();
}

class HighlightService {
  private highlighter: HighlighterCore | null = null;
  private init: Promise<HighlighterCore | null> | null = null;
  private readonly loaded = new Set<string>();
  private readonly pending = new Map<string, Promise<boolean>>();
  private readonly failed = new Set<string>();
  private readonly tokenCache = new Map<string, { tokens: HlToken[][]; chars: number }>();
  private tokenCacheChars = 0;
  private static readonly TOKEN_CACHE_MAX_CHARS = 2_000_000;
  private static readonly TOKEN_CACHE_MAX_ENTRIES = 48;

  get ready(): boolean {
    return this.highlighter !== null;
  }

  isLoaded(language: string): boolean {
    return this.loaded.has(language);
  }

  private async getHighlighter(): Promise<HighlighterCore | null> {
    if (this.highlighter) return this.highlighter;
    if (!this.init) {
      this.init = (async () => {
        try {
          // Load the Shiki runtime + Oniguruma engine only when a grammar is first needed.
          const [core, engineMod] = await Promise.all([import('shiki/core'), import('shiki/engine/oniguruma')]);
          const engine = await engineMod.createOnigurumaEngine(loadOnigWasm);
          const h = await core.createHighlighterCore({
            themes: [CMD_THEME],
            langs: [],
            engine,
            warnings: false,
          });
          this.highlighter = h;
          return h;
        } catch {
          this.init = null;
          return null;
        }
      })();
    }
    return this.init;
  }

  /** Load one grammar (and its wasm engine) on demand. Resolves false when unavailable. */
  ensureLanguage(language: string): Promise<boolean> {
    if (language === 'text' || !hasGrammar(language)) return Promise.resolve(false);
    if (this.loaded.has(language)) return Promise.resolve(true);
    if (this.failed.has(language)) return Promise.resolve(false);
    const existing = this.pending.get(language);
    if (existing) return existing;
    const job = (async () => {
      try {
        const h = await this.getHighlighter();
        if (!h) return false;
        const loader = LANGUAGE_LOADERS[language];
        if (!loader) return false;
        const mod = await loader();
        await h.loadLanguage(mod.default);
        this.loaded.add(language);
        return true;
      } catch {
        this.failed.add(language);
        return false;
      } finally {
        this.pending.delete(language);
      }
    })();
    this.pending.set(language, job);
    return job;
  }

  /**
   * Tokenize code already split into lines; null when the grammar is not ready.
   * Results are cached by language + exact text (LRU, bounded by chars/entries) so
   * tab switches and scrolling back to an earlier viewport window reuse tokens.
   */
  tokenize(text: string, language: string): HlToken[][] | null {
    const h = this.highlighter;
    if (!h || !this.loaded.has(language)) return null;
    const cacheKey = `${language}\0${text}`;
    const cached = this.tokenCache.get(cacheKey);
    if (cached) {
      this.tokenCache.delete(cacheKey);
      this.tokenCache.set(cacheKey, cached);
      return cached.tokens;
    }
    try {
      const res = h.codeToTokens(text, { lang: language, theme: THEME_NAME });
      const tokens = res.tokens.map((line) =>
        line.map((token) => ({
          text: token.content,
          color: token.color ?? '#cccccc',
          fontStyle: token.fontStyle ?? 0,
        })),
      );
      if (text.length <= 1_000_000) {
        this.tokenCache.set(cacheKey, { tokens, chars: text.length });
        this.tokenCacheChars += text.length;
        while (
          this.tokenCache.size > HighlightService.TOKEN_CACHE_MAX_ENTRIES ||
          (this.tokenCacheChars > HighlightService.TOKEN_CACHE_MAX_CHARS && this.tokenCache.size > 1)
        ) {
          const oldest = this.tokenCache.keys().next().value as string | undefined;
          if (oldest === undefined) break;
          const entry = this.tokenCache.get(oldest);
          this.tokenCache.delete(oldest);
          if (entry) this.tokenCacheChars -= entry.chars;
        }
      }
      return tokens;
    } catch {
      return null;
    }
  }
}

export const highlight = new HighlightService();
