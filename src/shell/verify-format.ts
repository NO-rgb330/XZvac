/**
 * Shared result shapes and plain-text formatting for the independent verify worker,
 * the `check`, `verify` and `bios` commands and the recovery box. Pure data + string
 * helpers only, so it is safe to load in a worker, the main thread or a lazy cmd chunk.
 */

import type { ClientInfo, KeyStream, ScreenKind } from './protocol';

export type Status = 'ok' | 'warn' | 'fail';

export interface CheckResult {
  id: string;
  label: string;
  status: Status;
  value: string;
  hint?: string;
  ms: number;
}

export interface VerifyItem {
  id: string;
  label: string;
  status: Status;
  value: string;
  hint?: string;
}

export interface VerifyCounts {
  ok: number;
  warn: number;
  fail: number;
}

export interface VerifyFetched {
  /** Number of files in the service worker's precache list. */
  total: number;
  cached: number;
  network: number;
  missing: string[];
  swVersion: string | null;
  cacheName: string | null;
  cacheActive: boolean;
  controlled: boolean;
  pageLoaded: number;
  pageFailures: string[];
}

export interface VerifyFs {
  dbPresent: boolean;
  opfsPresent: boolean;
  files: number;
  dirs: number;
  blobs: number;
  blobsBytes: number;
  snapshots: number;
  orphans: number;
  orphanBytes: number;
  missingBlobs: string[];
  sizeMismatches: string[];
  badInodes: string[];
  badParents: string[];
  unreachable: number;
  snapshotMissing: number;
  journalRecords: number;
  journalPending: number;
  journalCorrupt: boolean;
  hashesChecked: number;
  hashesFailed: string[];
  deepBlobsChecked: number;
  deepBlobFailures: string[];
  snapshotBad: string[];
  settingsKeys: number;
  lastAppliedSeq: number | null;
}

export interface VerifyReport {
  ok: boolean;
  at: number;
  ms: number;
  counts: VerifyCounts;
  works: VerifyItem[];
  fetched: VerifyItem[];
  filesystem: VerifyItem[];
  fetchedInfo: VerifyFetched;
  fs: VerifyFs;
  notes: string[];
  error?: string;
}

/** What the verify worker needs to know about the page that asked for a check. */
export interface VerifyRequest {
  /** Absolute URL of the app folder (e.g. https://host/XZvac/). Relative precache paths resolve against it. */
  baseUrl?: string;
  controlled?: boolean;
  pageLoaded?: number;
  pageFailures?: string[];
  /** Hash every referenced live/snapshot blob and validate snapshot metadata (default true). */
  deep?: boolean;
}

/** Lightweight offline-cache check for the freshness badge. */
export interface AssetFreshness {
  version: string | null;
  cacheName: string | null;
  cacheActive: boolean;
  controlled: boolean;
  total: number;
  cached: number;
  missing: number;
  stale: boolean;
}

/** One run of text in a BIOS frame, coloured by VGA palette index (0-15). */
export interface BiosRun {
  t: string;
  fg: number;
  bg: number;
  bold?: boolean;
}

export interface BiosLine {
  runs: BiosRun[];
}

/** Full-screen BIOS frame: 80x25 cells grouped into runs, rendered by the page overlay. */
export interface BiosFrame {
  cols: number;
  rows: number;
  /** Palette index for the letterbox background outside the grid. */
  bg: number;
  lines: BiosLine[];
}

/** A command the BIOS can enable or disable (name, aliases, group, one-line summary). */
export interface BiosCommandInfo {
  name: string;
  aliases: string[];
  group: string;
  summary: string;
}

/**
 * Page-side host the verify worker calls for the full-screen BIOS and settings.
 * Everything is forwarded through Comlink.
 */
export interface VerifyHost {
  biosRender(frame: BiosFrame | null): void | Promise<void>;
  enterScreen(kind: ScreenKind): Promise<KeyStream>;
  applySetting(key: string, value: unknown): void | Promise<void>;
  saveSetting(key: string, value: unknown): Promise<void>;
  clientInfo(): Promise<ClientInfo>;
  requestPersistence(): Promise<boolean>;
  /** Delete all filesystem data and start a new slate; the page reloads afterwards. */
  wipeAll(): Promise<void>;
  /** Pick a text file on the page and return its contents (null when cancelled). */
  importTextFile(accept: string): Promise<string | null>;
  /** Download a generated text file from the page. */
  exportTextFile(name: string, text: string, mime?: string): void;
}

export type BiosMode = 'full' | 'quick' | 'setup';

export interface BiosRequest {
  mode: BiosMode;
  theme: 'gray' | 'blue';
  orphanAt: number;
  version: string;
  buildHash: string;
  buildDate: string;
  commands: BiosCommandInfo[];
}

