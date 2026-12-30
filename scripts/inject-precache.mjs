// Injects the build hash and the precache list into dist/sw.js.
import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';

const walk = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));

const files = walk('dist')
  .map((f) => './' + relative('dist', f).replaceAll('\\', '/'))
  // sw.js caches itself too, so the verify worker can read the precache list offline.
  // Grammar bundles for syntax highlighting are loaded on demand by the smart file
  // system and cached at runtime; precaching them would preload every language.
  .filter((f) => !f.endsWith('.map') && !f.includes('/assets/xz-lang-'))
  .sort();

const swPath = 'dist/sw.js';
if (!existsSync(swPath)) {
  console.error('dist/sw.js is missing');
  process.exit(1);
}
const before = readFileSync(swPath, 'utf8');
const hash = process.env.GITHUB_SHA?.slice(0, 7) ?? `dev-${Date.now().toString(36)}`;
const after = before
  .replace('__BUILD_HASH__', hash)
  .replace("const PRECACHE = ['./'];", `const PRECACHE = ${JSON.stringify(['./', ...files])};`);
writeFileSync(swPath, after);
console.log(`precached ${files.length + 1} files for xzvac-${hash}`);
