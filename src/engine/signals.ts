/** Workspace-level signals aggregated from per-file inferences, the graph and package manifests. */
import type {
  ApiContract,
  ChangeIntent,
  CommitPlan,
  FileInference,
  ReviewFocus,
  RiskFactor,
  TestSuggestion,
  WorkspaceGraph,
  WorkspaceSignals,
} from './model';
import type { FileReport } from './types';
import {
  INTENT_LABELS,
  clamp,
  commonDir,
  countPhrase,
  dirName,
  extractKeywords,
  joinNatural,
  packageNameFromPath,
  quoteList,
  riskGrade,
  splitPath,
  STOP_WORDS,
  trimToLength,
} from './heuristics';
import { dependentsOf, graphReadingOrder, rankGraphNodes } from './graph';

export interface SignalsInput {
  reports: FileReport[];
  inferences: FileInference[];
  graph: WorkspaceGraph;
  oldGraph?: WorkspaceGraph;
  texts: Record<string, { oldText: string; newText: string }>;
  testChanged: boolean;
  baseId?: string | null;
}

export interface DependencyDelta {
  manifest: string;
  added: string[];
  removed: string[];
  changed: string[];
  kind: 'runtime' | 'dev' | 'unknown';
}

interface PackageLike {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

function parsePackage(text: string): PackageLike | null {
  try {
    return JSON.parse(text) as PackageLike;
  } catch {
    return null;
  }
}

function compareDepMaps(oldDeps: Record<string, string>, newDeps: Record<string, string>): { added: string[]; removed: string[]; changed: string[] } {
  const added: string[] = [];
  const removed: string[] = [];
  const changed: string[] = [];
  for (const [name, ver] of Object.entries(newDeps)) {
    if (!(name in oldDeps)) added.push(name);
    else if (oldDeps[name] !== ver) changed.push(`${name} (${oldDeps[name]} -> ${ver})`);
  }
  for (const name of Object.keys(oldDeps)) if (!(name in newDeps)) removed.push(name);
  return { added: added.sort(), removed: removed.sort(), changed: changed.sort() };
}

/** Compare dependencies in changed package.json files. */
export function dependencyDeltas(texts: Record<string, { oldText: string; newText: string }>): DependencyDelta[] {
  const out: DependencyDelta[] = [];
  for (const [path, pair] of Object.entries(texts).sort(([a], [b]) => a.localeCompare(b))) {
    const base = path.split('/').pop() ?? '';
    if (base !== 'package.json') continue;
    const before = parsePackage(pair.oldText) ?? {};
    const after = parsePackage(pair.newText) ?? {};
    const runtime = compareDepMaps({ ...(before.dependencies ?? {}), ...(before.optionalDependencies ?? {}) }, { ...(after.dependencies ?? {}), ...(after.optionalDependencies ?? {}) });
    const dev = compareDepMaps(before.devDependencies ?? {}, after.devDependencies ?? {});
    const peer = compareDepMaps(before.peerDependencies ?? {}, after.peerDependencies ?? {});
    const merge = (...lists: string[][]): string[] => [...new Set(lists.flat())].sort();
    if (runtime.added.length + runtime.removed.length + runtime.changed.length) {
      out.push({ manifest: path, added: runtime.added, removed: runtime.removed, changed: runtime.changed, kind: 'runtime' });
    }
    const devAll = { added: merge(dev.added, peer.added), removed: merge(dev.removed, peer.removed), changed: merge(dev.changed, peer.changed) };
    if (devAll.added.length + devAll.removed.length + devAll.changed.length) {
      out.push({ manifest: path, ...devAll, kind: 'dev' });
    }
  }
  return out;
}

/** Python requirements.txt / pyproject.toml dependency deltas (loose but useful). */
export function pythonDependencyDeltas(texts: Record<string, { oldText: string; newText: string }>): DependencyDelta[] {
  const out: DependencyDelta[] = [];
  const parseReq = (t: string): Map<string, string> => {
    const m = new Map<string, string>();
    for (const line of t.split(/\r?\n/)) {
      const clean = line.replace(/#.*$/, '').trim();
      if (!clean) continue;
      const hit = /^([A-Za-z0-9_.-]+)(?:\[[^\]]+\])?\s*(.*)$/.exec(clean);
      if (hit) m.set(hit[1]!.toLowerCase(), hit[2]!.trim());
    }
    return m;
  };
  for (const [path, pair] of Object.entries(texts)) {
    const base = path.split('/').pop() ?? '';
    if (base !== 'requirements.txt' && base !== 'pyproject.toml') continue;
    if (base === 'requirements.txt') {
      const a = parseReq(pair.oldText);
      const b = parseReq(pair.newText);
      const added: string[] = [];
      const removed: string[] = [];
      const changed: string[] = [];
      for (const [n, v] of b) {
        if (!a.has(n)) added.push(n);
        else if (a.get(n) !== v) changed.push(`${n} (${a.get(n)} -> ${v})`);
      }
      for (const n of a.keys()) if (!b.has(n)) removed.push(n);
      if (added.length + removed.length + changed.length) out.push({ manifest: path, added: added.sort(), removed: removed.sort(), changed: changed.sort(), kind: 'runtime' });
    }
  }
  return out;
}

/** Rust Cargo.toml / Go go.mod dependencies: simple name extraction for added/removed lines. */
export function otherManifestDeltas(texts: Record<string, { oldText: string; newText: string }>): DependencyDelta[] {
  const out: DependencyDelta[] = [];
  for (const [path, pair] of Object.entries(texts)) {
    const base = path.split('/').pop() ?? '';
    const oldLines = new Set(pair.oldText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean));
    const newLines = pair.newText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (base === 'Cargo.toml') {
      const nameOf = (l: string): string | undefined => {
        const sec = /^\[(?:dev-|build-)?dependencies\.([A-Za-z0-9_-]+)\]/.exec(l);
        if (sec) return sec[1];
        const kv = /^([A-Za-z0-9_-]+)\s*=/.exec(l);
        return kv && !['name', 'version', 'edition', 'authors', 'description', 'license', 'repository', 'rust-version', 'default-run'].includes(kv[1]!) ? kv[1] : undefined;
      };
      const added = newLines.filter((l) => !oldLines.has(l)).map(nameOf).filter((x): x is string => !!x);
      const removed = [...oldLines].filter((l) => !newLines.includes(l)).map(nameOf).filter((x): x is string => !!x);
      if (added.length + removed.length) out.push({ manifest: path, added: [...new Set(added)].sort(), removed: [...new Set(removed)].sort(), changed: [], kind: 'unknown' });
    } else if (base === 'go.mod') {
      const dep = (l: string): string | undefined => {
        const m = /^(?:require\s+)?([a-z0-9.-]+\.[a-z]{2,}\/\S+)\s+v[\d.]+/.exec(l);
        return m?.[1];
      };
      const added = newLines.filter((l) => !oldLines.has(l)).map(dep).filter((x): x is string => !!x);
      const removed = [...oldLines].filter((l) => !newLines.includes(l)).map(dep).filter((x): x is string => !!x);
      if (added.length + removed.length) out.push({ manifest: path, added: [...new Set(added)].sort(), removed: [...new Set(removed)].sort(), changed: [], kind: 'unknown' });
    }
  }
  return out;
}

