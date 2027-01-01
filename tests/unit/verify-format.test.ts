import { describe, expect, it } from 'vitest';
import {
  formatCheckLines,
  formatVerifyItems,
  formatVerifyReport,
  postLine,
  summarize,
  totalCounts,
  type CheckResult,
  type VerifyReport,
} from '../../src/shell/verify-format';

function check(over: Partial<CheckResult> = {}): CheckResult {
  return { id: 'cpu', label: 'CPU cores', status: 'ok', value: '8 logical cores', ms: 0.2, ...over };
}

const emptyFs = {
  dbPresent: true,
  opfsPresent: true,
  files: 2,
  dirs: 5,
  blobs: 2,
  blobsBytes: 1234,
  snapshots: 1,
  orphans: 0,
  orphanBytes: 0,
  missingBlobs: [],
  sizeMismatches: [],
  badInodes: [],
  badParents: [],
  unreachable: 0,
  snapshotMissing: 0,
  journalRecords: 0,
  journalPending: 0,
  journalCorrupt: false,
  hashesChecked: 0,
  hashesFailed: [],
  deepBlobsChecked: 0,
  deepBlobFailures: [],
  snapshotBad: [],
  settingsKeys: 3,
  lastAppliedSeq: 12,
};

function report(over: Partial<VerifyReport> = {}): VerifyReport {
  const works = [
    { id: 'worker', label: 'Verify worker', status: 'ok' as const, value: 'running' },
    { id: 'cpu', label: 'CPU cores', status: 'ok' as const, value: '8 logical cores' },
  ];
  const fetched = [{ id: 'precache', label: 'Precached files', status: 'ok' as const, value: '10 files: 10 in cache' }];
  const filesystem = [{ id: 'blobs', label: 'File blobs', status: 'ok' as const, value: '2 files match 2 blobs' }];
  const all = [...works, ...fetched, ...filesystem];
  return {
    ok: true,
    at: Date.UTC(2026, 11, 29, 12, 0, 0),
    ms: 42,
    counts: summarize(all),
    works,
    fetched,
    filesystem,
    fetchedInfo: {
      total: 10,
      cached: 10,
      network: 0,
      missing: [],
      swVersion: 'abc1234',
      cacheName: 'xzvac-abc1234',
      cacheActive: true,
      controlled: true,
      pageLoaded: 7,
      pageFailures: [],
    },
    fs: emptyFs,
    notes: [],
    ...over,
  };
}

describe('verify-format', () => {
  it('summarises statuses and formats POST/check lines like before', () => {
    expect(summarize([{ status: 'ok' }, { status: 'warn' }, { status: 'fail' }, { status: 'ok' }])).toEqual({ ok: 2, warn: 1, fail: 1 });
    expect(postLine(check())).toBe('CPU cores ......... 8 logical cores');
    expect(postLine(check({ status: 'warn', value: '1 logical core' }))).toContain('WARNING');
    expect(postLine(check({ status: 'fail', value: 'missing' }))).toContain('FAILED');
    const lines = formatCheckLines([check(), check({ id: 'opfs', label: 'OPFS', value: 'available', hint: 'blocked' })]);
    expect(lines[0]).toBe('  [ OK ]  CPU cores   8 logical cores');
    expect(lines[1]).toBe('  [ OK ]  OPFS        available');
    expect(lines[2]).toContain('blocked');
  });

  it('formats the full verification report with the three groups and totals', () => {
    const text = formatVerifyReport(report());
    expect(text).toContain('XZvac verification');
    expect(text).toContain('Works');
    expect(text).toContain('Fetched files');
    expect(text).toContain('10 files expected by the service worker: 10 in the cache, 0 fetched fresh, 0 missing.');
    expect(text).toContain('Service worker version: abc1234 (cache active); controller: yes.');
    expect(text).toContain('Filesystem data');
    expect(text).toContain('Total: 4 passed, 0 warnings, 0 failed');
  });

  it('reports failures, warnings, missing files and notes', () => {
    const works = [{ id: 'worker', label: 'Verify worker', status: 'ok' as const, value: 'running' }];
    const fetched = [
      { id: 'precache', label: 'Precached files', status: 'fail' as const, value: '10 files: 9 in cache, 0 fetched fresh, 1 missing', hint: 'Missing: ./assets/x.js' },
    ];
    const filesystem = [
      { id: 'blobs', label: 'File blobs', status: 'fail' as const, value: '1 missing' },
      { id: 'journal', label: 'Journal', status: 'warn' as const, value: '1 record not yet applied' },
    ];
    const r = report({
      ok: false,
      counts: summarize([...works, ...fetched, ...filesystem]),
      works,
      fetched,
      filesystem,
      fetchedInfo: { ...report().fetchedInfo, cached: 9, missing: ['./assets/x.js'] },
      notes: ['a note'],
      error: 'boom',
    });
    const text = formatVerifyReport(r);
    expect(text).toContain('The verify worker could not finish: boom');
    expect(text).toContain('[FAIL]  Precached files');
    expect(text).toContain('[WARN]  Journal');
    expect(text).toContain('Notes');
    expect(text).toContain('- a note');
    expect(text).toContain('Total: 1 passed, 1 warning, 2 failed');
    expect(totalCounts(r)).toEqual({ ok: 1, warn: 1, fail: 2 });
    expect(formatVerifyItems(filesystem)[0]).toBe('  [FAIL]  File blobs  1 missing');
  });
});
