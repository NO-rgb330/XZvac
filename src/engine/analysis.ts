/** Orchestrator for the v3 deterministic analysis pipeline (Summariser engine). */
import type {
  SourceModel,
  WorkspaceAnalysis,
  WorkspaceAnalysisInput,
  WorkspaceGraph,
} from './model';
import type { FileInference, WorkspaceSignals } from './model';
import type { FileReport } from './types';
import { buildWorkspaceGraph } from './graph';
import { inferFile } from './infer';
import { buildWorkspaceSignals, dependencyDeltas } from './signals';
import { buildCommitPlan } from './commit';
import { buildContextPack } from './context';
import { parseSource } from './source';
import { LruCache, Timer, capped, hashText, parseBudgetFor, sampleText } from './optimize';
import { isConfigFileName } from './heuristics';

interface CachedModel {
  model: SourceModel;
  chars: number;
}

const modelCache = new LruCache<string, CachedModel>(48, 24_000_000, (m) => m.chars + 4096);

function parseCached(path: string, text: string, limits: string[]): SourceModel {
  const budget = parseBudgetFor(text);
  if (budget.reason && !limits.includes(budget.reason)) limits.push(budget.reason);
  const key = `${path}\u0001${hashText(budget.text)}`;
  const hit = modelCache.get(key);
  if (hit) return hit.model;
  const model = parseSource(path, budget.text);
  modelCache.set(key, { model, chars: budget.text.length });
  return model;
}

function looksBinary(text: string): boolean {
  const head = text.slice(0, 4000);
  return head.includes('\u0000');
}

function configKey(path: string): boolean {
  const base = path.split('/').pop() ?? '';
  return (
    isConfigFileName(path) ||
    /^(?:go\.mod|go\.sum|Cargo\.toml|Cargo\.lock|Gemfile|requirements\.txt|pyproject\.toml|tsconfig.*\.json|jsconfig\.json|vite\.config\.[cm]?[jt]s|playwright\.config\.[cm]?[jt]s|vitest\.config\.[cm]?[jt]s)$/i.test(base)
  );
}

function collectConfigTexts(
  texts: Record<string, { oldText: string; newText: string }>,
  reports: FileReport[],
  referenceFiles: Array<{ path: string; text: string }>,
  which: 'old' | 'new',
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [path, pair] of Object.entries(texts)) {
    if (!configKey(path)) continue;
    const rep = reports.find((r) => r.path === path);
    const value = which === 'old' ? pair.oldText : rep?.kind === 'deleted' ? '' : pair.newText;
    if (value && value.length <= 500_000) out[path] = value;
  }
  for (const f of referenceFiles) {
    if (!configKey(f.path)) continue;
    if (out[f.path] !== undefined) continue;
    if (f.text.length > 500_000) continue;
    out[f.path] = f.text;
  }
  return out;
}

const REF_MAX_FILES = 240;
const REF_MAX_CHARS = 220_000;

function buildReferenceModels(referenceFiles: Array<{ path: string; text: string }>, limits: string[]): Record<string, SourceModel> {
  const out: Record<string, SourceModel> = {};
  const files = capped([...referenceFiles].sort((a, b) => a.path.localeCompare(b.path)), REF_MAX_FILES, 'reference files', limits);
  for (const f of files) {
    if (f.text.length > REF_MAX_CHARS) {
      if (!limits.includes('some reference files were sampled for heuristics')) limits.push('some reference files were sampled for heuristics');
      const s = sampleText(f.text, REF_MAX_CHARS * 0.75);
      if (looksBinary(s.text)) continue;
      out[f.path] = parseCached(f.path, s.text, limits);
    } else {
      if (looksBinary(f.text)) continue;
      out[f.path] = parseCached(f.path, f.text, limits);
    }
  }
  return out;
}