/** Detect imports that pointed at files removed or renamed in this change. */
export function danglingImports(oldGraph: WorkspaceGraph | undefined, newGraph: WorkspaceGraph, removedPaths: Set<string>): Array<{ from: string; source: string; line: number }> {
  if (!oldGraph) return [];
  const out: Array<{ from: string; source: string; line: number }> = [];
  for (const [path, node] of Object.entries(newGraph.nodes)) {
    const oldNode = oldGraph.nodes[path];
    if (!oldNode) continue;
    const oldTargets = new Map<string, { target: string; line: number }>();
    for (const imp of oldNode.imports) {
      if ((imp.kind === 'internal' || imp.kind === 'alias') && imp.target && removedPaths.has(imp.target)) oldTargets.set(imp.source, { target: imp.target, line: imp.line });
    }
    for (const [source, info] of oldTargets) {
      const still = node.imports.some((i) => i.source === source && (i.kind === 'internal' || i.kind === 'alias'));
      if (!still) out.push({ from: path, source, line: info.line });
    }
  }
  return out.sort((a, b) => a.from.localeCompare(b.from) || a.line - b.line);
}

/** Cycles present now that did not exist before. */
export function newCycles(oldGraph: WorkspaceGraph | undefined, newGraph: WorkspaceGraph): string[][] {
  const key = (c: string[]): string => c.join('\u0001');
  const before = new Set((oldGraph?.cycles ?? []).map(key));
  return newGraph.cycles.filter((c) => !before.has(key(c)));
}

const LAYER_ORDER: Record<string, number> = {
  ui: 0, style: 0, docs: 0, test: 1, config: 1, cli: 1, route: 2, view: 2, service: 2, api: 2,
  core: 3, engine: 3, worker: 3, storage: 3, data: 3, model: 3, util: 4, asset: 4, unknown: 4,
};