export interface BiosResult {
  ok: boolean;
  error?: string;
  /** POST results for the BIOS log (saved by the core worker). */
  results?: CheckResult[];
  /** Text for the core worker to print (quick POST output or the too-small fallback). */
  text?: string;
  saveLog?: boolean;
  runAfter?: string;
  saved?: boolean;
  /** True when the user wiped all data from the BIOS (the page reloads). */
  wiped?: boolean;
}

/** The API the independent verify worker exposes over Comlink. */
export interface VerifyWorkerApi {
  verify(input?: VerifyRequest): Promise<VerifyReport>;
  runChecks(): Promise<CheckResult[]>;
  runBios(req: BiosRequest, host: VerifyHost): Promise<BiosResult>;
  freshness(input?: { baseUrl?: string; controlled?: boolean }): Promise<AssetFreshness>;
}

export function summarize(results: Array<{ status: Status }>): VerifyCounts {
  const out = { ok: 0, warn: 0, fail: 0 };
  for (const r of results) out[r.status]++;
  return out;
}

export function totalCounts(report: VerifyReport): VerifyCounts {
  return summarize([...report.works, ...report.fetched, ...report.filesystem]);
}

/** Text lines shared by POST (`bios --quick`), DIAG and `check`. */
export function postLine(r: CheckResult): string {
  const dots = '.'.repeat(Math.max(3, 18 - r.label.length));
  const tail = r.status === 'ok' ? '' : r.status === 'warn' ? '   WARNING' : '   FAILED';
  return `${r.label} ${dots} ${r.value}${tail}`;
}

export function formatCheckLines(results: CheckResult[]): string[] {
  const lines: string[] = [];
  const labelWidth = Math.max(...results.map((r) => r.label.length), 10);
  for (const r of results) {
    const tag = r.status === 'ok' ? '[ OK ]' : r.status === 'warn' ? '[WARN]' : '[FAIL]';
    lines.push(`  ${tag}  ${r.label.padEnd(labelWidth)}  ${r.value}`);
    if (r.hint) lines.push(`          ${' '.repeat(labelWidth)}  ${r.hint}`);
  }
  return lines;
}

export function formatVerifyItems(items: VerifyItem[]): string[] {
  const lines: string[] = [];
  const labelWidth = Math.max(...items.map((r) => r.label.length), 10);
  for (const r of items) {
    const tag = r.status === 'ok' ? '[ OK ]' : r.status === 'warn' ? '[WARN]' : '[FAIL]';
    lines.push(`  ${tag}  ${r.label.padEnd(labelWidth)}  ${r.value}`);
    if (r.hint) lines.push(`          ${' '.repeat(labelWidth)}  ${r.hint}`);
  }
  return lines;
}

function countsLine(name: string, c: VerifyCounts): string {
  return `${name}: ${c.ok} passed, ${c.warn} warning${c.warn === 1 ? '' : 's'}, ${c.fail} failed`;
}

/** Full plain-text report for the `verify` command. */
export function formatVerifyReport(report: VerifyReport): string {
  const lines: string[] = [];
  lines.push(`XZvac verification  (${new Date(report.at).toISOString()}, ${Math.round(report.ms)} ms)`);
  if (report.error) {
    lines.push('', `The verify worker could not finish: ${report.error}`);
  }
  lines.push('');
  lines.push(`  Works       ${report.works.length} checked, ${report.works.filter((i) => i.status === 'fail').length} failed`);
  lines.push(`  Fetched     ${report.fetched.length} checked, ${report.fetched.filter((i) => i.status === 'fail').length} failed`);
  lines.push(`  Filesystem  ${report.filesystem.length} checked, ${report.filesystem.filter((i) => i.status === 'fail').length} failed`);
  const f = report.fetchedInfo;
  lines.push('');
  lines.push('Works');
  lines.push(...formatVerifyItems(report.works));
  lines.push('', 'Fetched files');
  lines.push(
    `  ${f.total} file${f.total === 1 ? '' : 's'} expected by the service worker: ${f.cached} in the cache, ${f.network} fetched fresh, ${f.missing.length} missing.`,
  );
  if (f.swVersion) lines.push(`  Service worker version: ${f.swVersion}${f.cacheActive ? ' (cache active)' : ' (cache not found)'}; controller: ${f.controlled ? 'yes' : 'no'}.`);
  lines.push(...formatVerifyItems(report.fetched));
  lines.push('', 'Filesystem data');
  lines.push(...formatVerifyItems(report.filesystem));
  if (report.notes.length) {
    lines.push('', 'Notes');
    for (const n of report.notes) lines.push(`  - ${n}`);
  }
  const all = totalCounts(report);
  lines.push('', countsLine('Total', all));
  return lines.join('\n') + '\n';
}