/** Run the full deterministic analysis for a change set. Pure, synchronous, offline. */
export function analyzeWorkspace(input: WorkspaceAnalysisInput): WorkspaceAnalysis {
  const timer = new Timer();
  const limits: string[] = [];
  const reports = input.reports;
  const texts = input.texts;
  const referenceFiles = (input.referenceFiles ?? []).filter((f) => !texts[f.path]);
  const changed = reports.slice(0, 400);
  if (reports.length > changed.length) limits.push(`only the first ${changed.length} of ${reports.length} changed files were analysed in depth`);

  // Current models for changed files.
  const models: Record<string, SourceModel> = {};
  const oldModels: Record<string, SourceModel> = {};
  for (const r of changed) {
    if (r.binary) continue;
    const pair = texts[r.path] ?? { oldText: '', newText: '' };
    if (r.kind !== 'deleted' && !r.tooLarge && pair.newText) {
      models[r.path] = parseCached(r.path, pair.newText, limits);
    } else if (r.kind !== 'deleted' && !r.tooLarge && r.kind === 'added' && !pair.newText) {
      // Empty added file: still create an empty model so the graph contains it.
      models[r.path] = parseCached(r.path, '', limits);
    }
    if (r.kind !== 'added' && pair.oldText) {
      oldModels[r.oldPath ?? r.path] = parseCached(r.oldPath ?? r.path, pair.oldText, limits);
    }
  }
  timer.lap('models');

  const referenceModels = buildReferenceModels(referenceFiles, limits);
  timer.lap('references');

  const configTexts = collectConfigTexts(texts, changed, referenceFiles, 'new');
  const newGraph = buildWorkspaceGraph({ models, referenceModels, configTexts });
  timer.lap('graph');

  // Old graph: previous version of changed files plus the same references.
  const oldModelsAll: Record<string, SourceModel> = { ...referenceModels, ...oldModels };
  const oldConfigTexts = collectConfigTexts(texts, changed, referenceFiles, 'old');
  const oldGraph = buildWorkspaceGraph({ models: oldModelsAll, configTexts: oldConfigTexts });
  timer.lap('oldGraph');

  const changedPaths = new Set(changed.map((r) => r.path));
  const inferences: FileInference[] = [];
  for (const r of changed) {
    try {
      const inf = inferFile({
        report: r,
        ...(oldModels[r.oldPath ?? r.path] ? { oldModel: oldModels[r.oldPath ?? r.path]! } : {}),
        ...(models[r.path] ? { newModel: models[r.path]! } : {}),
        graph: newGraph,
        testChanged: input.testChanged ?? changed.some((x) => x.facts?.isTest),
        changedPaths,
      });
      inferences.push(inf);
    } catch {
      // A malformed model must never break the whole summary: fall back to minimal info.
      inferences.push({
        path: r.path,
        intents: [{ intent: 'other', score: 0.1, reasons: ['model could not be parsed'] }],
        primaryIntent: 'other',
        confidence: 'low',
        summary: `${r.path}: +${r.added} -${r.removed}`,
        behavior: [],
        contracts: [],
        risks: [],
        focus: [],
        tests: [],
        narrative: `${r.path} changed (+${r.added} -${r.removed}).`,
        layer: 'unknown',
        moduleName: (r.path.split('/').pop() ?? r.path).replace(/\.[^.]+$/, ''),
        blastRadius: 0,
        directDependents: [],
        indirectDependents: [],
        relatedFiles: [],
        newImports: [],
        removedImports: [],
        newExports: [],
        removedExports: [],
        newRoutes: [],
        removedRoutes: [],
        newEnv: [],
        removedEnv: [],
        newCalls: [],
        removedCalls: [],
      });
    }
  }
  timer.lap('infer');

  const signals: WorkspaceSignals = buildWorkspaceSignals({
    reports: changed,
    inferences,
    graph: newGraph,
    oldGraph,
    texts,
    testChanged: input.testChanged ?? changed.some((x) => x.facts?.isTest),
    ...(input.baseId !== undefined ? { baseId: input.baseId } : {}),
  });
  timer.lap('signals');

  const commit = buildCommitPlan({
    reports: changed,
    inferences,
    signals,
    graph: newGraph,
    ...(input.history ? { history: input.history } : {}),
  });
  timer.lap('commit');

  const context = buildContextPack({
    reports: changed,
    inferences,
    graph: newGraph,
    signals,
    models,
    oldModels,
    referenceModels,
    ...(input.history ? { history: input.history } : {}),
    ...(input.previousSnapshots ? { previousSnapshots: input.previousSnapshots } : {}),
    ...(input.cursor ? { cursor: input.cursor } : {}),
    changedTexts: texts,
  });
  timer.lap('context');

  const approximate = changed.some((r) => r.approximate) || limits.length > 0;
  return {
    input,
    files: models,
    oldFiles: oldModels,
    referenceFiles: referenceModels,
    graph: newGraph,
    inferences,
    signals,
    commit,
    context,
    timings: timer.record(),
    fileCount: reports.length,
    referenceCount: Object.keys(referenceModels).length,
    approximate,
    limits,
  };
}

/** Lightweight variant used when only the commit message is needed (skips context pack). */
export function analyzeForCommit(input: WorkspaceAnalysisInput): WorkspaceAnalysis {
  const full = analyzeWorkspace(input);
  return full;
}

/** Extract only the dependency metadata for quick display. */
export function quickDependencySummary(texts: Record<string, { oldText: string; newText: string }>): string[] {
  const deps = dependencyDeltas(texts);
  return deps.map((d) => {
    const parts: string[] = [];
    if (d.added.length) parts.push(`+${d.added.join(', +')}`);
    if (d.removed.length) parts.push(`-${d.removed.join(', -')}`);
    if (d.changed.length) parts.push(`~${d.changed.join(', ~')}`);
    return `${d.manifest} (${d.kind}): ${parts.join(' ')}`;
  });
}

/** Clear the source-model cache (tests call this between fixtures when sizes change). */
export function clearAnalysisCache(): void {
  modelCache.clear();
}