/** Layer rules: core/engine code should not import UI or route modules. */
export function architectureNotes(graph: WorkspaceGraph, changed: Set<string>): string[] {
  const notes: string[] = [];
  const violations: string[] = [];
  for (const [path, node] of Object.entries(graph.nodes)) {
    if (!changed.has(path) || node.isTest || node.isGenerated) continue;
    for (const imp of node.imports) {
      if ((imp.kind !== 'internal' && imp.kind !== 'alias') || !imp.target) continue;
      const target = graph.nodes[imp.target];
      if (!target) continue;
      const fromRank = LAYER_ORDER[node.layer] ?? 4;
      const toRank = LAYER_ORDER[target.layer] ?? 4;
      const sensitive = node.layer === 'engine' || node.layer === 'core' || node.layer === 'util' || node.layer === 'model';
      if (sensitive && (target.layer === 'ui' || target.layer === 'route') && fromRank > toRank) {
        violations.push(`${path} (${node.layer}) imports ${imp.target} (${target.layer})`);
      }
    }
  }
  if (violations.length) {
    notes.push(`Possible layering inversion: ${violations.slice(0, 4).join('; ')}${violations.length > 4 ? ` (+${violations.length - 4} more)` : ''}.`);
  }
  const changedNodes = [...changed].map((p) => graph.nodes[p]).filter((n): n is NonNullable<typeof n> => !!n);
  const layers = [...new Set(changedNodes.map((n) => n.layer))].sort();
  if (layers.length) notes.push(`Touches ${layers.length} layer${layers.length === 1 ? '' : 's'}: ${layers.join(', ')}.`);
  const shared = changedNodes.filter((n) => n.importedBy.length >= 4);
  if (shared.length) notes.push(`High-fan-in files changed: ${quoteList(shared.sort((a, b) => b.importedBy.length - a.importedBy.length).map((n) => `${n.path} (${n.importedBy.length} importers)`), 3)}.`);
  const cycles = newCycles(undefined, graph);
  if (cycles.length) notes.push(`Import cycles detected: ${cycles.slice(0, 3).map((c) => c.map((p) => p.split('/').pop()).join(' -> ')).join('; ')}.`);
  const big = changedNodes.filter((n) => n.loc >= 400).sort((a, b) => b.loc - a.loc);
  if (big.length) notes.push(`Large file${big.length === 1 ? '' : 's'} touched: ${quoteList(big.map((n) => `${n.path} (${n.loc} lines)`), 2)}.`);
  const generated = changedNodes.filter((n) => n.isGenerated);
  if (generated.length) notes.push(`Generated or vendored files changed: ${quoteList(generated.map((n) => n.path), 3)}.`);
  return notes;
}

function aggregateIntents(inferences: FileInference[], reports: FileReport[]): Array<{ intent: ChangeIntent; score: number; reasons: string[] }> {
  const totals = new Map<ChangeIntent, { score: number; reasons: Set<string> }>();
  const reportByPath = new Map(reports.map((r) => [r.path, r]));
  for (const inf of inferences) {
    const report = reportByPath.get(inf.path);
    const weight = 1 + Math.min(1.2, Math.log2(2 + (report ? report.added + report.removed : 1)) * 0.22);
    const docOrTest = report?.facts?.isDocs || report?.facts?.isTest;
    for (const intent of inf.intents.slice(0, 4)) {
      const factor = docOrTest && intent.intent !== 'documentation' && intent.intent !== 'testing' ? 0.45 : 1;
      const cur = totals.get(intent.intent) ?? { score: 0, reasons: new Set<string>() };
      cur.score += intent.score * weight * factor;
      for (const r of intent.reasons.slice(0, 2)) cur.reasons.add(r);
      totals.set(intent.intent, cur);
    }
  }
  return [...totals.entries()]
    .map(([intent, v]) => ({ intent, score: Math.round(v.score * 100) / 100, reasons: [...v.reasons].slice(0, 6) }))
    .sort((a, b) => b.score - a.score || a.intent.localeCompare(b.intent));
}

function keywordUniverse(reports: FileReport[], inferences: FileInference[], texts: Record<string, { oldText: string; newText: string }>): string[] {
  const chunks: string[] = [];
  for (const r of reports.slice(0, 40)) {
    chunks.push(r.path);
    for (const c of r.symbolChanges.slice(0, 12)) chunks.push(c.name, c.from ?? '');
  }
  for (const inf of inferences.slice(0, 40)) {
    chunks.push(inf.moduleName, inf.primaryIntent);
    for (const c of inf.contracts.slice(0, 6)) chunks.push(c.name);
    for (const t of inf.tests.slice(0, 2)) chunks.push(t.title);
  }
  for (const r of reports.slice(0, 20)) {
    const t = texts[r.path]?.newText ?? '';
    chunks.push(t.slice(0, 4000));
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const k of extractKeywords(chunks.join(' '), 60)) {
    if (STOP_WORDS.has(k) || k.length < 3 || /^\d+$/.test(k) || seen.has(k)) continue;
    seen.add(k);
    out.push(k);
    if (out.length >= 12) break;
  }
  return out;
}

function featureLabel(path: string): string {
  const parts = splitPath(path);
  const dir = parts.length >= 2 ? parts[parts.length - 2]! : parts[0] ?? '';
  const base = (parts[parts.length - 1] ?? path).replace(/\.[^.]+$/, '');
  if (!dir || ['src', 'lib', 'app', 'tests', 'test', 'docs'].includes(dir.toLowerCase())) return base;
  return `${dir}/${base}`;
}

