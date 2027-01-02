/** Case workspace data, strict validation and standalone report generation. */
import type { Bookmark } from './bookmarks';
import type { Finding } from './signatures/types';
import type { StructureTemplate } from './templates';

export const CASE_FORMAT = 'xzvac-hex-case';
export const CASE_VERSION = 1;
export const MAX_CASE_JSON = 16 * 1024 * 1024;
export const MAX_CASE_FILES = 200;
export const MAX_CASE_EVIDENCE = 200;

export interface CaseAnnotations {
  labels: Record<string, string>;
  comments: Record<string, string>;
  functions: Record<string, string>;
  symbols: Record<string, string>;
}

export interface CaseEvidence {
  kind: string;
  at: number;
  summary: string;
  data?: unknown;
}

export interface CaseFileEntry {
  name: string;
  size: number;
  sha256: string;
  notes?: string;
  findings?: Finding[];
  bookmarks?: Bookmark[];
  templates?: StructureTemplate[];
  annotations?: CaseAnnotations;
  evidence?: CaseEvidence[];
}

export interface CaseHistoryEntry {
  at: number;
  action: string;
  detail: string;
}

export interface CaseIocs {
  urls: string[];
  ips: string[];
  hashes: string[];
  emails: string[];
}

export interface HexCase {
  format: typeof CASE_FORMAT;
  version: typeof CASE_VERSION;
  name: string;
  createdAt: number;
  updatedAt: number;
  notes: string;
  files: CaseFileEntry[];
  customSignatures?: string;
  history: CaseHistoryEntry[];
  iocs?: CaseIocs;
}

export function emptyIocs(): CaseIocs {
  return { urls: [], ips: [], hashes: [], emails: [] };
}

/** Extract deduplicated URLs, IPv4 addresses, emails and common hashes from text strings. */
export function extractIocs(texts: Iterable<string>, into: CaseIocs = emptyIocs()): CaseIocs {
  const add = (list: string[], value: string, cap: number): void => {
    if (!value || value.length > 2048 || list.length >= cap || list.includes(value)) return;
    list.push(value);
  };
  const urlRe = /\b(?:https?|ftp|wss?):\/\/[^\s"'<>()[\]{}]+/gi;
  const ipRe = /\b(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\b/g;
  const emailRe = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,24}\b/g;
  const hashRe = /\b(?:[a-f0-9]{32}|[a-f0-9]{40}|[a-f0-9]{64})\b/gi;
  for (const raw of texts) {
    const text = raw.slice(0, 4096);
    for (const m of text.match(urlRe) ?? []) add(into.urls, m.replace(/[.,;:]+$/, ''), 500);
    for (const m of text.match(ipRe) ?? []) add(into.ips, m, 500);
    for (const m of text.match(emailRe) ?? []) add(into.emails, m.toLowerCase(), 500);
    for (const m of text.match(hashRe) ?? []) add(into.hashes, m.toLowerCase(), 1000);
  }
  return into;
}

export function mergeIocs(a: CaseIocs | undefined, b: CaseIocs | undefined): CaseIocs {
  const out = emptyIocs();
  for (const src of [a, b]) {
    if (!src) continue;
    for (const u of src.urls.slice(0, 500)) if (!out.urls.includes(u)) out.urls.push(u);
    for (const ip of src.ips.slice(0, 500)) if (!out.ips.includes(ip)) out.ips.push(ip);
    for (const h of src.hashes.slice(0, 1000)) if (!out.hashes.includes(h)) out.hashes.push(h);
    for (const e of src.emails.slice(0, 500)) if (!out.emails.includes(e)) out.emails.push(e);
  }
  return out;
}

/** Deduplicate findings by type/offset/length, keeping the highest confidence. */
export function dedupeFindings(findings: readonly Finding[]): Finding[] {
  const rank: Record<string, number> = { high: 3, medium: 2, low: 1 };
  const key = (f: Finding): string => `${f.type}:${f.offset}:${f.length ?? ''}`;
  const map = new Map<string, Finding>();
  for (const f of findings.slice(0, 20000)) {
    const k = key(f);
    const prev = map.get(k);
    if (!prev || (rank[f.confidence] ?? 0) > (rank[prev.confidence] ?? 0)) map.set(k, f);
  }
  return [...map.values()].sort((a, b) => a.offset - b.offset || a.type.localeCompare(b.type));
}

function readIocs(v: unknown): CaseIocs | undefined {
  if (!isObject(v)) return undefined;
  const list = (x: unknown): string[] => Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string' && s.length <= 2048).slice(0, 1000) : [];
  return { urls: list(v.urls), ips: list(v.ips), hashes: list(v.hashes), emails: list(v.emails) };
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function cleanString(v: unknown, max: number): string {
  if (typeof v !== 'string') return '';
  return v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, max);
}

function recordOfStrings(v: unknown, max = 20000): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isObject(v)) return out;
  let n = 0;
  for (const [k, val] of Object.entries(v)) {
    if (n++ >= max) break;
    if (typeof val === 'string' && k.length <= 80) out[k] = val.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 200);
  }
  return out;
}

