import type { CommitInfo, FileReport, ImpactedCaller, Issue, MovedBlock, SymbolChange } from './types';
import { DEFAULT_ENGINE_OPTIONS } from './types';
import { invisibleChanges, readText } from './normalize';
import { diffOps } from './diff';
import { coalesce, markTerminator } from './hunks';
import { annotate, tokens } from './intraline';
import { movedBlocks } from './moved';
import { maskSource } from './mask';
import {
  buildSymbolMap,
  compareSymbols,
  dependencyChange,
  displaySymbol,
  findImpacted,
  formattingOnly,
  importsOnly,
  languageOf,
  rawTokens,
} from './symbols';
import { baseFacts, classifyFiles, detectGuardAdded, type FileFacts } from './classify';
import { runIssueRules } from './issues';

export interface FileReportInput {
  path: string;
  oldPath?: string;
  kind: 'added' | 'deleted' | 'modified' | 'renamed';
  oldText: string;
  newText: string;
  contextLines?: number;
  intraLineThreshold?: number;
  maxMyersD?: number;
  patience?: boolean;
  /** Other text files (path + text) for impact analysis and duplicate detection. */
  referenceFiles?: Array<{ path: string; text: string }>;
  rulesOff?: ReadonlySet<string> | string[];
  testChanged?: boolean;
  binary?: boolean;
  tooLarge?: boolean;
  note?: string;
}