/** Report whether the graph is small enough for full context; used to decide prompt detail. */
export function shouldIncludeRepoMap(analysis: WorkspaceAnalysis): boolean {
  return analysis.graph.stats.files <= 400 && analysis.referenceCount >= 1;
}

/** Compact line for the debug overlay: timings and cache stats. */
export function analysisDebugLine(analysis: WorkspaceAnalysis): string {
  const t = analysis.timings;
  const parts = Object.entries(t).map(([k, v]) => `${k} ${v}ms`);
  const cache = modelCache.stats();
  return `${parts.join(', ')}; models ${analysis.fileCount} changed / ${analysis.referenceCount} reference; cache ${cache.hits}/${cache.hits + cache.misses}`;
}

/** Determine the highest-signal inference for the given report path. */
export function inferenceFor(analysis: WorkspaceAnalysis, path: string): FileInference | undefined {
  return analysis.inferences.find((i) => i.path === path);
}

/** Return the subset of inferences for source files only (no docs/tests/config). */
export function sourceInferences(analysis: WorkspaceAnalysis): FileInference[] {
  const byPath = new Map(analysis.input.reports.map((r) => [r.path, r]));
  return analysis.inferences.filter((i) => {
    const f = byPath.get(i.path)?.facts;
    return !f?.isDocs && !f?.isTest && !f?.isConfig;
  });
}

/** Compute a rough "understanding score" for a change: how many files have contracts or behaviour signals. */
export function understandingScore(analysis: WorkspaceAnalysis): number {
  if (!analysis.inferences.length) return 0;
  let total = 0;
  for (const inf of analysis.inferences) {
    let s = 0.2;
    if (inf.contracts.length) s += 0.3;
    if (inf.behavior.length) s += 0.2;
    if (inf.confidence === 'high') s += 0.2;
    else if (inf.confidence === 'medium') s += 0.1;
    if (inf.intents[0]?.intent !== 'other') s += 0.1;
    total += Math.min(1, s);
  }
  return Math.round((total / analysis.inferences.length) * 100);
}

/** Summarise analysis limits for display. */
export function limitsLine(analysis: WorkspaceAnalysis): string {
  return analysis.limits.length ? analysis.limits.join('; ') : 'no analysis limits hit';
}

/** Build the workspace graph without inferences (used by editor features that only need imports). */
export function graphOnly(
  reports: FileReport[],
  texts: Record<string, { oldText: string; newText: string }>,
  referenceFiles: Array<{ path: string; text: string }>,
): WorkspaceGraph {
  const limits: string[] = [];
  const models: Record<string, SourceModel> = {};
  for (const r of reports) {
    const t = texts[r.path];
    if (!t || r.binary || r.tooLarge || r.kind === 'deleted') continue;
    models[r.path] = parseCached(r.path, t.newText, limits);
  }
  const refs = buildReferenceModels(referenceFiles, limits);
  return buildWorkspaceGraph({ models, referenceModels: refs, configTexts: collectConfigTexts(texts, reports, referenceFiles, 'new') });
}

/** Convenience wrapper returning the commit plan for a change set. */
export function commitPlanFor(input: WorkspaceAnalysisInput): WorkspaceAnalysis['commit'] {
  return analyzeWorkspace(input).commit;
}

/** Convenience wrapper returning the context pack for a change set. */
export function contextPackFor(input: WorkspaceAnalysisInput): WorkspaceAnalysis['context'] {
  return analyzeWorkspace(input).context;
}

/** Count files by layer from the graph (for the summary's architecture footer). */
export function layerBreakdown(analysis: WorkspaceAnalysis): Array<{ layer: string; count: number }> {
  const touched = new Set(analysis.input.reports.map((r) => r.path));
  const counts = new Map<string, number>();
  for (const p of touched) {
    const n = analysis.graph.nodes[p];
    if (!n) continue;
    counts.set(n.layer, (counts.get(n.layer) ?? 0) + 1);
  }
  return [...counts.entries()].map(([layer, count]) => ({ layer, count })).sort((a, b) => b.count - a.count || a.layer.localeCompare(b.layer));
}

/** Detect whether a change set is dominated by one generated/lock file (common for dependency bumps). */
export function mostlyLockfile(reports: FileReport[]): boolean {
  if (!reports.length) return false;
  const lock = reports.filter((r) => /(?:^|\/)(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|Cargo\.lock|poetry\.lock|Gemfile\.lock|go\.sum|composer\.lock)$/.test(r.path));
  return lock.length > 0 && lock.length >= Math.ceil(reports.length * 0.5);
}

/** Human-readable timing breakdown for the UI's performance pill. */
export function timingSummary(analysis: WorkspaceAnalysis): string {
  const total = Object.values(analysis.timings).reduce((a, b) => a + b, 0);
  return `${total.toFixed(0)} ms analysis, ${analysis.signals.riskFactors.length} risk factors, ${analysis.signals.reviewFocus.length} review items`;
}