export function emptyCase(name: string, now = Date.now()): HexCase {
  return { format: CASE_FORMAT, version: CASE_VERSION, name: cleanString(name, 80).trim() || 'Untitled case', createdAt: now, updatedAt: now, notes: '', files: [], history: [] };
}

export function parseHexCase(text: string): { ok: true; value: HexCase } | { ok: false; error: string } {
  if (text.length > MAX_CASE_JSON) return { ok: false, error: 'Case file is too large (limit 16 MB).' };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: 'Case file is not valid JSON.' };
  }
  if (!isObject(raw) || raw.format !== CASE_FORMAT) return { ok: false, error: `Not an ${CASE_FORMAT} file.` };
  if (raw.version !== CASE_VERSION) return { ok: false, error: `Unsupported case version ${String(raw.version)}.` };
  const now = Date.now();
  const files: CaseFileEntry[] = [];
  if (Array.isArray(raw.files)) {
    for (const f of raw.files.slice(0, MAX_CASE_FILES)) {
      if (!isObject(f) || typeof f.name !== 'string' || !f.name.trim()) continue;
      const entry: CaseFileEntry = {
        name: cleanString(f.name, 255).trim() || 'file',
        size: typeof f.size === 'number' && Number.isSafeInteger(f.size) && f.size >= 0 ? f.size : 0,
        sha256: typeof f.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(f.sha256) ? f.sha256.toLowerCase() : '0'.repeat(64),
      };
      if (typeof f.notes === 'string') entry.notes = cleanString(f.notes, 20000);
      if (Array.isArray(f.findings)) entry.findings = f.findings.filter((x) => isObject(x) && typeof x.type === 'string' && typeof x.offset === 'number').slice(0, 5000) as unknown as Finding[];
      if (Array.isArray(f.bookmarks)) entry.bookmarks = f.bookmarks.filter((x) => isObject(x) && typeof x.name === 'string').slice(0, 1000) as unknown as Bookmark[];
      if (Array.isArray(f.templates)) entry.templates = f.templates.filter((x) => isObject(x) && typeof x.name === 'string').slice(0, 100) as unknown as StructureTemplate[];
      if (isObject(f.annotations)) {
        entry.annotations = {
          labels: recordOfStrings(f.annotations.labels),
          comments: recordOfStrings(f.annotations.comments),
          functions: recordOfStrings(f.annotations.functions),
          symbols: recordOfStrings(f.annotations.symbols),
        };
      }
      if (Array.isArray(f.evidence)) {
        entry.evidence = f.evidence
          .filter((x) => isObject(x) && typeof x.kind === 'string')
          .slice(0, MAX_CASE_EVIDENCE)
          .map((x) => ({
            kind: cleanString(x.kind, 40) || 'note',
            at: typeof x.at === 'number' && Number.isFinite(x.at) ? x.at : now,
            summary: cleanString(x.summary, 2000),
            ...(x.data !== undefined ? { data: x.data } : {}),
          }));
      }
      files.push(entry);
    }
  }
  const history: CaseHistoryEntry[] = [];
  if (Array.isArray(raw.history)) {
    for (const h of raw.history.slice(0, 500)) {
      if (!isObject(h)) continue;
      history.push({
        at: typeof h.at === 'number' && Number.isFinite(h.at) ? h.at : now,
        action: cleanString(h.action, 60) || 'event',
        detail: cleanString(h.detail, 500),
      });
    }
  }
  const value: HexCase = {
    format: CASE_FORMAT,
    version: CASE_VERSION,
    name: cleanString(raw.name, 80).trim() || 'Untitled case',
    createdAt: typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : now,
    updatedAt: typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : now,
    notes: cleanString(raw.notes, 100000),
    files,
    history,
  };
  if (typeof raw.customSignatures === 'string') value.customSignatures = raw.customSignatures.slice(0, 256 * 1024);
  const iocs = readIocs(raw.iocs);
  if (iocs) value.iocs = iocs;
  return { ok: true, value };
}

