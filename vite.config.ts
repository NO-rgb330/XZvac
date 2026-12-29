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
        chunkFileNames: (chunk) => {
          const ids = chunk.moduleIds ?? [];
          if (ids.some((id) => id.includes('@mlc-ai') || id.includes('web-llm'))) {
            return 'assets/llm-[name]-[hash].js';
          }
          return 'assets/cmd-[name]-[hash].js';
        },
        manualChunks: (id) => {
          if (id.includes('@mlc-ai') || id.includes('web-llm')) return 'llm';
          return undefined;
        },
      },
    },
  },
  worker: {
    format: 'es',
    // Worker builds do not see the app's plugins, so the virtual skull module is registered here too.
    plugins: () => [skullPlugin()],
    rollupOptions: {
      output: {
        chunkFileNames: 'assets/cmd-[name]-[hash].js',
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
    __VERSION__: JSON.stringify(process.env.npm_package_version ?? '1.0.0'),
    __BUILD_HASH__: JSON.stringify(process.env.GITHUB_SHA?.slice(0, 7) ?? 'dev'),
    __BUILD_DATE__: JSON.stringify(process.env.BUILD_DATE ?? new Date().toISOString().slice(0, 10)),
  },
});