function normalizeWs(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Compute a complete report for one file between two texts. */
export function computeFileReport(input: FileReportInput): FileReport {
  const tAll = performance.now();
  const contextLines = input.contextLines ?? DEFAULT_ENGINE_OPTIONS.contextLines;
  const language = languageOf(input.path || input.oldPath || '');
  const base: FileReport = {
    path: input.path,
    ...(input.oldPath ? { oldPath: input.oldPath } : {}),
    kind: input.kind,
    language,
    hunks: [],
    added: 0,
    removed: 0,
    unchanged: 0,
    churnPercent: 0,
    invisible: [],
    moved: [],
    symbols: [],
    impacted: [],
    commit: { type: 'chore', confidence: 'low', reasons: [] },
    issues: [],
    approximate: false,
    timings: {},
    oldLines: 0,
    newLines: 0,
    ends: { oldFinalNewline: false, newFinalNewline: false, oldLines: 0, newLines: 0 },
    ops: [],
    symbolChanges: [],
    unterminated: false,
    risk: 0,
    ...(input.binary ? { binary: true } : {}),
    ...(input.tooLarge ? { tooLarge: true } : {}),
    ...(input.note ? { note: input.note } : {}),
  };
  if (input.binary || input.tooLarge) {
    const ta = readText(input.oldText);
    const tb = readText(input.newText);
    base.oldLines = ta.lines.length;
    base.newLines = tb.lines.length;
    base.ends = { oldFinalNewline: ta.finalNewline, newFinalNewline: tb.finalNewline, oldLines: ta.lines.length, newLines: tb.lines.length };
    base.invisible = invisibleChanges(ta, tb);
    const f = baseFacts(input.path, input.kind, input.oldPath);
    f.isDocs = f.language === 'text' && /\.(txt|log)$/i.test(input.path) ? f.isDocs : f.isDocs;
    const cls = classifyFiles([f]);
    base.commit = cls.info;
    base.risk = 20;
    base.timings = { total: round2(performance.now() - tAll) };
    return base;
  }

  const tDiff = performance.now();
  const ta = readText(input.oldText);
  const tb = readText(input.newText);
  const ends = { oldFinalNewline: ta.finalNewline, newFinalNewline: tb.finalNewline, oldLines: ta.lines.length, newLines: tb.lines.length };
  const { ops, approximate } = diffOps(ta.lines, tb.lines, {
    patience: input.patience ?? DEFAULT_ENGINE_OPTIONS.patience,
    maxD: input.maxMyersD ?? DEFAULT_ENGINE_OPTIONS.maxMyersD,
  });
  const marked = markTerminator(ops, ends);
  const diffMs = performance.now() - tDiff;

  const tIntra = performance.now();
  annotate(marked, input.intraLineThreshold ?? DEFAULT_ENGINE_OPTIONS.intraLineThreshold);
  const intraMs = performance.now() - tIntra;

  const tSym = performance.now();
  const oldMask = maskSource(input.oldText, language);
  const newMask = maskSource(input.newText, language);
  const oldRaw = input.oldText.replace(/\r\n?/g, '\n');
  const newRaw = input.newText.replace(/\r\n?/g, '\n');
  const oldMap = buildSymbolMap(oldRaw, language, {
    mask: oldMask,
    rawLines: oldRaw.split('\n'),
    maskedLines: oldMask.masked.replace(/\r\n?/g, '\n').split('\n'),
  });
  const newMap = buildSymbolMap(newRaw, language, {
    mask: newMask,
    rawLines: newRaw.split('\n'),
    maskedLines: newMask.masked.replace(/\r\n?/g, '\n').split('\n'),
  });
  const symbolChanges: SymbolChange[] = compareSymbols(oldMap, newMap);
  const symMs = performance.now() - tSym;

  const hunks = coalesce(marked, contextLines);
  // Attribute each hunk to the innermost symbols it overlaps.
  for (const h of hunks) {
    const names: string[] = [];
    const hitNew = tb.lines.length > 0;
    const symbols = hitNew ? newMap.symbols : oldMap.symbols;
    const from = hitNew ? h.newStart : h.oldStart;
    const to = from + Math.max(0, (hitNew ? h.newCount : h.oldCount) - 1);
    for (const s of symbols) {
      if (s.startLine <= to && s.endLine >= from) {
        const label = displaySymbol(s);
        if (!names.includes(label)) names.push(label);
      }
    }
    // Narrow to the innermost (last) few scopes.
    h.scopes = names.slice(-3);
  }

  let added = 0;
  let removed = 0;
  let unchanged = 0;
  const addedTexts: string[] = [];
  for (const op of marked) {
    if (op.type === 'insert') {
      added++;
      addedTexts.push(op.text);
    } else if (op.type === 'delete') removed++;
    else unchanged++;
  }
  const churnPercent = Math.min(100, Math.round(((added + removed) / Math.max(1, ta.lines.length)) * 100));
  const moved: MovedBlock[] = movedBlocks(ops, 3);

  // Facts for classification and the tab summary.
  const facts = baseFacts(input.path, input.kind, input.oldPath);
  facts.language = language;
  facts.added = added;
  facts.removed = removed;
  facts.commentsOnly =
    normalizeWs(oldMask.masked) === normalizeWs(newMask.masked) &&
    rawTokens(input.oldText).join('\u0001') !== rawTokens(input.newText).join('\u0001');
  facts.formattingOnly =
    rawTokens(input.oldText).join('\u0001') === rawTokens(input.newText).join('\u0001') &&
    normalizeWs(input.oldText) !== normalizeWs(input.newText);
  facts.importsOnly = importsOnly(marked);
  const dep = input.path.toLowerCase().endsWith('package.json') ? dependencyChange(input.oldText, input.newText) : null;
  facts.dependencyChanged = !!dep && (dep.added.length + dep.removed.length + dep.changed.length > 0);
  facts.guardAdded = detectGuardAdded(addedTexts);
  for (const c of symbolChanges) {
    if (c.kind === 'added') {
      facts.symbolAdded = true;
      const sym = newMap.symbols.find((s) => s.name === c.name);
      if (sym?.exported) facts.newExport = true;
    } else if (c.kind === 'removed') {
      facts.symbolRemoved = true;
      const sym = oldMap.symbols.find((s) => s.name === c.name);
      if (sym?.exported) facts.removedExport = true;
    } else if (c.kind === 'signature') facts.signatureChanged = true;
    else if (c.kind === 'renamed') facts.symbolRenamed = true;
  }
  facts.symbolMoved = moved.length > 0 && !facts.symbolRenamed && added > 0 && removed > 0;

  // Impact analysis across the other text files we were given.
  const refs = (input.referenceFiles ?? []).filter((f) => f.path !== input.path);
  const targets: Array<{ symbol: string; note: string }> = [];
  for (const c of symbolChanges) {
    if (c.kind === 'removed') targets.push({ symbol: c.name, note: 'removed but still mentioned' });
    else if (c.kind === 'signature') targets.push({ symbol: c.name, note: 'signature changed' });
    else if (c.kind === 'renamed' && c.from) targets.push({ symbol: c.from, note: `renamed to ${c.name} (old name still mentioned)` });
    else if (c.kind === 'body') targets.push({ symbol: c.name, note: 'changed, still mentioned' });
  }
  const found = targets.length && refs.length ? findImpacted(targets, refs, 20) : { callers: [], more: {} };
  const impacted: ImpactedCaller[] = [...found.callers];
  for (const [symbol, count] of Object.entries(found.more)) {
    if (count > 0) impacted.push({ symbol, path: '', line: 0, note: `...and ${count} more text match${count === 1 ? '' : 'es'} not listed` });
  }
  facts.removedStillUsed = symbolChanges
    .filter((c) => c.kind === 'removed' || c.kind === 'renamed')
    .reduce((n, c) => n + (found.callers.filter((x) => x.symbol === (c.kind === 'renamed' ? c.from : c.name)).length), 0);
  facts.names = symbolChanges.slice(0, 8).map((c) => ({ name: c.name, change: c.kind, ...(c.from ? { from: c.from } : {}) }));

  const cls = classifyFiles([facts]);
  const off = input.rulesOff instanceof Set ? input.rulesOff : new Set(input.rulesOff ?? []);
  const report: FileReport = {
    ...base,
    hunks,
    added,
    removed,
    unchanged,
    churnPercent,
    invisible: invisibleChanges(ta, tb),
    moved,
    symbols: tb.lines.length > 0 || ta.lines.length === 0 ? newMap.symbols : oldMap.symbols,
    impacted,
    commit: cls.info,
    issues: [],
    approximate,
    timings: {},
    oldLines: ta.lines.length,
    newLines: tb.lines.length,
    ends,
    ops: marked,
    symbolChanges,
    unterminated: oldMask.unterminated || newMask.unterminated,
    facts,
  };
  report.issues = runIssueRules([report], {
    off,
    texts: { [input.path]: { oldText: input.oldText, newText: input.newText } },
    otherTexts: refs,
    ...(input.testChanged !== undefined ? { testChanged: input.testChanged } : {}),
  });
  // Risk 0..100: for ordering files for review, not a quality grade.
  const issueWeight = report.issues.reduce((n, i: Issue) => n + (i.severity === 'error' ? 8 : i.severity === 'warn' ? 4 : 1), 0);
  const risk =
    Math.min(40, churnPercent * 0.4) +
    (facts.removedExport ? 20 : 0) +
    Math.min(20, facts.removedStillUsed * 5) +
    (facts.symbolRenamed ? 5 : 0) +
    Math.min(20, issueWeight) +
    (facts.isTest || facts.isDocs || facts.isConfig ? 0 : 5);
  report.risk = Math.max(0, Math.min(100, Math.round(risk)));
  report.timings = {
    diff: round2(diffMs),
    intraline: round2(intraMs),
    symbols: round2(symMs),
    total: round2(performance.now() - tAll),
  };
  return report;
}

/** Re-run the workspace-wide rules (no-test, cross-file duplicates) with the full change set. */
export function refreshWorkspaceIssues(
  reports: FileReport[],
  texts: Record<string, { oldText: string; newText: string }>,
  rulesOff: ReadonlySet<string> | string[],
  referenceFiles?: Array<{ path: string; text: string }>,
): FileReport[] {
  const off = rulesOff instanceof Set ? rulesOff : new Set(rulesOff);
  const testChanged = reports.some((r) => /(^|[\\/])(tests?|__tests__|spec)([\\/]|$)|[._-](test|spec)\.[^.\\/]+$/i.test(r.path));
  const otherTexts = [
    ...(referenceFiles ?? []),
    ...reports.map((r) => ({ path: r.path, text: texts[r.path]?.oldText ?? '' })),
  ];
  for (const r of reports) {
    r.issues = runIssueRules([r], {
      off,
      texts: { [r.path]: texts[r.path] ?? { oldText: '', newText: '' } },
      otherTexts: otherTexts.filter((o) => o.path !== r.path),
      testChanged,
    });
  }
  return reports;
}

/** One-line summary line for a report (used by tables and the terminal). */
export function reportWhat(r: FileReport): string {
  if (r.symbolChanges.length) {
    const parts = r.symbolChanges.slice(0, 2).map((c) => {
      if (c.kind === 'added') return `+${c.name}`;
      if (c.kind === 'removed') return `-${c.name}`;
      if (c.kind === 'renamed') return `${c.from ?? '?'}->${c.name}`;
      if (c.kind === 'signature') return `${c.name}: signature`;
      return c.name;
    });
    return parts.join(', ') + (r.symbolChanges.length > 2 ? ` +${r.symbolChanges.length - 2}` : '');
  }
  if (r.binary) return 'binary';
  if (r.tooLarge) return 'too large';
  if (r.invisible.length && !r.hunks.length) return r.invisible[0]!;
  if (r.kind === 'added') return 'new file';
  if (r.kind === 'deleted') return 'removed';
  if (r.kind === 'renamed') return 'renamed';
  return r.hunks.length ? 'changed' : 'content changed';
}

export function formatReportCounts(r: FileReport): string {
  return `+${r.added} -${r.removed}`;
}

export function lineRanges(r: FileReport): string {
  if (!r.hunks.length) return '-';
  const parts: string[] = [];
  for (const h of r.hunks) {
    const start = h.newStart;
    const len = Math.max(h.newCount, 1);
    parts.push(len <= 1 ? `${start}` : `${start}-${start + len - 1}`);
  }
  return parts.join(', ');
}

export function tokensOfSource(text: string): string[] {
  return tokens(text);
}