export function serializeHexCase(value: HexCase, pretty = true): string {
  return JSON.stringify({ ...value, updatedAt: Date.now() }, null, pretty ? 2 : 0) + '\n';
}

function esc(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function formatTime(ms: number): string {
  try {
    return new Date(ms).toISOString();
  } catch {
    return String(ms);
  }
}

export function caseToMarkdown(value: HexCase): string {
  const lines: string[] = [];
  lines.push(`# Case: ${value.name}`, '');
  lines.push(`- Created: ${formatTime(value.createdAt)}`);
  lines.push(`- Updated: ${formatTime(value.updatedAt)}`);
  lines.push(`- Files: ${value.files.length}`, '');
  if (value.notes.trim()) {
    lines.push('## Notes', '', value.notes.trim(), '');
  }
  if (value.iocs) {
    const total = value.iocs.urls.length + value.iocs.ips.length + value.iocs.hashes.length + value.iocs.emails.length;
    if (total) {
      lines.push('## Indicators of compromise', '');
      for (const [label, list] of [['URLs', value.iocs.urls], ['IPs', value.iocs.ips], ['Hashes', value.iocs.hashes], ['Emails', value.iocs.emails]] as const) {
        if (list.length) lines.push(`- ${label} (${list.length}): ${list.slice(0, 50).join(', ')}${list.length > 50 ? ', ...' : ''}`);
      }
      lines.push('');
    }
  }
  for (const f of value.files) {
    lines.push(`## File: ${f.name}`, '', `- Size: ${f.size} bytes`, `- SHA-256: \`${f.sha256}\``);
    if (f.notes?.trim()) lines.push('', f.notes.trim());
    const labels = Object.entries(f.annotations?.labels ?? {});
    const comments = Object.entries(f.annotations?.comments ?? {});
    const funcs = Object.entries(f.annotations?.functions ?? {});
    if (labels.length || comments.length || funcs.length) {
      lines.push('', '### Annotations', '');
      if (funcs.length) lines.push(`- Functions: ${funcs.length}`);
      if (labels.length) {
        lines.push('- Labels:');
        for (const [a, n] of labels.slice(0, 200)) lines.push(`  - \`${a}\`: ${n}`);
      }
      if (comments.length) {
        lines.push('- Comments:');
        for (const [a, c] of comments.slice(0, 200)) lines.push(`  - \`${a}\`: ${c}`);
      }
    }
    if (f.findings?.length) {
      lines.push('', `### Findings (${f.findings.length})`, '', '| Offset | Type | Confidence | Length |', '|---|---|---|---|');
      for (const x of f.findings.slice(0, 500)) {
        lines.push(`| 0x${(x.offset >>> 0).toString(16).toUpperCase()} | ${String(x.type).replace(/\|/g, '/')} | ${String(x.confidence)} | ${x.length ?? ''} |`);
      }
    }
    if (f.bookmarks?.length) {
      lines.push('', `### Bookmarks (${f.bookmarks.length})`, '');
      for (const b of f.bookmarks.slice(0, 200)) lines.push(`- \`0x${(b.offset >>> 0).toString(16).toUpperCase()}\` ${b.name}${b.note ? ` - ${b.note}` : ''}`);
    }
    if (f.evidence?.length) {
      lines.push('', `### Evidence (${f.evidence.length})`, '');
      for (const e of f.evidence) lines.push(`- [${e.kind}] ${e.summary}`);
    }
    lines.push('');
  }
  if (value.history.length) {
    lines.push('## History', '');
    for (const h of value.history.slice(-100)) lines.push(`- ${formatTime(h.at)} ${h.action}: ${h.detail}`);
    lines.push('');
  }
  return lines.join('\n');
}

/** Standalone, script-free HTML case report. */
export function caseToHtml(value: HexCase): string {
  const files = value.files
    .map((f) => {
      const labels = Object.entries(f.annotations?.labels ?? {});
      const comments = Object.entries(f.annotations?.comments ?? {});
      const funcs = Object.entries(f.annotations?.functions ?? {});
      const ann = labels.length || comments.length || funcs.length
        ? `<h3>Annotations</h3>${funcs.length ? `<p>${funcs.length} function(s)</p>` : ''}` +
          (labels.length ? `<ul>${labels.slice(0, 300).map(([a, n]) => `<li><code>${esc(a)}</code> ${esc(n)}</li>`).join('')}</ul>` : '') +
          (comments.length ? `<h3>Comments</h3><ul>${comments.slice(0, 300).map(([a, c]) => `<li><code>${esc(a)}</code> ${esc(c)}</li>`).join('')}</ul>` : '')
        : '';
      const findings = f.findings?.length
        ? `<h3>Findings (${f.findings.length})</h3><table><thead><tr><th>Offset</th><th>Type</th><th>Confidence</th><th>Length</th><th>Reasons</th></tr></thead><tbody>${f.findings
            .slice(0, 1000)
            .map((x) => `<tr><td>0x${(x.offset >>> 0).toString(16).toUpperCase()}</td><td>${esc(String(x.type))}</td><td>${esc(String(x.confidence))}</td><td>${x.length ?? ''}</td><td>${esc((x.reasons ?? []).join('; '))}</td></tr>`)
            .join('')}</tbody></table>`
        : '';
      const bms = f.bookmarks?.length
        ? `<h3>Bookmarks (${f.bookmarks.length})</h3><ul>${f.bookmarks.slice(0, 500).map((b) => `<li><code>0x${(b.offset >>> 0).toString(16).toUpperCase()}</code> ${esc(b.name)}${b.note ? ` - ${esc(b.note)}` : ''}</li>`).join('')}</ul>`
        : '';
      const ev = f.evidence?.length
        ? `<h3>Evidence (${f.evidence.length})</h3><ul>${f.evidence.map((e) => `<li><strong>${esc(e.kind)}</strong>: ${esc(e.summary)}</li>`).join('')}</ul>`
        : '';
      return `<section class="file"><h2>${esc(f.name)}</h2><p class="meta">${f.size} bytes &middot; SHA-256 <code>${esc(f.sha256)}</code></p>${f.notes ? `<p>${esc(f.notes)}</p>` : ''}${ann}${findings}${bms}${ev}</section>`;
    })
    .join('\n');
  const iocs = value.iocs
    ? (() => {
        const groups = [['URLs', value.iocs!.urls], ['IP addresses', value.iocs!.ips], ['Hashes', value.iocs!.hashes], ['Emails', value.iocs!.emails]] as const;
        const html = groups.filter(([, list]) => list.length).map(([label, list]) => `<h3>${esc(label)} (${list.length})</h3><ul>${list.slice(0, 200).map((v) => `<li><code>${esc(v)}</code></li>`).join('')}</ul>`).join('');
        return html ? `<h2>Indicators of compromise</h2>${html}` : '';
      })()
    : '';
  const history = value.history.length
    ? `<h2>History</h2><ul>${value.history.slice(-200).map((h) => `<li>${esc(formatTime(h.at))} <strong>${esc(h.action)}</strong>: ${esc(h.detail)}</li>`).join('')}</ul>`
    : '';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>XZvac case: ${esc(value.name)}</title>
<style>
:root{color-scheme:dark}body{margin:0;padding:24px;background:#0b0b0b;color:#d4d4d4;font:15px/1.45 system-ui,sans-serif}h1{font-size:22px;margin:0 0 4px}h2{font-size:17px;margin:24px 0 6px;border-bottom:1px solid #2a2a2a;padding-bottom:4px}h3{font-size:14px;margin:16px 0 4px;color:#bdbdbd}.meta{color:#9a9a9a}section.file{border:1px solid #2a2a2a;border-radius:6px;padding:10px 14px;margin:14px 0;background:#111}table{border-collapse:collapse;width:100%;font-size:12px}th,td{border:1px solid #2a2a2a;padding:4px 6px;text-align:left;vertical-align:top}th{background:#171717}code{font-family:ui-monospace,Consolas,monospace;color:#9ecbff}ul{padding-left:22px}
</style></head><body>
<h1>XZvac case: ${esc(value.name)}</h1>
<div class="meta">Created ${esc(formatTime(value.createdAt))} &middot; Updated ${esc(formatTime(value.updatedAt))} &middot; ${value.files.length} file(s)</div>
${value.notes.trim() ? `<h2>Notes</h2><pre style="white-space:pre-wrap">${esc(value.notes.trim())}</pre>` : ''}
${iocs}
${files || '<p class="meta">No files in this case yet.</p>'}
${history}
<p class="meta">Standalone script-free report generated by XZvac.</p>
</body></html>
`;
}

export interface CaseRecipeStep {
  op: 'hash' | 'info' | 'scan' | 'strings' | 'containers' | 'report';
  minLength?: number;
  max?: number;
}

export function parseRecipe(text: string): { ok: true; steps: CaseRecipeStep[] } | { ok: false; error: string } {
  if (text.length > 32 * 1024) return { ok: false, error: 'Recipe is too large (limit 32 KB).' };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: 'Recipe is not valid JSON.' };
  }
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 50) return { ok: false, error: 'Recipe must be a non-empty JSON array of up to 50 steps.' };
  const allowed = new Set(['hash', 'info', 'scan', 'strings', 'containers', 'report']);
  const steps: CaseRecipeStep[] = [];
  for (let i = 0; i < raw.length; i++) {
    const r = raw[i];
    if (!isObject(r) || typeof r.op !== 'string' || !allowed.has(r.op)) return { ok: false, error: `Step ${i + 1}: op must be one of ${[...allowed].join(', ')}.` };
    const step: CaseRecipeStep = { op: r.op as CaseRecipeStep['op'] };
    if (r.minLength !== undefined) {
      if (typeof r.minLength !== 'number' || !Number.isSafeInteger(r.minLength) || r.minLength < 1 || r.minLength > 4096) return { ok: false, error: `Step ${i + 1}: minLength must be 1-4096.` };
      step.minLength = r.minLength;
    }
    if (r.max !== undefined) {
      if (typeof r.max !== 'number' || !Number.isSafeInteger(r.max) || r.max < 1 || r.max > 100000) return { ok: false, error: `Step ${i + 1}: max must be 1-100000.` };
      step.max = r.max;
    }
    for (const k of Object.keys(r)) if (!['op', 'minLength', 'max'].includes(k)) return { ok: false, error: `Step ${i + 1}: unknown key '${k}'.` };
    steps.push(step);
  }
  return { ok: true, steps };
}
