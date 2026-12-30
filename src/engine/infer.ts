/** Per-file inference: intents, behaviour deltas, API contracts, risk, review focus and test ideas. */
import type {
  ApiContract,
  BehaviorDelta,
  ChangeIntent,
  FileInference,
  LayerKind,
  ReviewFocus,
  RiskFactor,
  SourceModel,
  TestSuggestion,
  WorkspaceGraph,
} from './model';
import type { FileReport } from './types';
import {
  ASYNC_PATTERNS,
  ERROR_HANDLING_PATTERNS,
  PERF_HINTS,
  RISK_WORDS,
  SECURITY_HINTS,
  VALIDATION_PATTERNS,
  clamp,
  confidenceLabel,
  countPhrase,
  firstSentence,
  humanizeIdentifier,
  isGeneratedPath,
  joinNatural,
  layerOf,
  normalizeWhitespace,
  pluralize,
  quoteList,
  trimToLength,
  uniqueBy,
} from './heuristics';
import { dependentsOf, dependenciesOf, publicSurface } from './graph';
import { headingDelta, proseChangeHint, renameCandidates, tokenEditStats } from './words';

export interface InferContext {
  report: FileReport;
  oldModel?: SourceModel;
  newModel?: SourceModel;
  graph: WorkspaceGraph;
  testChanged: boolean;
  changedPaths?: Set<string>;
}

interface IntentCandidate {
  intent: ChangeIntent;
  score: number;
  reasons: string[];
}

class IntentBag {
  private map = new Map<ChangeIntent, IntentCandidate>();

  add(intent: ChangeIntent, score: number, reason: string): void {
    if (score <= 0) return;
    let c = this.map.get(intent);
    if (!c) {
      c = { intent, score: 0, reasons: [] };
      this.map.set(intent, c);
    }
    c.score += score;
    if (reason && !c.reasons.includes(reason)) c.reasons.push(reason);
  }

  ranked(): IntentCandidate[] {
    return [...this.map.values()].sort((a, b) => b.score - a.score || a.intent.localeCompare(b.intent));
  }
}

export function addedLinesOf(report: FileReport, limit = 4000): Array<{ line: number; text: string }> {
  const out: Array<{ line: number; text: string }> = [];
  for (const h of report.hunks) {
    for (const op of h.ops) {
      if (op.type === 'insert' && op.text.length <= 2000) out.push({ line: op.newLine ?? 0, text: op.text });
      if (out.length >= limit) return out;
    }
  }
  return out;
}

export function removedLinesOf(report: FileReport, limit = 4000): Array<{ line: number; text: string }> {
  const out: Array<{ line: number; text: string }> = [];
  for (const h of report.hunks) {
    for (const op of h.ops) {
      if (op.type === 'delete' && op.text.length <= 2000) out.push({ line: op.oldLine ?? 0, text: op.text });
      if (out.length >= limit) return out;
    }
  }
  return out;
}

export function changedLines(report: FileReport): { added: Array<{ line: number; text: string }>; removed: Array<{ line: number; text: string }> } {
  return { added: addedLinesOf(report), removed: removedLinesOf(report) };
}

function countMatches(lines: Array<{ text: string }>, patterns: RegExp[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const l of lines) {
    if (patterns.some((p) => p.test(l.text))) added++;
  }
  return { added, removed };
}

function countPatterns(added: Array<{ text: string }>, removed: Array<{ text: string }>, patterns: RegExp[]): { added: number; removed: number } {
  let a = 0;
  let r = 0;
  for (const l of added) if (patterns.some((p) => p.test(l.text))) a++;
  for (const l of removed) if (patterns.some((p) => p.test(l.text))) r++;
  return { added: a, removed: r };
}

function hintHits(lines: Array<{ text: string }>, hints: Array<{ re: RegExp; detail: string }>): string[] {
  const out: string[] = [];
  for (const h of hints) {
    for (const l of lines) {
      if (h.re.test(l.text)) {
        if (!out.includes(h.detail)) out.push(h.detail);
        break;
      }
    }
  }
  return out;
}

