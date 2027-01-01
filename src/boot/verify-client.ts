/**
 * Main-thread client for the independent verify worker. Loaded lazily so the startup
 * bundle stays small; every call has a timeout and restarts a dead or hung worker.
 */
import * as Comlink from 'comlink';
import type {
  AssetFreshness,
  BiosRequest,
  BiosResult,
  CheckResult,
  VerifyHost,
  VerifyItem,
  VerifyReport,
  VerifyRequest,
  VerifyWorkerApi,
} from '../shell/verify-format';
import { formatVerifyItems } from '../shell/verify-format';

let remote: Comlink.Remote<VerifyWorkerApi> | undefined;
let raw: Worker | undefined;

function client(): Comlink.Remote<VerifyWorkerApi> {
  if (!remote) {
    raw = new Worker(new URL('../workers/verify.worker.ts', import.meta.url), { type: 'module', name: 'xzvac-verify' });
    remote = Comlink.wrap<VerifyWorkerApi>(raw);
  }
  return remote;
}

/** Terminate the worker; the next call starts a fresh one. */
function dropVerifyWorker(): void {
  try {
    raw?.terminate();
  } catch {
    /* already gone */
  }
  raw = undefined;
  remote = undefined;
}

function errorText(e: unknown): string {
  const m = (e as { message?: string } | undefined)?.message;
  return m && m.trim() ? m.trim() : String(e);
}

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} took longer than ${Math.round(ms / 1000)} s.`)), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function pageResourceInfo(): Pick<VerifyRequest, 'pageLoaded' | 'pageFailures' | 'controlled' | 'baseUrl'> {
  const failures: string[] = [];
  let loaded = 0;
  try {
    const entries = performance.getEntriesByType('resource') as Array<PerformanceResourceTiming & { responseStatus?: number }>;
    for (const e of entries) {
      if (!e.name.startsWith(location.origin)) continue;
      if (e.initiatorType === 'fetch' || e.initiatorType === 'xmlhttprequest' || e.initiatorType === 'beacon') continue;
      const status = e.responseStatus;
      if (typeof status === 'number' && status >= 400) failures.push(`${new URL(e.name).pathname} (${status})`);
      else if (e.name.includes('/assets/') || /\.(js|css|woff2?|json|webmanifest|svg|png)(\?|$)/.test(e.name)) loaded++;
    }
  } catch {
    /* resource timing unavailable */
  }
  let controlled = false;
  try {
    controlled = !!navigator.serviceWorker?.controller;
  } catch {
    /* ignore */
  }
  return { pageLoaded: loaded, pageFailures: failures, controlled, baseUrl: new URL('./', location.href).href };
}

export async function runVerify(deep = false): Promise<VerifyReport> {
  try {
    const req: VerifyRequest = { ...pageResourceInfo(), deep };
    return await withTimeout(client().verify(req), deep ? 120_000 : 30_000, 'The self-check');
  } catch (e) {
    dropVerifyWorker();
    throw new Error(errorText(e));
  }
}

export async function runFreshness(): Promise<AssetFreshness> {
  try {
    const info = pageResourceInfo();
    return await withTimeout(
      client().freshness({ ...(info.baseUrl !== undefined ? { baseUrl: info.baseUrl } : {}), controlled: !!info.controlled }),
      15_000,
      'The offline freshness check',
    );
  } catch (e) {
    dropVerifyWorker();
    throw new Error(errorText(e));
  }
}

export async function runChecks(): Promise<CheckResult[]> {
  try {
    return await withTimeout(client().runChecks(), 30_000, 'The checks');
  } catch (e) {
    dropVerifyWorker();
    throw new Error(errorText(e));
  }
}

export async function runBios(req: BiosRequest, host: VerifyHost): Promise<BiosResult> {
  try {
    return await client().runBios(req, Comlink.proxy(host));
  } catch (e) {
    dropVerifyWorker();
    return { ok: false, error: errorText(e) };
  }
}

function groupTitle(report: VerifyReport): string[] {
  const failed: VerifyItem[] = [...report.works, ...report.fetched, ...report.filesystem].filter((i) => i.status === 'fail');
  const warned: VerifyItem[] = [...report.fetched, ...report.filesystem].filter((i) => i.status === 'warn');
  const lines: string[] = [];
  if (failed.length) {
    lines.push('', 'Failures:');
    lines.push(...formatVerifyItems(failed));
  }
  if (warned.length) {
    lines.push('', 'Warnings:');
    lines.push(...formatVerifyItems(warned.slice(0, 8)));
  }
  return lines;
}

/** Text for the recovery box after typing `launch help`: a fresh self-check plus steps. */
export async function recoveryHelpText(): Promise<string> {
  const lines: string[] = ['XZvac recovery help', ''];
  let report: VerifyReport | undefined;
  try {
    report = await runVerify(false);
  } catch (e) {
    lines.push(`The independent self-check could not run: ${errorText(e)}`);
  }
  if (report) {
    lines.push(
      `Self-check (independent worker, ${Math.round(report.ms)} ms): ${report.counts.ok} passed, ${report.counts.warn} warning${
        report.counts.warn === 1 ? '' : 's'
      }, ${report.counts.fail} failed.`,
    );
    lines.push(...groupTitle(report));
    if (report.counts.fail === 0) {
      lines.push('', 'No hard failures were found: your stored files, the index and the fetched app files look intact.');
    }
    if (report.fs.files > 0 && report.counts.fail > 0) {
      lines.push('', `Your library still lists ${report.fs.files} file${report.fs.files === 1 ? '' : 's'} and ${report.fs.blobs} stored blob${report.fs.blobs === 1 ? '' : 's'}. Back up as soon as the prompt works.`);
    }
  }
  lines.push(
    '',
    'What to try:',
    '  1. Press Reload (below). If this was a temporary error, the normal prompt comes back.',
    '  2. If the prompt works, type "backup" to save a zip, then "verify" for the full report.',
    '  3. Do not clear this site\'s browser data: your files live in this browser profile.',
    '  4. If the prompt never starts, allow site data / storage for this page, then reload.',
    '',
    'Only "launch help" is accepted in this box. Press Esc to close it when the error is not fatal.',
  );
  return lines.join('\n');
}