function affectedFeatures(inferences: FileInference[]): string[] {
  const counts = new Map<string, number>();
  for (const inf of inferences) {
    if (inf.primaryIntent === 'documentation' || inf.primaryIntent === 'testing') continue;
    const label = featureLabel(inf.path);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, 6).map((x) => x.name);
}

function buildHeadline(primary: ChangeIntent, inferences: FileInference[], reports: FileReport[]): string {
  const code = inferences.filter((i) => !['documentation', 'testing', 'styling'].includes(i.primaryIntent));
  const focus = code.length ? code : inferences;
  const symbols: string[] = [];
  for (const inf of focus) {
    for (const c of inf.contracts) {
      if (c.kind === 'added' || c.kind === 'signature') {
        if (!symbols.includes(c.name)) symbols.push(c.name);
      }
      if (symbols.length >= 4) break;
    }
    if (symbols.length >= 4) break;
  }
  const label = INTENT_LABELS[primary] ?? 'change';
  const files = reports.length;
  if (symbols.length) return `${label}: ${quoteList(symbols, 3)}${files > focus.length ? ` (+${files} files)` : ''}`;
  const modules = focus.slice(0, 2).map((i) => i.moduleName).filter(Boolean);
  if (modules.length) return `${label} in ${quoteList(modules, 2)} (${countPhrase(files, 'file')})`;
  return `${label} across ${countPhrase(files, 'file')}`;
}

function buildSummary(primary: ChangeIntent, reports: FileReport[], inferences: FileInference[], signals: Omit<WorkspaceSignals, 'summary' | 'headline'>, keywordList: string[]): string {
  const added = reports.reduce((n, r) => n + r.added, 0);
  const removed = reports.reduce((n, r) => n + r.removed, 0);
  const code = reports.filter((r) => !r.facts?.isDocs && !r.facts?.isTest && !r.facts?.isConfig).length;
  const bits: string[] = [];
  bits.push(`${countPhrase(reports.length, 'file')} changed (+${added} -${removed}), ${code} source ${code === 1 ? 'file' : 'files'}`);
  bits.push(`primary intent: ${INTENT_LABELS[primary] ?? primary}${signals.confidence === 'high' ? '' : ` (${signals.confidence} confidence)`}`);
  if (signals.breaking) bits.push(`${signals.breakingItems.length} breaking contract${signals.breakingItems.length === 1 ? '' : 's'}`);
  if (signals.riskScore >= 22) bits.push(`risk ${signals.riskScore}/100 (${signals.riskGrade})`);
  if (signals.missingTests.length) bits.push(`${signals.missingTests.length} file${signals.missingTests.length === 1 ? '' : 's'} without tests`);
  if (signals.dependencyChanges.length) bits.push(`${signals.dependencyChanges.length} dependency group${signals.dependencyChanges.length === 1 ? '' : 's'} changed`);
  if (keywordList.length) bits.push(`keywords: ${keywordList.slice(0, 5).join(', ')}`);
  const top = inferences.slice(0, 3).map((i) => `${i.path.split('/').pop()}: ${i.summary.replace(/\.$/, '')}`);
  return `${bits.join('; ')}. ${top.length ? `Notable: ${top.join(' | ')}.` : ''}`.trim();
}

function confidenceFromSignals(primaryScore: number, secondScore: number, files: number): 'low' | 'medium' | 'high' {
  const gap = primaryScore - secondScore;
  if (files >= 2 && primaryScore >= 6 && gap >= 2.5) return 'high';
  if (primaryScore >= 2.5 && gap >= 0.8) return 'medium';
  return 'low';
}

