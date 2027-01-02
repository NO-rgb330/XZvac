// Fails the build when a chunk exceeds its gzipped budget (section 4.5).
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const budgets = [
  [/^index-.*\.js$/, 130, 'assets'],
  [/^core\.worker-.*\.js$/, 40, 'assets'],
  [/^cmd-.*\.js$/, 15, 'assets'],
  // The Hex Analyser tab and its workers are lazy chunks capped like command chunks.
  [/^cmd-hex-tab-.*\.js$/, 15, 'assets'],
  [/^cmd-inspector-.*\.js$/, 15, 'assets'],
  [/^cmd-drawer-.*\.js$/, 15, 'assets'],
  [/^cmd-hex-guide-.*\.js$/, 15, 'assets'],
  [/^hex\.worker-.*\.js$/, 15, 'assets'],
  [/^disasm\.worker-.*\.js$/, 15, 'assets'],
  [/^diff\.worker-.*\.js$/, 15, 'assets'],
  // Shared signature parser chunk (Tier 1 + Tier 2) used by the hex worker and `scan`.
  [/^xz-signatures-.*\.js$/, 15, 'assets'],
  // Lazy reverse-engineering chunks: custom signature schema compiler and binary format parsers.
  [/^xz-hex-custom-sig-.*\.js$/, 10, 'assets'],
  [/^xz-hex-formats-.*\.js$/, 25, 'assets'],
  [/^xz-hex-containers-core-.*\.js$/, 20, 'assets'],
  [/^xz-hex-info-.*\.js$/, 15, 'assets'],
  [/^xz-hex-containers-.*\.js$/, 15, 'assets'],
  [/^xz-hex-case-.*\.js$/, 20, 'assets'],
  [/^xz-toolkit-.*\.js$/, 15, 'assets'],
  // Internal guard for the independent verify worker (checks + BIOS + integrity scan).
  [/^verify\.worker-.*\.js$/, 20, 'assets'],
];

let failed = false;
const rows = [];
for (const file of readdirSync('dist/assets')) {
  const rule = budgets.find(([re]) => re.test(file));
  if (!rule) continue;
  const kb = gzipSync(readFileSync(`dist/assets/${file}`)).length / 1024;
  const ok = kb <= rule[1];
  if (!ok) failed = true;
  rows.push({ label: `assets/${file}`, kb, max: rule[1], ok });
}

// index.html with inline boot CSS and splash: 8 KB gzipped.
const html = gzipSync(readFileSync('dist/index.html')).length / 1024;
rows.push({ label: 'index.html', kb: html, max: 8, ok: html <= 8 });
if (html > 8) failed = true;

// Font: the pack ships WOFF only (see docs/DECISIONS.md); budget the 30 KB target.
const fontPath = 'dist/fonts/IBM_VGA_8x16.woff';
if (existsSync(fontPath)) {
  const kb = statSync(fontPath).size / 1024;
  rows.push({ label: 'fonts/IBM_VGA_8x16.woff', kb, max: 30, ok: kb <= 30 });
  if (kb > 30) failed = true;
}

for (const r of rows) console.log(`${r.ok ? ' ok ' : 'FAIL'} ${r.label} ${r.kb.toFixed(1)} KB / ${r.max} KB`);
process.exit(failed ? 1 : 0);