function buildBehaviorDeltas(ctx: InferContext, added: Array<{ line: number; text: string }>, removed: Array<{ line: number; text: string }>): BehaviorDelta[] {
  const out: BehaviorDelta[] = [];
  const { report, oldModel, newModel } = ctx;
  const push = (category: BehaviorDelta['category'], detail: string, lines: number[], direction: BehaviorDelta['direction']): void => {
    if (!detail) return;
    if (out.some((b) => b.category === category && b.detail === detail)) return;
    out.push({ path: report.path, category, detail, lines: lines.slice(0, 12), direction });
  };
  const pick = (list: Array<{ line: number; text: string }>, re: RegExp[], limit = 5): number[] => {
    const out: number[] = [];
    for (const l of list) {
      if (re.some((r) => r.test(l.text))) out.push(l.line);
      if (out.length >= limit) break;
    }
    return out;
  };
  // Error handling
  const errA = countPatterns(added, removed, ERROR_HANDLING_PATTERNS);
  if (errA.added > errA.removed) push('error-handling', `adds ${errA.added - errA.removed} error check${errA.added - errA.removed === 1 ? '' : 's'}`, pick(added, ERROR_HANDLING_PATTERNS), 'added');
  else if (errA.removed > errA.added) push('error-handling', `removes ${errA.removed - errA.added} error check${errA.removed - errA.added === 1 ? '' : 's'}`, pick(removed, ERROR_HANDLING_PATTERNS), 'removed');
  // Validation
  const valA = countPatterns(added, removed, VALIDATION_PATTERNS);
  if (valA.added > valA.removed) push('validation', `tightens validation or guards (+${valA.added - valA.removed})`, pick(added, VALIDATION_PATTERNS), 'added');
  else if (valA.removed > valA.added) push('validation', `loosens or removes ${valA.removed - valA.added} guard${valA.removed - valA.added === 1 ? '' : 's'}`, pick(removed, VALIDATION_PATTERNS), 'removed');
  // Async
  const asyncA = countPatterns(added, removed, ASYNC_PATTERNS);
  if (asyncA.added !== asyncA.removed) push('async', asyncA.added > asyncA.removed ? 'introduces awaited or scheduled work' : 'reduces awaited or scheduled work', pick(asyncA.added > asyncA.removed ? added : removed, ASYNC_PATTERNS), asyncA.added > asyncA.removed ? 'added' : 'removed');
  // Control flow
  const cfRe = [/\b(?:if|else|switch|case|match|while|for|loop|break|continue|return)\b/, /\?\.|\?\?|&&|\|\|/];
  const cfA = countPatterns(added, removed, cfRe);
  if (cfA.added > cfA.removed + 1) push('control-flow', 'adds branching logic', pick(added, cfRe), 'added');
  else if (cfA.removed > cfA.added + 1) push('control-flow', 'removes branching logic', pick(removed, cfRe), 'removed');
  // Caching/performance
  const perf = hintHits(added, PERF_HINTS);
  if (perf.length) push('performance', `adds ${joinNatural(perf.slice(0, 3))}`, pick(added, PERF_HINTS.map((h) => h.re)), 'added');
  const perfRemoved = hintHits(removed, PERF_HINTS);
  if (perfRemoved.length && !perf.length) push('performance', `removes ${joinNatural(perfRemoved.slice(0, 2))}`, pick(removed, PERF_HINTS.map((h) => h.re)), 'removed');
  // Security
  const sec = hintHits(added, SECURITY_HINTS);
  if (sec.length) push('security', `adds ${joinNatural(sec.slice(0, 3))}`, pick(added, SECURITY_HINTS.map((h) => h.re)), 'added');
  // Logging
  const logRe = [/\b(?:console\.(?:log|warn|error|info|debug)|logger?\.\w+|println!?|print\(|fmt\.Print|log\.)/];
  const logA = countPatterns(added, removed, logRe);
  if (logA.added > logA.removed) push('logging', `adds ${logA.added - logA.removed} log statement${logA.added - logA.removed === 1 ? '' : 's'}`, pick(added, logRe), 'added');
  else if (logA.removed > logA.added) push('logging', `removes ${logA.removed - logA.added} log statement${logA.removed - logA.added === 1 ? '' : 's'}`, pick(removed, logRe), 'removed');
  // State
  const stateRe = [/\b(?:useState|useReducer|set[A-Z]\w*\(|store\.|dispatch\(|subscribe\(|emit\(|signal\(|ref\(|reactive\()/];
  if (countPatterns(added, removed, stateRe).added) push('state', 'updates shared or component state', pick(added, stateRe), 'added');
  // IO
  const ioRe = [/\b(?:readFile|writeFile|fetch\(|fs\.|open\(|read\(|write\(|Blob|localStorage|sessionStorage|indexedDB|Deno\.|std::fs|os\.ReadFile|os\.WriteFile|File\.)/];
  const ioA = countPatterns(added, removed, ioRe);
  if (ioA.added > ioA.removed) push('io', 'changes file, storage or network I/O', pick(added, ioRe), 'added');
  else if (ioA.removed > ioA.added) push('io', 'reduces file, storage or network I/O', pick(removed, ioRe), 'removed');
  // Styling
  if (report.language === 'css' || (newModel?.language === 'css')) {
    const selNew = newModel ? newModel.lines.filter((l) => /^[^{}]*\{/.test(l.trim()) && !l.trim().startsWith('@')).length : 0;
    const selOld = oldModel ? oldModel.lines.filter((l) => /^[^{}]*\{/.test(l.trim()) && !l.trim().startsWith('@')).length : 0;
    if (selNew !== selOld) push('styling', selNew > selOld ? `adds ${selNew - selOld} CSS rule block${selNew - selOld === 1 ? '' : 's'}` : `removes ${selOld - selNew} CSS rule block${selOld - selNew === 1 ? '' : 's'}`, pick(selNew > selOld ? added : removed, [/^[^{}]*\{/]), selNew > selOld ? 'added' : 'removed');
  }
  // Accessibility
  const a11yRe = [/\b(?:aria-[a-z-]+|role=|alt=|tabIndex|ariaLabel)\b/];
  if (countPatterns(added, removed, a11yRe).added) push('accessibility', 'adds accessibility attributes', pick(added, a11yRe), 'added');
  // API and data shape from routes/env/flags
  const newRoutes = newModel?.routes.filter((r) => !oldModel?.routes.some((o) => o.method === r.method && o.path === r.path)) ?? [];
  if (newRoutes.length) push('api', `adds ${countPhrase(newRoutes.length, 'route')} (${newRoutes.slice(0, 3).map((r) => `${r.method} ${r.path}`).join(', ')})`, newRoutes.map((r) => r.line), 'added');
  const goneRoutes = oldModel?.routes.filter((r) => !newModel?.routes.some((n) => n.method === r.method && n.path === r.path)) ?? [];
  if (goneRoutes.length) push('api', `removes ${countPhrase(goneRoutes.length, 'route')} (${goneRoutes.slice(0, 3).map((r) => `${r.method} ${r.path}`).join(', ')})`, goneRoutes.map((r) => r.line), 'removed');
  const newEnv = newModel?.env.filter((e) => !oldModel?.env.some((o) => o.name === e.name)) ?? [];
  if (newEnv.length) push('security', `reads new environment variable${newEnv.length === 1 ? '' : 's'} ${quoteList(newEnv.map((e) => e.name), 3)}`, newEnv.map((e) => e.line), 'added');
  const newDecl = (newModel?.declared ?? []).filter((d) => !(oldModel?.declared ?? []).includes(d));
  if (newDecl.length >= 1 && report.kind !== 'added') push('data-shape', `introduces ${countPhrase(newDecl.length, 'name')} (${quoteList(newDecl.slice(0, 4), 4)})`, [], 'added');
  return out.slice(0, 18);
}

function buildContracts(ctx: InferContext): ApiContract[] {
  const { report, oldModel, newModel, graph } = ctx;
  const out: ApiContract[] = [];
  if (!newModel && !oldModel) return out;
  const oldExports = new Map((oldModel?.exports ?? []).map((e) => [e.name, e]));
  const newExports = new Map((newModel?.exports ?? []).map((e) => [e.name, e]));
  const surface = publicSurface(graph, report.path);
  const externalRefs = (name: string): number => surface.find((s) => s.name === name)?.externalRefs ?? 0;
  if (report.kind === 'added') {
    for (const e of (newModel?.exports ?? []).slice(0, 20)) {
      if (e.name === 'default' || e.name === '*') continue;
      out.push({ path: report.path, name: e.name, kind: 'added', ...(e.signature ? { after: e.signature } : {}), detail: `adds export ${e.name}`, breaking: false, line: e.line });
    }
    return out;
  }
  if (report.kind === 'deleted') {
    for (const e of (oldModel?.exports ?? []).slice(0, 20)) {
      if (e.name === 'default' || e.name === '*') continue;
      const refs = externalRefs(e.name);
      out.push({ path: report.path, name: e.name, kind: 'removed', ...(e.signature ? { before: e.signature } : {}), detail: `removes export ${e.name}${refs ? ` (still referenced ${refs} time${refs === 1 ? '' : 's'})` : ''}`, breaking: true, line: e.line });
    }
    return out;
  }
  for (const [name, ne] of newExports) {
    if (name === 'default' || name === '*') continue;
    const oe = oldExports.get(name);
    if (!oe) {
      out.push({ path: report.path, name, kind: 'added', ...(ne.signature ? { after: ne.signature } : {}), detail: `adds export ${name}`, breaking: false, line: ne.line });
      continue;
    }
    if (oe.signature && ne.signature && oe.signature.replace(/\s+/g, ' ') !== ne.signature.replace(/\s+/g, ' ')) {
      const refs = externalRefs(name);
      out.push({
        path: report.path, name, kind: 'signature', before: oe.signature, after: ne.signature,
        detail: `changes signature of ${name}${refs ? ` (${refs} external reference${refs === 1 ? '' : 's'})` : ''}`,
        breaking: refs > 0, line: ne.line,
      });
    }
    if (oe.kind !== ne.kind) {
      out.push({ path: report.path, name, kind: 'type', before: oe.kind, after: ne.kind, detail: `changes export kind of ${name} from ${oe.kind} to ${ne.kind}`, breaking: oe.kind === 'value' && ne.kind === 'type', line: ne.line });
    }
    if (oe.typeOnly !== ne.typeOnly) {
      out.push({ path: report.path, name, kind: 'visibility', before: oe.typeOnly ? 'type-only' : 'value', after: ne.typeOnly ? 'type-only' : 'value', detail: `changes ${name} between type-only and value export`, breaking: true, line: ne.line });
    }
  }
  for (const [name, oe] of oldExports) {
    if (name === 'default' || name === '*') continue;
    if (newExports.has(name)) continue;
    const refs = externalRefs(name);
    out.push({
      path: report.path, name, kind: 'removed', ...(oe.signature ? { before: oe.signature } : {}),
      detail: `removes export ${name}${refs ? ` (still referenced ${refs} time${refs === 1 ? '' : 's'})` : ''}`,
      breaking: true, line: oe.line,
    });
  }
  return out.sort((a, b) => Number(b.breaking) - Number(a.breaking) || b.kind.localeCompare(a.kind) || a.name.localeCompare(b.name)).slice(0, 30);
}

function buildRisks(ctx: InferContext, added: Array<{ line: number; text: string }>, removed: Array<{ line: number; text: string }>, contracts: ApiContract[]): RiskFactor[] {
  const { report, newModel, oldModel } = ctx;
  const out: RiskFactor[] = [];
  const add = (id: string, weight: number, label: string, detail: string, line?: number): void => {
    if (weight <= 0) return;
    if (out.some((r) => r.id === id)) return;
    out.push({ id, weight: Math.round(weight * 10) / 10, label, detail, path: report.path, ...(line !== undefined ? { line } : {}) });
  };
  const changed = [...added, ...removed];
  for (const rw of RISK_WORDS) {
    let hits = 0;
    let firstLine: number | undefined;
    for (const l of changed) {
      if (rw.re.test(l.text)) {
        hits++;
        if (firstLine === undefined) firstLine = l.line;
      }
    }
    if (hits) add(rw.id, rw.weight * (1 + Math.min(1.2, Math.log2(hits) * 0.35)), rw.label, `${rw.detail} (${hits} changed line${hits === 1 ? '' : 's'})`, firstLine);
  }
  for (const c of contracts) {
    if (!c.breaking) continue;
    add(`contract-${c.name}`, c.kind === 'removed' ? 18 : 11, `Breaking API change: ${c.name}`, c.detail, c.line);
  }
  if (report.kind === 'deleted' && !ctx.graph.nodes[report.path]?.isDocs) add('deleted-file', 9, 'File removed', 'Deleted files can break imports that still point at them.');
  const newDeps = (newModel?.imports.length ?? 0) - (oldModel?.imports.length ?? 0);
  if (newDeps >= 3) add('new-deps', Math.min(10, newDeps * 2), 'New imports added', `${newDeps} more import statements than before.`);
  if (report.hunks.length >= 8) add('wide-change', Math.min(8, report.hunks.length * 0.6), 'Change spans many hunks', `${report.hunks.length} separate regions changed; review ordering and partial states.`);
  if (report.churnPercent >= 60 && report.newLines >= 60) add('high-churn', 8, 'High churn', `${report.churnPercent}% of the original file changed.`);
  if (report.tooLarge || report.binary) add('opaque', 6, 'Large or binary content', report.binary ? 'Binary contents were not analysed.' : 'File exceeded the text comparison limit.');
  const hitsTest = ctx.graph.nodes[report.path]?.testedBy ?? [];
  if (!report.facts?.isTest && !report.facts?.isDocs && !report.facts?.isConfig && !hitsTest.length && (report.facts?.newExport || report.facts?.signatureChanged || report.facts?.guardAdded)) {
    add('untested', 7, 'No test file found for this change', 'Add or update a test that exercises the new behaviour.');
  }
  if (report.facts?.formattingOnly || report.facts?.commentsOnly) out.length = 0;
  return out.sort((a, b) => b.weight - a.weight || a.id.localeCompare(b.id)).slice(0, 10);
}

function buildFocus(ctx: InferContext, contracts: ApiContract[], behavior: BehaviorDelta[], risks: RiskFactor[]): ReviewFocus[] {
  const { report, graph } = ctx;
  const out: ReviewFocus[] = [];
  const add = (priority: ReviewFocus['priority'], title: string, reason: string, question: string, line?: number, symbol?: string): void => {
    if (out.some((f) => f.title === title)) return;
    out.push({ priority, path: report.path, ...(line !== undefined ? { line } : {}), title, reason, question, ...(symbol ? { symbol } : {}) });
  };
  for (const c of contracts) {
    if (!c.breaking) continue;
    add('p0', `${c.kind === 'removed' ? 'Removed' : 'Changed'} export ${c.name}`, c.detail, c.kind === 'removed' ? 'Are all callers updated or migrated?' : 'Are all call sites compatible with the new signature?', c.line, c.name);
  }
  for (const r of risks.slice(0, 4)) {
    if (r.id.startsWith('contract-')) continue;
    add(r.weight >= 12 ? 'p1' : 'p2', r.label, r.detail, r.id === 'auth' || r.id === 'crypto' ? 'Is the security boundary still enforced on every path?' : 'Does this hold for empty, invalid and boundary inputs?', r.line);
  }
  for (const b of behavior) {
    if (b.category === 'error-handling' && b.direction === 'removed') add('p1', 'Error handling was removed', b.detail, 'Can the new path fail, and what happens when it does?', b.lines[0]);
    if (b.category === 'validation' && b.direction === 'removed') add('p1', 'Validation was weakened', b.detail, 'Can untrusted input now reach code that assumed it was checked?', b.lines[0]);
    if (b.category === 'async') add('p2', 'Asynchronous ordering changed', b.detail, 'What happens if the promise rejects or resolves out of order?', b.lines[0]);
    if (b.category === 'performance') add('p3', 'Performance-sensitive code changed', b.detail, 'Is the fast path still hit for common and cold inputs?', b.lines[0]);
  }
  const dependents = dependentsOf(graph, report.path, 30);
  if (dependents.direct.length >= 3) add('p2', `${dependents.direct.length} direct dependents`, `Imported by ${quoteList(dependents.direct.map((p) => p.split('/').pop() ?? p), 3)}.`, 'Do any callers rely on the previous behaviour?');
  const tests = graph.nodes[report.path]?.testedBy ?? [];
  if (tests.length) add('p3', 'Existing tests to re-run', `Covered by ${quoteList(tests.map((t) => t.split('/').pop() ?? t), 3)}.`, 'Do the existing assertions still describe the intended behaviour?');
  if (!out.length && report.added + report.removed > 0) {
    add('p3', 'Regular change', `+${report.added} -${report.removed} lines across ${report.hunks.length} hunk${report.hunks.length === 1 ? '' : 's'}.`, 'Does the diff do only what the summary claims?');
  }
  const order: Record<ReviewFocus['priority'], number> = { p0: 0, p1: 1, p2: 2, p3: 3 };
  return out.sort((a, b) => order[a.priority] - order[b.priority] || a.title.localeCompare(b.title)).slice(0, 9);
}

function buildTests(ctx: InferContext, contracts: ApiContract[], behavior: BehaviorDelta[]): TestSuggestion[] {
  const { report, newModel, graph } = ctx;
  const out: TestSuggestion[] = [];
  const add = (kind: TestSuggestion['kind'], title: string, given: string, when: string, then: string, target?: string): void => {
    if (out.some((t) => t.title === title)) return;
    const existing = graph.nodes[report.path]?.testedBy[0];
    out.push({ path: report.path, kind, title, given, when, then, ...(target ? { target } : {}), ...(existing ? { existingFile: existing } : {}) });
  };
  const facts = report.facts;
  if (facts?.isTest) {
    add('integration', 'Run the changed test suite', 'the changed test file', 'the suite runs', 'every assertion passes and failure output still points at the right line');
  }
  for (const c of contracts.filter((x) => x.kind === 'added')) {
    add('unit', `Cover new export ${c.name}`, `valid input for ${c.name}`, `${c.name} is called`, 'it returns the documented result', c.name);
    add('edge', `Cover invalid input for ${c.name}`, `empty or malformed input`, `${c.name} is called`, 'it returns a clear error or safe fallback instead of throwing unexpectedly', c.name);
  }
  for (const c of contracts.filter((x) => x.kind === 'signature' || x.kind === 'removed')) {
    add('regression', `Update callers of ${c.name}`, `the changed ${c.name} contract`, 'existing call sites run', 'every caller compiles and behaves as intended', c.name);
  }
  const added = addedLinesOf(report);
  if (facts?.guardAdded) {
    add('edge', 'Guard rejects bad input', 'a null, missing or out-of-range value', 'the guarded code path runs', 'it takes the safe branch and does not throw');
  }
  if (behavior.some((b) => b.category === 'error-handling' && b.direction === 'added')) {
    add('edge', 'Error path is handled', 'the failing dependency or invalid state', 'the operation runs', 'the error is reported and state stays consistent');
  }
  if (behavior.some((b) => b.category === 'async')) {
    add('integration', 'Async ordering', 'a slow or rejected asynchronous step', 'the flow completes', 'results arrive in a deterministic order and rejections are handled');
  }
  if (newModel?.routes.length) {
    const r = newModel.routes[0]!;
    add('integration', `Exercise ${r.method} ${r.path}`, 'a valid request to the route', 'the handler runs', 'the response status and body match the contract', `${r.method} ${r.path}`);
  }
  if (report.kind === 'added' && !facts?.isTest) {
    add('unit', `Import ${report.path.split('/').pop()}`, 'the module is imported', 'its public functions are called', 'exports behave as described');
  }
  if (behavior.some((b) => b.category === 'validation' && b.direction === 'added') || added.some((l) => /\b(?:if|switch|match)\b/.test(l.text))) {
    add('edge', 'Boundary conditions', 'values at the edge of the allowed range', 'the new branch is evaluated', 'each boundary goes to the correct branch');
  }
  const kinds: Record<TestSuggestion['kind'], number> = { regression: 0, unit: 1, edge: 2, integration: 3, manual: 4 };
  return out.sort((a, b) => kinds[a.kind] - kinds[b.kind] || a.title.localeCompare(b.title)).slice(0, 7);
}

function detectIntents(ctx: InferContext, added: Array<{ line: number; text: string }>, removed: Array<{ line: number; text: string }>, contracts: ApiContract[], behavior: BehaviorDelta[]): IntentBag {
  const bag = new IntentBag();
  const { report, oldModel, newModel } = ctx;
  const f = report.facts;
  const isTest = !!f?.isTest;
  const isDocs = !!f?.isDocs;
  const isConfig = !!f?.isConfig;
  const addedText = added.map((l) => l.text).join('\n');
  const removedText = removed.map((l) => l.text).join('\n');

  if (f?.commentsOnly) bag.add('documentation', 4.5, 'only comments changed');
  if (isDocs) bag.add('documentation', 4, `${report.language} documentation changed`);
  if (f?.formattingOnly) bag.add('styling', 5, 'formatting only (same tokens)');
  if (isTest) bag.add('testing', 4, 'test file changed');
  if (f?.dependencyChanged) bag.add('dependency', 5, 'dependency manifest changed');
  if (isConfig) bag.add('configuration', 2.6, 'configuration file changed');
  const base = report.path.split('/').pop() ?? '';
  if (/^(?:dockerfile|makefile|cmakelists\.txt|.*\.(?:mk|cmake))$/i.test(base) || /(?:^|\/)(?:vite|webpack|rollup|esbuild|babel|tsup)\.config\./.test(report.path)) bag.add('build', 3.4, 'build definition changed');
  if (/\.(?:css|scss|sass|less|styl|pcss)$/i.test(report.path)) bag.add('styling', 3.0, 'stylesheet changed');
  if (/\.(?:json|ya?ml|toml)$/i.test(report.path) && !isConfig) bag.add('data', 1.6, 'data file changed');
  if (report.language === 'sql') bag.add('data', 2.6, 'SQL changed');

  // Feature signals.
  const newExports = contracts.filter((c) => c.kind === 'added' && !/^[_a-z]/.test(c.name));
  if (newExports.length) bag.add('feature', Math.min(5, 2.2 + newExports.length * 0.5), `adds export${newExports.length === 1 ? '' : 's'} ${quoteList(newExports.map((c) => c.name), 3)}`);
  if (report.kind === 'added' && !isTest && !isDocs && !isConfig && report.added > 4) bag.add('feature', 2.4, 'new source file');
  const newRoutes = (newModel?.routes.length ?? 0) - (oldModel?.routes.length ?? 0);
  if (newRoutes > 0) bag.add('feature', Math.min(4, 1.8 + newRoutes * 0.6), `adds ${countPhrase(newRoutes, 'route')}`);
  if (behavior.some((b) => b.category === 'accessibility' && b.direction === 'added')) bag.add('feature', 1.2, 'adds accessibility support');
  const newFlags = (newModel?.flags ?? []).filter((fl) => !(oldModel?.flags ?? []).some((o) => o.name === fl.name));
  if (newFlags.length) bag.add('feature', 1.5, `adds feature flag${newFlags.length === 1 ? '' : 's'} ${quoteList(newFlags.map((x) => x.name), 2)}`);
  const newSymbols = report.symbolChanges.filter((c) => c.kind === 'added');
  if (newSymbols.length && !newExports.length) bag.add('feature', Math.min(2.5, newSymbols.length * 0.5), `adds ${countPhrase(newSymbols.length, 'symbol')}`);

  // Bug-fix and hardening signals.
  if (f?.guardAdded) bag.add('bugfix', 2.4, 'adds guards or boundary checks');
  const errDelta = behavior.find((b) => b.category === 'error-handling');
  if (errDelta && errDelta.direction === 'added') bag.add('bugfix', 1.6, 'adds error handling');
  if (/\b(?:throw|raise|panic!?|reject)\b/.test(removedText) && !/\b(?:throw|raise|panic!?|reject)\b/.test(addedText)) bag.add('bugfix', 1.2, 'removes throwing code path');
  if (/\b(?:==|!=)\s*(?:null|undefined|None|nil)\b|\b(?:null|undefined|None|nil)\s*(?:==|!=)/.test(addedText)) bag.add('bugfix', 1.0, 'adds null/undefined checks');
  if (/\bfix(?:e[sd])?\b|\bbug\b|\bcrash\b|\bregression\b/i.test(addedText)) bag.add('bugfix', 1.0, 'fix/regression wording in code');
  const secHits = hintHits(added, SECURITY_HINTS);
  if (secHits.length) bag.add('security', Math.min(4, 1.6 + secHits.length * 0.6), `hardening: ${joinNatural(secHits.slice(0, 3))}`);
  if (/\b(?:sanitize|sanitise|escape|validate|auth|permission|forbid|deny|allowlist|csrf|csp)\b/i.test(addedText)) bag.add('security', 1.2, 'security-related code added');
  if (/\b(?:password|secret|token|api[_-]?key)\b/i.test(addedText) && /\b(?:redact|mask|hash|encrypt)\b/i.test(addedText)) bag.add('security', 1.0, 'secret handling changed');
  const bugRe = /\b(?:fixme|bug|broken|wrong|incorrect)\b/i;
  if (removed.some((l) => bugRe.test(l.text)) && !added.some((l) => bugRe.test(l.text))) bag.add('bugfix', 0.8, 'removes bug-related code or comments');

  // Performance signals.
  const perfHits = hintHits(added, PERF_HINTS);
  if (perfHits.length) bag.add('performance', Math.min(4, 1.6 + perfHits.length * 0.6), `performance work: ${joinNatural(perfHits.slice(0, 3))}`);
  if (/\b(?:O\(1\)|O\(n\)|lazy|preload|hydrate|cache|memo)\b/i.test(addedText)) bag.add('performance', 0.8, 'performance wording in code');

  // Refactor signals.
  if (f?.symbolRenamed || f?.symbolMoved) bag.add('refactor', 3.0, f.symbolRenamed ? 'symbols renamed' : 'symbols moved');
  if (f?.signatureChanged && !f?.newExport) bag.add('refactor', 0.9, 'in-place signature changes');
  if (contracts.some((c) => c.kind === 'removed') && newExports.length) {
    const removedNames = contracts.filter((c) => c.kind === 'removed').map((c) => c.name);
    const addedNames = newExports.map((c) => c.name);
    bag.add('refactor', 1.8, `replaces ${quoteList(removedNames, 2)} with ${quoteList(addedNames, 2)}`);
  }
  if (f?.importsOnly) bag.add('refactor', 2.6, 'only imports changed');
  if (renamedPairs(oldModel, newModel).length) bag.add('refactor', 2.2, 'likely identifier rename');
  if (report.added > 0 && report.removed > 0 && f?.newExport && report.added <= report.removed * 1.4 && behavior.length <= 2) bag.add('refactor', 0.9, 'similar additions and removals with no new behaviour');
  if (report.kind === 'deleted' && !isDocs && !isTest) bag.add('cleanup', 2.2, 'deletes source file');
  if (/\b(?:TODO|FIXME|HACK|XXX)\b/.test(removedText) && !/\b(?:TODO|FIXME|HACK|XXX)\b/.test(addedText)) bag.add('cleanup', 1.0, 'removes TODOs/FIXMEs');
  if (removed.some((l) => /^\s*(?:\/\/|#|\*|\/\*)/.test(l.text)) && report.added === 0) bag.add('cleanup', 1.0, 'deletes comments/dead code');
  if (report.kind === 'renamed' && report.added === 0 && report.removed === 0) bag.add('refactor', 3.0, 'file renamed without content change');
  if (!bag.ranked().length) bag.add(isDocs ? 'documentation' : isTest ? 'testing' : isConfig ? 'configuration' : 'bugfix', 0.6, 'small change with no stronger signal');
  return bag;
}

function renamedPairs(oldModel: SourceModel | undefined, newModel: SourceModel | undefined): Array<{ from: string; to: string }> {
  if (!oldModel || !newModel) return [];
  return renameCandidates(oldModel.maskedLines.join('\n'), newModel.maskedLines.join('\n'), 5);
}

function firstMeaningful(symbols: Array<{ name: string; kind: string }>): string | undefined {
  const skip = /^(?:main|index|default|init|setup|run|start|app|module|lib|handler)$/i;
  return symbols.find((s) => !skip.test(s.name) && s.name.length >= 3)?.name;
}

function buildSummary(ctx: InferContext, primary: ChangeIntent, contracts: ApiContract[], bag: IntentBag): string {
  const { report, oldModel, newModel } = ctx;
  const f = report.facts;
  const path = report.path;
  if (report.binary) return 'Binary file changed; contents are not inspected.';
  if (report.tooLarge) return 'File is larger than the text comparison limit.';
  if (f?.formattingOnly) return 'Formatting-only change; the parsed tokens are identical.';
  if (f?.commentsOnly) return 'Comments or documentation comments only.';
  if (report.kind === 'added') {
    const ex = (newModel?.exports ?? []).slice(0, 3).map((e) => e.name);
    return `${report.language} file added${report.added ? ` with ${report.added} line${report.added === 1 ? '' : 's'}` : ''}${ex.length ? `, exporting ${quoteList(ex, 3)}` : ''}.`;
  }
  if (report.kind === 'deleted') return `${report.language} file deleted.`;
  if (report.kind === 'renamed') return `Renamed from ${report.oldPath ?? 'another path'}${report.added + report.removed ? ` with ${report.added} added and ${report.removed} removed lines` : ''}.`;
  const addedExports = contracts.filter((c) => c.kind === 'added').map((c) => c.name);
  const changedExports = contracts.filter((c) => c.kind === 'signature').map((c) => c.name);
  const removedExports = contracts.filter((c) => c.kind === 'removed').map((c) => c.name);
  const parts: string[] = [];
  if (report.facts?.isDocs) {
    const hint = newModel && oldModel ? proseChangeHint(oldModel.text, newModel.text) : undefined;
    if (hint) return `Documentation ${hint}.`;
    const oldHeads = oldModel ? headingDelta(oldModel.text, newModel?.text ?? '').added.length : 0;
    if (oldHeads) return `Documentation adds ${countPhrase(oldHeads, 'section')}.`;
    return `Documentation updated (+${report.added} -${report.removed} lines).`;
  }
  if (addedExports.length) parts.push(`adds ${quoteList(addedExports, 3)}`);
  if (changedExports.length) parts.push(`updates ${quoteList(changedExports, 3)}`);
  if (removedExports.length) parts.push(`removes ${quoteList(removedExports, 3)}`);
  const symChanged = report.symbolChanges.filter((c) => c.kind === 'body').map((c) => c.name);
  if (!addedExports.length && symChanged.length) parts.push(`changes ${quoteList(symChanged, 3)}`);
  if (!parts.length) {
    const top = bag.ranked()[0]!;
    const subject = top.intent === 'bugfix' ? 'fixes a code path' : top.intent === 'performance' ? 'optimises a code path' : top.intent === 'security' ? 'hardens a code path' : top.intent === 'refactor' ? 'restructures code' : 'updates logic';
    parts.push(subject);
  }
  const changeBits: string[] = [];
  if (report.added || report.removed) changeBits.push(`+${report.added} -${report.removed}`);
  if (report.hunks.length) changeBits.push(`${report.hunks.length} hunk${report.hunks.length === 1 ? '' : 's'}`);
  return `${parts.join('; ')}${changeBits.length ? ` (${changeBits.join(', ')})` : ''}.`;
}

function buildNarrative(ctx: InferContext, primary: ChangeIntent, summary: string, behavior: BehaviorDelta[], contracts: ApiContract[], tests: TestSuggestion[]): string {
  const { report, graph } = ctx;
  const sentences: string[] = [summary];
  const dependents = dependentsOf(graph, report.path, 30);
  if (dependents.direct.length) {
    sentences.push(`It is imported by ${countPhrase(dependents.direct.length, 'file')}${dependents.indirect.length ? ` and reached indirectly by ${dependents.indirect.length} more` : ''}.`);
  } else if (graph.nodes[report.path]?.imports.some((i) => i.kind === 'internal' || i.kind === 'alias')) {
    sentences.push('No other workspace file imports it.');
  }
  if (behavior.length) sentences.push(`Behavioural signals: ${behavior.slice(0, 3).map((b) => b.detail).join('; ')}.`);
  const breaking = contracts.filter((c) => c.breaking);
  if (breaking.length) sentences.push(`Breaking surface: ${breaking.slice(0, 3).map((c) => c.name).join(', ')}.`);
  if (tests.length) sentences.push(`Suggested first check: ${tests[0]!.title.toLowerCase()}.`);
  if (report.facts?.isTest) sentences.push('Because this is test code, review the assertions rather than the implementation detail.');
  if (report.facts?.isDocs) sentences.push('Documentation uses the standard ${} placeholders; verify examples still match the code.'.replace('${}', 'inline code'));
  return trimToLength(sentences.join(' '), 700);
}

function relatedFilesFor(ctx: InferContext, contracts: ApiContract[]): Array<{ path: string; relation: string; score: number }> {
  const { report, graph } = ctx;
  const node = graph.nodes[report.path];
  const scores = new Map<string, { relation: string; score: number }>();
  const bump = (p: string, relation: string, score: number): void => {
    if (p === report.path || !graph.nodes[p]) return;
    const cur = scores.get(p);
    if (!cur || score > cur.score) scores.set(p, { relation, score });
  };
  for (const imp of node?.imports ?? []) {
    if ((imp.kind === 'internal' || imp.kind === 'alias') && imp.target) bump(imp.target, 'imported by this file', 6);
  }
  for (const p of node?.importedBy ?? []) bump(p, 'imports this file', 7);
  for (const t of node?.testedBy ?? []) bump(t, 'tests this file', 8);
  for (const t of node?.tests ?? []) bump(t, 'covered by this file', 7);
  for (const c of contracts) {
    for (const ref of (graph.symbolIndex[c.name] ?? []).slice(0, 12)) bump(ref.path, `references ${c.name}`, ref.kind === 'import' ? 5 : 3);
  }
  for (const dep of dependenciesOf(graph, report.path, 15)) {
    if (!scores.has(dep)) bump(dep, 'transitive dependency', 2);
  }
  const dir = report.path.includes('/') ? report.path.slice(0, report.path.lastIndexOf('/')) : '';
  for (const p of graph.order) {
    if (p === report.path || scores.has(p) || graph.nodes[p]!.isGenerated) continue;
    const pdir = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '';
    if (dir && pdir === dir) bump(p, 'same folder', 1);
  }
  return [...scores.entries()].map(([path, v]) => ({ path, ...v })).sort((a, b) => b.score - a.score || a.path.localeCompare(b.path)).slice(0, 18);
}

/** Infer everything deterministic about one changed file. */
export function inferFile(ctx: InferContext): FileInference {
  const { report, oldModel, newModel, graph } = ctx;
  const { added, removed } = changedLines(report);
  const contracts = buildContracts(ctx);
  const behavior = buildBehaviorDeltas(ctx, added, removed);
  const bag = detectIntents(ctx, added, removed, contracts, behavior);
  const ranked = bag.ranked();
  const top = ranked[0] ?? { intent: 'other' as ChangeIntent, score: 0, reasons: [] };
  const second = ranked[1]?.score ?? 0;
  const confidence = confidenceLabel(top.score, top.score - second);
  const primary = top.intent;
  const risks = buildRisks(ctx, added, removed, contracts);
  const focus = buildFocus(ctx, contracts, behavior, risks);
  const tests = buildTests(ctx, contracts, behavior);
  const summary = buildSummary(ctx, primary, contracts, bag);
  const narrative = buildNarrative(ctx, primary, summary, behavior, contracts, tests);
  const layer: LayerKind = layerOf(report.path, !!report.facts?.isTest, !!report.facts?.isDocs, !!report.facts?.isConfig);
  const deps = dependentsOf(graph, report.path, 120);
  const directDependents = deps.direct;
  const indirectDependents = deps.indirect;
  const relatedFiles = relatedFilesFor(ctx, contracts);
  const oldImports = new Set((oldModel?.imports ?? []).map((i) => i.source));
  const newImports = new Set((newModel?.imports ?? []).map((i) => i.source));
  const newCalls = new Map<string, number>();
  const oldCalls = new Map<string, number>();
  for (const c of newModel?.calls ?? []) {
    const key = c.receiver ? `${c.receiver}.${c.name}` : c.name;
    newCalls.set(key, (newCalls.get(key) ?? 0) + 1);
  }
  for (const c of oldModel?.calls ?? []) {
    const key = c.receiver ? `${c.receiver}.${c.name}` : c.name;
    oldCalls.set(key, (oldCalls.get(key) ?? 0) + 1);
  }
  const newCallList = [...newCalls.entries()].filter(([k, n]) => n > (oldCalls.get(k) ?? 0)).map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, 12);
  const removedCallList = [...oldCalls.entries()].filter(([k, n]) => n > (newCalls.get(k) ?? 0)).map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, 12);
  return {
    path: report.path,
    intents: ranked.slice(0, 6).map((r) => ({ intent: r.intent, score: Math.round(r.score * 100) / 100, reasons: r.reasons })),
    primaryIntent: primary,
    confidence,
    summary,
    behavior,
    contracts,
    risks,
    focus,
    tests,
    narrative,
    layer,
    moduleName: (report.path.split('/').pop() ?? report.path).replace(/\.[^.]+$/, ''),
    blastRadius: directDependents.length + indirectDependents.length,
    directDependents,
    indirectDependents,
    relatedFiles,
    newImports: [...newImports].filter((i) => !oldImports.has(i)).sort(),
    removedImports: [...oldImports].filter((i) => !newImports.has(i)).sort(),
    newExports: contracts.filter((c) => c.kind === 'added').map((c) => c.name),
    removedExports: contracts.filter((c) => c.kind === 'removed').map((c) => c.name),
    newRoutes: (newModel?.routes ?? []).filter((r) => !(oldModel?.routes ?? []).some((o) => o.method === r.method && o.path === r.path)),
    removedRoutes: (oldModel?.routes ?? []).filter((r) => !(newModel?.routes ?? []).some((n) => n.method === r.method && n.path === r.path)),
    newEnv: (newModel?.env ?? []).map((e) => e.name).filter((n) => !(oldModel?.env ?? []).some((o) => o.name === n)),
    removedEnv: (oldModel?.env ?? []).map((e) => e.name).filter((n) => !(newModel?.env ?? []).some((e) => e.name === n)),
    newCalls: newCallList,
    removedCalls: removedCallList,
  };
}

/** Compact one-line headline for a file inference used in tables. */
export function inferenceHeadline(inf: FileInference): string {
  const top = inf.intents[0];
  return top ? `${top.intent} (${top.score.toFixed(1)}, ${inf.confidence})` : inf.primaryIntent;
}

/** Human-friendly description of a file's purpose for prompts. */
export function describePurpose(path: string, model: SourceModel | undefined): string {
  const name = (path.split('/').pop() ?? path).replace(/\.[^.]+$/, '');
  const human = humanizeIdentifier(name);
  if (!model) return `${human} file`;
  if (model.language === 'markdown') {
    const h = model.lines.find((l) => /^#\s+/.test(l));
    return h ? firstSentence(h.replace(/^#\s+/, '')) || human : `${human} notes`;
  }
  const sym = firstMeaningful(model.symbols);
  const exp = model.exports.length;
  const bits: string[] = [model.language];
  if (exp) bits.push(`${exp} export${exp === 1 ? '' : 's'}`);
  if (sym) bits.push(`main symbol ${sym}`);
  if (model.routes.length) bits.push(`${model.routes.length} route${model.routes.length === 1 ? '' : 's'}`);
  return `${human}: ${bits.join(', ')}`;
}

/** Check whether a changed file is generated or vendored, so reviewers can deprioritise it. */
export function reviewPriorityMultiplier(path: string, report: FileReport): number {
  if (isGeneratedPath(path)) return 0.2;
  if (report.facts?.isDocs) return 0.5;
  if (report.facts?.isTest) return 0.7;
  if (report.facts?.formattingOnly) return 0.25;
  if (report.facts?.isConfig) return 0.8;
  return 1;
}

export function pluralFiles(n: number): string {
  return `${n} ${pluralize('file', n)}`;
}

export function intentPhrase(intent: ChangeIntent, count = 1): string {
  const map: Record<ChangeIntent, string> = {
    feature: count > 1 ? 'features' : 'feature',
    bugfix: count > 1 ? 'bug fixes' : 'bug fix',
    hardening: 'hardening',
    performance: count > 1 ? 'performance improvements' : 'performance improvement',
    refactor: count > 1 ? 'refactors' : 'refactor',
    documentation: 'documentation',
    testing: 'tests',
    styling: 'formatting',
    dependency: 'dependencies',
    configuration: 'configuration',
    build: 'build changes',
    security: 'security hardening',
    data: 'data changes',
    cleanup: 'cleanup',
    other: 'changes',
  };
  return map[intent] ?? 'changes';
}

/** Deterministic tie-breaker combining change size and risk for prioritising review files. */
export function reviewScore(path: string, report: FileReport, inference: FileInference): number {
  const churn = Math.min(20, Math.log2(2 + report.added + report.removed) * 3);
  const risk = inference.risks.reduce((n, r) => n + r.weight, 0) * 0.6;
  const breaking = inference.contracts.some((c) => c.breaking) ? 12 : 0;
  const missingTests = inference.tests.length && !(report.facts?.isTest) ? 3 : 0;
  const base = (churn + risk + breaking + missingTests + clamp(report.risk * 0.3, 0, 20)) * reviewPriorityMultiplier(path, report);
  return Math.round(base * (inference.confidence === 'high' ? 1.05 : 1) * 10) / 10;
}

/** One-sentence intent summary suitable for commit bodies and PR text. */
export function intentSentence(inference: FileInference): string {
  const top = inference.intents[0];
  const reasons = top?.reasons.length ? top.reasons.slice(0, 3).join('; ') : 'small change';
  return `${inference.path}: ${inference.summary} Signals: ${reasons}.`;
}

/** List unique behaviour categories with line refs for compact prompt display. */
export function behaviorLine(b: BehaviorDelta): string {
  const lines = b.lines.length ? ` (L${b.lines.slice(0, 4).join(', L')})` : '';
  return `${b.category}: ${b.detail}${lines}`;
}

/** Deduplicate and sort contracts for prose. */
export function contractLines(contracts: ApiContract[]): string[] {
  return uniqueBy(contracts, (c) => `${c.kind}:${c.name}`).map((c) => {
    const change = c.kind === 'signature' ? `${c.before ?? '?'} -> ${c.after ?? '?'}` : c.detail;
    return `${c.breaking ? '[breaking] ' : ''}${c.name}: ${change}`;
  });
}

/** Short summary of a source model for prompts, with what matters most first. */
export function modelDigest(model: SourceModel): string {
  const parts: string[] = [];
  if (model.exports.length) parts.push(`exports ${model.exports.slice(0, 6).map((e) => e.name).join(', ')}${model.exports.length > 6 ? ` (+${model.exports.length - 6})` : ''}`);
  if (model.routes.length) parts.push(`routes ${model.routes.slice(0, 4).map((r) => `${r.method} ${r.path}`).join(', ')}`);
  if (model.imports.length) parts.push(`${model.imports.length} import${model.imports.length === 1 ? '' : 's'}`);
  parts.push(`complexity ${model.complexity.grade}`);
  return parts.join('; ');
}

/** Normalise a sentence so it can be appended as a commit body bullet. */
export function bulletize(text: string): string {
  const clean = normalizeWhitespace(text).replace(/^[-*]\s*/, '').replace(/[.]$/, '');
  return clean || text;
}