/** Aggregate workspace-level signals from per-file inferences. */
export function buildWorkspaceSignals(input: SignalsInput): WorkspaceSignals {
  const { reports, inferences, graph, oldGraph, texts } = input;
  const reportByPath = new Map(reports.map((r) => [r.path, r]));
  const ordered = [...inferences].sort((a, b) => {
    const ra = reportByPath.get(a.path);
    const rb = reportByPath.get(b.path);
    return (rb ? rb.risk : 0) - (ra ? ra.risk : 0) || a.path.localeCompare(b.path);
  });
  const intents = aggregateIntents(inferences, reports);
  const topIntent = intents[0] ?? { intent: 'other' as ChangeIntent, score: 0, reasons: [] };
  const secondScore = intents[1]?.score ?? 0;
  const confidence = confidenceFromSignals(topIntent.score, secondScore, reports.length);
  const breakingItems: ApiContract[] = inferences.flatMap((i) => i.contracts.filter((c) => c.breaking));
  const breaking = breakingItems.length > 0;
  const depChanges = [...dependencyDeltas(texts), ...pythonDependencyDeltas(texts), ...otherManifestDeltas(texts)];
  const routeChanges: WorkspaceSignals['routeChanges'] = [];
  const envChanges: WorkspaceSignals['envChanges'] = [];
  for (const inf of inferences) {
    for (const r of inf.newRoutes) routeChanges.push({ path: inf.path, method: r.method, route: r.path, change: 'added' });
    for (const r of inf.removedRoutes) routeChanges.push({ path: inf.path, method: r.method, route: r.path, change: 'removed' });
    for (const e of inf.newEnv) envChanges.push({ path: inf.path, name: e, change: 'added' });
    for (const e of inf.removedEnv) envChanges.push({ path: inf.path, name: e, change: 'removed' });
  }
  const missingTests: string[] = [];
  const missingDocsCandidates: string[] = [];
  for (const inf of inferences) {
    const r = reportByPath.get(inf.path);
    if (!r) continue;
    const f = r.facts;
    if (f?.isTest || f?.isDocs || f?.isConfig) continue;
    const node = graph.nodes[inf.path];
    const needs = f?.newExport || f?.signatureChanged || f?.guardAdded || inf.primaryIntent === 'bugfix' || inf.primaryIntent === 'feature';
    if (needs && !(node?.testedBy.length) && !input.testChanged) missingTests.push(inf.path);
    if (f?.newExport || f?.signatureChanged || inf.newRoutes.length) missingDocsCandidates.push(inf.path);
  }
  const removedPaths = new Set(reports.filter((r) => r.kind === 'deleted' || r.kind === 'renamed').map((r) => r.path));
  const dangling = danglingImports(oldGraph, graph, removedPaths);
  const freshCycles = newCycles(oldGraph, graph);
  const docsChanged = reports.some((r) => r.facts?.isDocs || /(^|\/)docs?\//.test(r.path) || /readme|changelog/i.test(r.path));
  const missingDocs = !docsChanged && missingDocsCandidates.length > 0 && (breaking || topIntent.intent === 'feature' || routeChanges.length > 0);

  // Risk factors across files.
  const riskFactors: RiskFactor[] = [];
  for (const inf of ordered) {
    for (const r of inf.risks) riskFactors.push({ ...r, path: r.path ?? inf.path });
  }
  if (breaking) {
    riskFactors.push({ id: 'breaking', weight: 16, label: 'Breaking API changes', detail: `${breakingItems.length} exported contract${breakingItems.length === 1 ? '' : 's'} changed or removed.` });
  }
  if (dangling.length) riskFactors.push({ id: 'dangling', weight: Math.min(18, dangling.length * 4), label: 'Imports still point at removed files', detail: dangling.slice(0, 4).map((d) => `${d.from}:${d.line} -> ${d.source}`).join('; ') });
  if (missingTests.length) riskFactors.push({ id: 'missing-tests', weight: Math.min(12, missingTests.length * 4), label: 'Changed behaviour has no test coverage', detail: missingTests.slice(0, 5).join(', ') });
  if (freshCycles.length) riskFactors.push({ id: 'cycles', weight: Math.min(10, freshCycles.length * 4), label: 'New import cycles', detail: freshCycles.map((c) => c.map((p) => p.split('/').pop()).join(' -> ')).join('; ') });
  if (depChanges.length) riskFactors.push({ id: 'dependencies', weight: 5 + Math.min(6, depChanges.reduce((n, d) => n + d.added.length + d.removed.length + d.changed.length, 0)), label: 'Dependencies changed', detail: depChanges.slice(0, 3).map((d) => `${d.manifest}: +${d.added.length} -${d.removed.length} ~${d.changed.length}`).join('; ') });
  const totalChurn = reports.reduce((n, r) => n + r.added + r.removed, 0);
  if (totalChurn >= 1500) riskFactors.push({ id: 'size', weight: Math.min(14, Math.log2(totalChurn / 300) * 4), label: 'Large change set', detail: `${totalChurn} changed lines across ${reports.length} files.` });
  if (envChanges.length) riskFactors.push({ id: 'env', weight: Math.min(8, envChanges.length * 2), label: 'Environment variables changed', detail: envChanges.map((e) => `${e.change === 'added' ? '+' : '-'}${e.name}`).join(', ') });
  riskFactors.sort((a, b) => b.weight - a.weight || a.id.localeCompare(b.id));
  const riskScore = Math.round(clamp(riskFactors.reduce((n, r) => n + r.weight, 0) + Math.min(12, reports.length * 1.2), 0, 100));
  const grade = riskGrade(riskScore);

  // Review focus aggregated, ranked by priority and file score.
  const priorityOrder: Record<ReviewFocus['priority'], number> = { p0: 0, p1: 1, p2: 2, p3: 3 };
  const reviewFocus: ReviewFocus[] = [];
  const seenFocus = new Set<string>();
  for (const inf of ordered) {
    for (const f of inf.focus) {
      const key = `${f.path}:${f.title}`;
      if (seenFocus.has(key)) continue;
      seenFocus.add(key);
      reviewFocus.push(f);
    }
  }
  reviewFocus.sort((a, b) => priorityOrder[a.priority] - priorityOrder[b.priority] || a.path.localeCompare(b.path) || a.title.localeCompare(b.title));

  // Test plan: dedupe, keep the highest-value suggestions first.
  const testPlan: TestSuggestion[] = [];
  const seenTest = new Set<string>();
  for (const inf of ordered) {
    for (const t of inf.tests) {
      const key = `${t.path}:${t.title}`;
      if (seenTest.has(key)) continue;
      seenTest.add(key);
      testPlan.push(t);
    }
  }
  const kindOrder: Record<TestSuggestion['kind'], number> = { regression: 0, unit: 1, edge: 2, integration: 3, manual: 4 };
  testPlan.sort((a, b) => kindOrder[a.kind] - kindOrder[b.kind] || a.path.localeCompare(b.path) || a.title.localeCompare(b.title));

  // Migration notes for breaking changes.
  const migrationNotes: string[] = [];
  for (const c of breakingItems) {
    const refs = graph.symbolIndex[c.name] ?? [];
    const users = [...new Set(refs.map((r) => r.path).filter((p) => p !== c.path))];
    if (c.kind === 'removed') {
      migrationNotes.push(`Replace or restore \`${c.name}\` from \`${c.path}\`${users.length ? `; still referenced in ${quoteList(users.map((u) => u.split('/').pop() ?? u), 4)}` : ''}.`);
    } else if (c.kind === 'signature') {
      migrationNotes.push(`Update call sites of \`${c.name}\` in \`${c.path}\`${c.before && c.after ? `: \`${trimToLength(c.before, 80)}\` -> \`${trimToLength(c.after, 80)}\`` : ''}.`);
    } else if (c.kind === 'added') {
      migrationNotes.push(`Consumers can adopt \`${c.name}\` from \`${c.path}\`.`);
    } else {
      migrationNotes.push(`Review \`${c.name}\` in \`${c.path}\`: ${c.detail}.`);
    }
  }
  for (const d of depChanges) {
    if (d.added.length) migrationNotes.push(`Install new ${d.kind === 'dev' ? 'dev ' : ''}dependencies in ${d.manifest}: ${d.added.join(', ')}.`);
    if (d.removed.length) migrationNotes.push(`Remove stale imports of dropped dependencies in ${d.manifest}: ${d.removed.join(', ')}.`);
    if (d.changed.length) migrationNotes.push(`Check version bumps in ${d.manifest}: ${d.changed.slice(0, 5).join(', ')}${d.changed.length > 5 ? '...' : ''}.`);
  }
  for (const e of envChanges.filter((x) => x.change === 'added')) migrationNotes.push(`Document and configure environment variable \`${e.name}\` (used in ${e.path}).`);

  // Open questions.
  const openQuestions: string[] = [];
  if (breaking) openQuestions.push('Is the breaking API change intentional, and are all in-repo callers migrated?');
  if (missingTests.length) openQuestions.push(`Which test will cover ${quoteList(missingTests.map((p) => p.split('/').pop() ?? p), 3)}?`);
  if (dangling.length) openQuestions.push(`Are stale imports of removed files (${dangling.slice(0, 2).map((d) => `${d.from} -> ${d.source}`).join(', ')}) meant to be updated in this change?`);
  if (envChanges.some((e) => e.change === 'added')) openQuestions.push('Do new environment variables have safe defaults and documentation?');
  if (missingDocs) openQuestions.push('Should the user-facing docs or README be updated to match this change?');
  if (freshCycles.length) openQuestions.push('Can the new import cycle be removed by extracting the shared piece?');
  if (topIntent.intent === 'bugfix' && !input.testChanged) openQuestions.push('What regression test reproduces the bug being fixed?');
  if (!reports.length) openQuestions.push('There are no changed files against the selected checkpoint — was the right base chosen?');

  const readingOrder = graphReadingOrder(graph, reports.map((r) => r.path), 12);
  const changedSet = new Set(reports.map((r) => r.path));
  const architecture = architectureNotes(graph, changedSet);
  const keywords = keywordUniverse(reports, inferences, texts);
  const features = affectedFeatures(inferences);
  const confidenceNotes: string[] = [];
  if (reports.some((r) => r.binary)) confidenceNotes.push('Binary files were not inspected.');
  if (reports.some((r) => r.tooLarge)) confidenceNotes.push('Files over the text limit were summarised from metadata only.');
  if (reports.some((r) => r.approximate)) confidenceNotes.push('The line diff was approximated after hitting the edit-distance cap.');
  if (reports.some((r) => r.kind === 'added') && !input.baseId) confidenceNotes.push('No checkpoint exists yet, so all files count as added.');
  if (graph.stats.unresolvedEdges) confidenceNotes.push(`${graph.stats.unresolvedEdges} import${graph.stats.unresolvedEdges === 1 ? '' : 's'} could not be resolved; impact analysis may miss callers.`);
  if (graph.stats.files > 60) confidenceNotes.push(`Only ${reports.length} of ${graph.stats.files} known files changed; reference analysis is heuristic.`);
  if (reports.length >= 40) confidenceNotes.push('Many files changed; summaries focus on the highest-risk files.');
  if (!confidenceNotes.length) confidenceNotes.push('All changed files were parsed with the deterministic heuristic engine.');

  const baseSignals: Omit<WorkspaceSignals, 'summary' | 'headline'> = {
    intents,
    primaryIntent: topIntent.intent,
    secondaryIntents: intents.slice(1, 4).map((i) => i.intent),
    confidence,
    breaking,
    breakingItems,
    migrationNotes,
    dependencyChanges: depChanges,
    routeChanges,
    envChanges,
    missingTests,
    missingDocs,
    danglingImports: dangling,
    newCycles: freshCycles,
    riskScore,
    riskGrade: grade,
    riskFactors: riskFactors.slice(0, 12),
    reviewFocus: reviewFocus.slice(0, 24),
    testPlan: testPlan.slice(0, 20),
    architectureNotes: architecture,
    openQuestions,
    readingOrder,
    keywords,
    affectedFeatures: features,
    confidenceNotes,
  };
  const headline = buildHeadline(topIntent.intent, inferences, reports);
  const summary = buildSummary(topIntent.intent, reports, inferences, baseSignals, keywords);
  return { ...baseSignals, summary, headline };
}

/** Convert workspace signals into a compact key/value block for the terminal or prompt. */
export function renderSignalSummary(signals: WorkspaceSignals): string[] {
  const lines: string[] = [];
  lines.push(`Headline: ${signals.headline}`);
  lines.push(`Intent: ${INTENT_LABELS[signals.primaryIntent] ?? signals.primaryIntent} (${signals.confidence} confidence)${signals.secondaryIntents.length ? `; also ${signals.secondaryIntents.map((s) => INTENT_LABELS[s] ?? s).join(', ')}` : ''}`);
  lines.push(`Risk: ${signals.riskScore}/100 (${signals.riskGrade})`);
  if (signals.affectedFeatures.length) lines.push(`Features: ${signals.affectedFeatures.join(', ')}`);
  if (signals.keywords.length) lines.push(`Keywords: ${signals.keywords.join(', ')}`);
  if (signals.breaking) lines.push(`Breaking: ${signals.breakingItems.slice(0, 5).map((c) => `${c.name} (${c.kind})`).join(', ')}`);
  if (signals.routeChanges.length) lines.push(`Routes: ${signals.routeChanges.slice(0, 6).map((r) => `${r.change === 'added' ? '+' : '-'}${r.method} ${r.route}`).join(', ')}`);
  if (signals.envChanges.length) lines.push(`Env: ${signals.envChanges.slice(0, 6).map((e) => `${e.change === 'added' ? '+' : '-'}${e.name}`).join(', ')}`);
  if (signals.missingTests.length) lines.push(`Untested: ${signals.missingTests.slice(0, 8).join(', ')}`);
  if (signals.danglingImports.length) lines.push(`Dangling imports: ${signals.danglingImports.slice(0, 4).map((d) => `${d.from}:${d.line} -> ${d.source}`).join('; ')}`);
  return lines;
}

/** Top review focus formatted for terminal output. */
export function renderReviewFocus(focus: ReviewFocus[], limit = 8): string[] {
  return focus.slice(0, limit).map((f) => {
    const where = `${f.path}${f.line ? `:${f.line}` : ''}`;
    return `[${f.priority.toUpperCase()}] ${where} ${f.title} — ${f.question}`;
  });
}

/** Visual risk bar for terminal tables. */
export function riskBar(score: number, width = 12): string {
  const filled = Math.round((clamp(score, 0, 100) / 100) * width);
  return '#'.repeat(filled) + '.'.repeat(Math.max(0, width - filled));
}

/** Group changed files by their top-level directory; used for prompts and change logs. */
export function groupByDirectory(paths: string[]): Array<{ dir: string; files: string[] }> {
  const map = new Map<string, string[]>();
  for (const p of [...paths].sort()) {
    const dir = dirName(p) || '.';
    const list = map.get(dir) ?? [];
    list.push(p);
    map.set(dir, list);
  }
  return [...map.entries()].map(([dir, files]) => ({ dir, files })).sort((a, b) => a.dir.localeCompare(b.dir));
}

/** Check whether a group of paths shares a meaningful common folder for scoping commit messages. */
export function commonScopeDir(paths: string[]): string | undefined {
  const dir = commonDir(paths);
  if (!dir) return undefined;
  const parts = dir.split('/');
  const last = parts[parts.length - 1] ?? '';
  if (!last || ['src', 'lib', 'app', 'tests', 'test', 'docs', 'home', 'user', 'packages'].includes(last.toLowerCase())) return undefined;
  return last;
}

/** Highest-leverage changed file (by risk + dependents). */
export function hottestFile(reports: FileReport[], inferences: FileInference[]): string | undefined {
  let best: { path: string; score: number } | undefined;
  const reportByPath = new Map(reports.map((r) => [r.path, r]));
  for (const inf of inferences) {
    const r = reportByPath.get(inf.path);
    if (!r) continue;
    const score = r.risk + inf.blastRadius * 2 + (inf.contracts.some((c) => c.breaking) ? 20 : 0);
    if (!best || score > best.score || (score === best.score && inf.path < best.path)) best = { path: inf.path, score };
  }
  return best?.path;
}

/** Helper for UI: whether the workspace has enough signal for a rich panel. */
export function hasRichSignals(signals: WorkspaceSignals, fileCount: number): boolean {
  return fileCount > 0 && (signals.intents.length > 0 || signals.riskFactors.length > 0 || signals.migrationNotes.length > 0);
}

/** Quick deterministic digest of signals for a changelog footer. */
export function signalsBlurb(signals: WorkspaceSignals): string {
  const bits = [`intent ${INTENT_LABELS[signals.primaryIntent] ?? signals.primaryIntent}`];
  bits.push(`risk ${signals.riskGrade}`);
  if (signals.breaking) bits.push('breaking');
  if (signals.missingTests.length) bits.push('untested paths');
  return bits.join(', ');
}

/** Extract top open question for compact summaries. */
export function primaryOpenQuestion(signals: WorkspaceSignals): string | undefined {
  return signals.openQuestions[0];
}

/** Merge duplicate review focus items coming from multiple files by title; keeps p0 first. */
export function collapseFocus(focus: ReviewFocus[]): ReviewFocus[] {
  const order: Record<ReviewFocus['priority'], number> = { p0: 0, p1: 1, p2: 2, p3: 3 };
  const byTitle = new Map<string, ReviewFocus[]>();
  for (const f of focus) {
    const list = byTitle.get(f.title) ?? [];
    list.push(f);
    byTitle.set(f.title, list);
  }
  const out: ReviewFocus[] = [];
  for (const list of byTitle.values()) {
    list.sort((a, b) => order[a.priority] - order[b.priority] || a.path.localeCompare(b.path));
    const first = list[0]!;
    if (list.length === 1) out.push(first);
    else out.push({ ...first, reason: `${first.reason} (also in ${list.length - 1} other file${list.length - 1 === 1 ? '' : 's'})` });
  }
  return out.sort((a, b) => order[a.priority] - order[b.priority] || a.title.localeCompare(b.title));
}

/** Stable list of packages touched, derived from dependency deltas and packages metadata. */
export function touchedPackages(deps: DependencyDelta[], paths: string[]): string[] {
  const set = new Set<string>();
  for (const d of deps) for (const n of [...d.added, ...d.removed, ...d.changed]) set.add(n.split(' ')[0] ?? n);
  for (const p of paths) {
    const pkg = packageNameFromPath(p);
    if (pkg) set.add(pkg);
  }
  return [...set].sort();
}

/** Convert intent mix to a compact string like "feature 7.2, refactor 3.1". */
export function intentMix(intents: Array<{ intent: ChangeIntent; score: number }>, limit = 4): string {
  return intents.slice(0, limit).map((i) => `${i.intent} ${i.score.toFixed(1)}`).join(', ');
}

/** Build a textual diffstat line. */
export function diffstat(reports: FileReport[]): string {
  const added = reports.reduce((n, r) => n + r.added, 0);
  const removed = reports.reduce((n, r) => n + r.removed, 0);
  const files = reports.length;
  return `${files} file${files === 1 ? '' : 's'} changed, ${added} insertion${added === 1 ? '' : 's'}(+), ${removed} deletion${removed === 1 ? '' : 's'}(-)`;
}

/** Whether a commit plan should mention dependency installation steps. */
export function needsInstallStep(deps: DependencyDelta[]): boolean {
  return deps.some((d) => d.kind === 'runtime' && (d.added.length > 0 || d.removed.length > 0));
}

/** High-signal changed symbols across workspace, ordered by importers. */
export function changedSymbolIndex(reports: FileReport[], graph: WorkspaceGraph, limit = 30): Array<{ name: string; path: string; change: string; importers: number }> {
  const out: Array<{ name: string; path: string; change: string; importers: number }> = [];
  for (const r of reports) {
    for (const c of r.symbolChanges) {
      out.push({ name: c.name, path: r.path, change: c.kind, importers: graph.nodes[r.path]?.importedBy.length ?? 0 });
    }
  }
  return out.sort((a, b) => b.importers - a.importers || a.name.localeCompare(b.name)).slice(0, limit);
}
