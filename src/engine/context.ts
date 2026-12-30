/** Context pack construction: curated, token-aware evidence for prompts and the Summariser. */
import type {
  ContextPack,
  ContextSection,
  FileInference,
  ReviewFocus,
  SourceModel,
  TestSuggestion,
  WorkspaceGraph,
  WorkspaceSignals,
} from './model';
import type { FileReport } from './types';
import { dependentsOf, importPathTo, repoMapText } from './graph';
import { INTENT_LABELS, countPhrase, quoteList, splitIdentifier, trimToLength } from './heuristics';
import { behaviorLine, contractLines } from './infer';

export interface ContextInput {
  reports: FileReport[];
  inferences: FileInference[];
  graph: WorkspaceGraph;
  signals: WorkspaceSignals;
  models: Record<string, SourceModel>;
  oldModels: Record<string, SourceModel>;
  referenceModels: Record<string, SourceModel>;
  history?: Array<{ id: string; message: string; at: number }>;
  previousSnapshots?: Array<{ id: string; message: string; at: number; files: string[] }>;
  cursor?: { path: string; line: number; scope?: string };
  changedTexts?: Record<string, { oldText: string; newText: string }>;
}

export interface CallChain {
  symbol: string;
  chain: string[];
  depth: number;
}

function tokensOfMessage(text: string): string[] {
  const out: string[] = [];
  for (const m of text.toLowerCase().matchAll(/[a-z][a-z0-9]{2,}/g)) {
    const w = m[0];
    if (!['the', 'and', 'for', 'with', 'from', 'into', 'this', 'that', 'add', 'added', 'fix', 'fixed', 'update', 'updated', 'change', 'changed', 'code', 'file', 'files', 'src'].includes(w)) out.push(w);
  }
  for (const part of splitIdentifier(text)) if (part.length >= 3 && !out.includes(part)) out.push(part);
  return out;
}

function changedTokens(reports: FileReport[], inferences: FileInference[]): Set<string> {
  const set = new Set<string>();
  for (const r of reports) {
    for (const p of r.path.split(/[\\/.]/)) {
      const t = p.toLowerCase();
      if (t.length >= 3) set.add(t);
    }
    for (const c of r.symbolChanges) {
      set.add(c.name.toLowerCase());
      for (const part of splitIdentifier(c.name)) set.add(part);
    }
  }
  for (const inf of inferences) {
    for (const part of inf.moduleName.split(/[^A-Za-z0-9]+/)) if (part.length >= 3) set.add(part.toLowerCase());
  }
  return set;
}

function matchHistory(input: ContextInput, reportPaths: Set<string>, changed: Set<string>): ContextPack['historyMatches'] {
  const out: ContextPack['historyMatches'] = [];
  const seen = new Set<string>();
  const push = (item: { id: string; message: string; at: number }, overlap: number, files: string[]): void => {
    if (seen.has(item.id)) return;
    seen.add(item.id);
    out.push({ id: item.id, message: item.message, at: item.at, overlap: Math.round(overlap * 100) / 100, files: files.slice(0, 8) });
  };
  for (const snap of input.previousSnapshots ?? []) {
    const touched = snap.files.filter((f) => reportPaths.has(f));
    const msgTokens = tokensOfMessage(snap.message);
    const sharedTokens = msgTokens.filter((t) => changed.has(t)).length;
    const fileScore = touched.length / Math.max(1, Math.min(snap.files.length, reportPaths.size));
    const score = fileScore * 2 + (msgTokens.length ? sharedTokens / msgTokens.length : 0);
    if (touched.length || sharedTokens >= 2) push(snap, score, touched);
  }
  const byId = new Map((input.previousSnapshots ?? []).map((s) => [s.id, s.files]));
  for (const h of input.history ?? []) {
    const files = byId.get(h.id) ?? [];
    const touched = files.filter((f) => reportPaths.has(f));
    const msgTokens = tokensOfMessage(h.message);
    const shared = msgTokens.filter((t) => changed.has(t));
    const score = (msgTokens.length ? shared.length / msgTokens.length : 0) + (touched.length ? Math.min(1, touched.length / Math.max(1, reportPaths.size)) : 0);
    if (shared.length >= 2 || touched.length) push(h, score, touched);
  }
  return out.sort((a, b) => b.overlap - a.overlap || b.at - a.at).slice(0, 8);
}

function buildRelatedList(input: ContextInput): ContextPack['relatedFiles'] {
  const changed = new Set(input.reports.map((r) => r.path));
  const rows = new Map<string, { relation: string; score: number; reason: string; changed: boolean }>();
  const bump = (path: string, relation: string, score: number, reason: string): void => {
    if (changed.has(path) || !input.graph.nodes[path]) return;
    const cur = rows.get(path);
    if (!cur || score > cur.score) rows.set(path, { relation, score, reason, changed: false });
    else if (cur.relation !== relation) cur.reason = `${cur.reason}; ${reason}`;
  };
  for (const inf of input.inferences) {
    for (const rel of inf.relatedFiles) {
      const detail = describeRelation(rel.relation, inf, input, rel.path);
      bump(rel.path, rel.relation, rel.score, detail);
    }
    for (const dep of inf.directDependents) bump(dep, 'imports this file', 7, `${dep} imports ${inf.path}`);
    for (const dep of inf.indirectDependents.slice(0, 12)) bump(dep, 'indirect dependent', 3, `reaches ${inf.path} through imports`);
  }
  for (const r of input.reports) {
    const node = input.graph.nodes[r.path];
    for (const imp of node?.imports ?? []) {
      if ((imp.kind === 'internal' || imp.kind === 'alias') && imp.target && changed.has(imp.target) && imp.target !== r.path) {
        const cur = rows.get(imp.target);
        if (!cur || cur.score < 6) rows.set(imp.target, { relation: 'imports changed file', score: 6, reason: `${r.path} imports ${imp.target}`, changed: true });
      }
    }
  }
  return [...rows.entries()]
    .map(([path, v]) => ({ path, ...v }))
    .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
    .slice(0, 40);
}

function describeRelation(relation: string, inf: FileInference, input: ContextInput, target: string): string {
  if (relation.includes('tests')) return `${target} tests ${inf.path}`;
  if (relation.includes('references')) {
    const sym = relation.split(' ').pop() ?? '';
    const ref = (input.graph.symbolIndex[sym] ?? []).find((r) => r.path === target);
    return `${target}${ref ? `:${ref.line}` : ''} ${relation}`;
  }
  if (relation === 'imports this file') return `${target} imports ${inf.path}`;
  if (relation === 'imported by this file') return `${inf.path} imports ${target}`;
  return `${relation} ${inf.path}`;
}

function buildCallChains(input: ContextInput): CallChain[] {
  const out: CallChain[] = [];
  const seen = new Set<string>();
  const graph = input.graph;
  const candidates: Array<{ symbol: string; path: string }> = [];
  for (const r of input.reports) {
    for (const c of r.symbolChanges) {
      if (c.name.length >= 3) candidates.push({ symbol: c.name, path: r.path });
    }
  }
  for (const inf of input.inferences) {
    for (const c of inf.contracts.filter((x) => x.kind === 'added' || x.kind === 'signature')) candidates.push({ symbol: c.name, path: inf.path });
  }
  const dedup: typeof candidates = [];
  for (const c of candidates) {
    const k = `${c.path}:${c.symbol}`;
    if (!seen.has(k)) {
      seen.add(k);
      dedup.push(c);
    }
  }
  for (const c of dedup.slice(0, 12)) {
    const refs = (graph.symbolIndex[c.symbol] ?? []).filter((r) => r.path !== c.path);
    if (!refs.length) continue;
    const chains: string[][] = [];
    for (const ref of refs.slice(0, 3)) {
      const chain = [`${c.path.split('/').pop()}:${c.symbol}`];
      let cur = ref.path;
      let depth = 0;
      const guard = new Set<string>([cur]);
      chain.push(`${cur.split('/').pop()}:${ref.line}`);
      while (depth < 3) {
        const parents = (graph.nodes[cur]?.importedBy ?? []).filter((p) => !guard.has(p));
        if (!parents.length) break;
        const next = parents.sort((a, b) => Number(graph.nodes[a]!.isEntry) - Number(graph.nodes[b]!.isEntry) || a.localeCompare(b))[0]!;
        guard.add(next);
        cur = next;
        chain.push(cur.split('/').pop() ?? cur);
        depth++;
        if (graph.nodes[cur]?.isEntry) break;
      }
      chains.push(chain.reverse());
    }
    const unique = chains.sort((a, b) => b.length - a.length).slice(0, 3);
    for (const chain of unique) {
      out.push({ symbol: c.symbol, chain, depth: chain.length });
    }
    if (out.length >= 24) break;
  }
  return out.sort((a, b) => b.depth - a.depth || a.symbol.localeCompare(b.symbol)).slice(0, 24);
}

function section(id: string, title: string, lines: string[], priority: number, limit = 40): ContextSection | undefined {
  const body = lines.filter(Boolean).slice(0, limit).join('\n').trim();
  if (!body) return undefined;
  return { id, title, body, priority, items: Math.min(lines.length, limit) };
}

function overviewSection(input: ContextInput): ContextSection | undefined {
  const { signals, reports } = input;
  const lines: string[] = [];
  lines.push(`- ${signals.headline}`);
  lines.push(`- ${signals.summary}`);
  lines.push(`- Intent: ${INTENT_LABELS[signals.primaryIntent] ?? signals.primaryIntent} (${signals.confidence} confidence)${signals.secondaryIntents.length ? `; secondary: ${signals.secondaryIntents.map((s) => INTENT_LABELS[s] ?? s).join(', ')}` : ''}`);
  if (signals.affectedFeatures.length) lines.push(`- Affected areas: ${signals.affectedFeatures.join(', ')}`);
  lines.push(`- Risk: ${signals.riskScore}/100 (${signals.riskGrade})`);
  if (signals.keywords.length) lines.push(`- Terms: ${signals.keywords.join(', ')}`);
  if (input.cursor) {
    const scope = input.cursor.scope ? ` (inside ${input.cursor.scope})` : '';
    lines.push(`- Cursor: ${input.cursor.path}:${input.cursor.line}${scope}`);
  }
  if (reports.length > 30) lines.push(`- Note: ${reports.length} files changed; the tables below cover the highest-signal ones.`);
  return section('overview', 'Change overview', lines, 0);
}

function intentSection(input: ContextInput): ContextSection | undefined {
  const { inferences, reports, signals } = input;
  const scoreOf = (p: string): number => reports.find((r) => r.path === p)?.risk ?? 0;
  const sorted = [...inferences].sort((a, b) => scoreOf(b.path) - scoreOf(a.path) || a.path.localeCompare(b.path)).slice(0, 18);
  const lines = sorted.map((inf) => {
    const top = inf.intents[0];
    const why = top?.reasons.length ? ` — ${top.reasons.slice(0, 2).join('; ')}` : '';
    const intent = INTENT_LABELS[inf.primaryIntent] ?? inf.primaryIntent;
    return `- \`${inf.path}\`: ${inf.summary} [${intent} ${inf.confidence}${why}]`;
  });
  if (sorted.length < inferences.length) lines.push(`- ...and ${inferences.length - sorted.length} more files.`);
  lines.push(`- Intent ranking: ${signals.intents.slice(0, 4).map((i) => `${INTENT_LABELS[i.intent] ?? i.intent} ${i.score.toFixed(1)}`).join(', ') || 'none'}`);
  return section('intents', 'Per-file intent and summary', lines, 2, 24);
}

function contractSection(input: ContextInput): ContextSection | undefined {
  const lines: string[] = [];
  for (const inf of input.inferences) {
    if (!inf.contracts.length) continue;
    lines.push(`- \`${inf.path}\``);
    for (const c of inf.contracts.slice(0, 6)) {
      const flag = c.breaking ? 'BREAKING ' : '';
      const sig = c.kind === 'signature' && c.before && c.after ? `: \`${trimToLength(c.before, 90)}\` -> \`${trimToLength(c.after, 90)}\`` : '';
      lines.push(`  - ${flag}${c.name} (${c.kind}): ${c.detail}${sig}`);
    }
    if (inf.contracts.length > 6) lines.push(`  - ...and ${inf.contracts.length - 6} more contract changes in this file`);
  }
  const rendered = section('contracts', 'API contracts and breaking surface', lines, 3, 50);
  if (rendered && input.signals.migrationNotes.length) {
    rendered.body += `\n- Migration notes:\n${input.signals.migrationNotes.slice(0, 6).map((n) => `  - ${n}`).join('\n')}`;
  }
  return rendered;
}

function behaviorSection(input: ContextInput): ContextSection | undefined {
  const lines: string[] = [];
  for (const inf of input.inferences) {
    if (!inf.behavior.length) continue;
    lines.push(`- \`${inf.path}\``);
    for (const b of inf.behavior.slice(0, 6)) lines.push(`  - ${behaviorLine(b)}`);
  }
  return section('behaviour', 'Behavioural deltas', lines, 4, 40);
}

function riskSection(input: ContextInput): ContextSection | undefined {
  const lines = input.signals.riskFactors.slice(0, 10).map((r) => `- [${r.weight.toFixed(1)}] ${r.label}: ${r.detail}${r.path ? ` (${r.path}${r.line ? `:${r.line}` : ''})` : ''}`);
  return section('risks', 'Risk factors', lines, 5);
}

function focusSection(input: ContextInput): ContextSection | undefined {
  const lines = input.signals.reviewFocus.slice(0, 12).map((f) => `- [${f.priority.toUpperCase()}] \`${f.path}${f.line ? `:${f.line}` : ''}\` ${f.title} — ${f.question}`);
  return section('focus', 'Review focus', lines, 6, 14);
}

function testSection(input: ContextInput): ContextSection | undefined {
  const lines: string[] = [];
  for (const t of input.signals.testPlan.slice(0, 10)) {
    lines.push(`- (${t.kind}) ${t.title} — given ${t.given}, when ${t.when}, then ${t.then}${t.existingFile ? ` [existing: ${t.existingFile}]` : ''}`);
  }
  if (input.signals.missingTests.length) lines.push(`- Untested changed files: ${quoteList(input.signals.missingTests.map((p) => p.split('/').pop() ?? p), 5)}`);
  return section('tests', 'Suggested tests', lines, 7, 12);
}

function relatedSection(input: ContextInput, related: ContextPack['relatedFiles']): ContextSection | undefined {
  const lines = related.slice(0, 18).map((r) => `- \`${r.path}\` (${r.relation}, score ${r.score}${r.changed ? ', also changed' : ''}): ${r.reason}`);
  return section('related', 'Related files and callers', lines, 8, 18);
}

function chainSection(chains: CallChain[]): ContextSection | undefined {
  const lines = chains.slice(0, 12).map((c) => `- ${c.symbol}: ${c.chain.join(' -> ')}`);
  return section('chains', 'Call and import chains', lines, 9, 14);
}

function historySection(history: ContextPack['historyMatches']): ContextSection | undefined {
  const lines = history.map((h) => `- ${h.id.slice(0, 7)} "${h.message}" (overlap ${h.overlap.toFixed(2)}${h.files.length ? `, shared files: ${h.files.slice(0, 3).join(', ')}` : ''})`);
  return section('history', 'Related checkpoint history', lines, 10, 10);
}

function dependencySection(input: ContextInput): ContextSection | undefined {
  const lines: string[] = [];
  for (const d of input.signals.dependencyChanges) {
    const parts: string[] = [];
    if (d.added.length) parts.push(`add ${d.added.join(', ')}`);
    if (d.removed.length) parts.push(`remove ${d.removed.join(', ')}`);
    if (d.changed.length) parts.push(`bump ${d.changed.slice(0, 5).join(', ')}${d.changed.length > 5 ? ', ...' : ''}`);
    lines.push(`- ${d.manifest} (${d.kind}): ${parts.join('; ')}`);
  }
  for (const r of input.signals.routeChanges) lines.push(`- route ${r.change === 'added' ? '+' : '-'}${r.method} ${r.route} (${r.path})`);
  for (const e of input.signals.envChanges) lines.push(`- env ${e.change === 'added' ? '+' : '-'}${e.name} (${e.path})`);
  return section('deps', 'Dependencies, routes and environment', lines, 11, 20);
}

function architectureSection(input: ContextInput): ContextSection | undefined {
  const lines = input.signals.architectureNotes.map((n) => `- ${n}`);
  return section('architecture', 'Architecture notes', lines, 12, 12);
}

function mapSection(input: ContextInput): ContextSection | undefined {
  const focus = new Set(input.reports.map((r) => r.path));
  const map = repoMapText(input.graph, focus, 70);
  if (!map) return undefined;
  return { id: 'map', title: 'Repository map', body: map, priority: 13, items: map.split('\n').length };
}

function questionSection(input: ContextInput): ContextSection | undefined {
  return section('questions', 'Open questions', input.signals.openQuestions.map((q) => `- ${q}`), 14, 10);
}

function confidenceSection(input: ContextInput): ContextSection | undefined {
  return section('confidence', 'Confidence and limits', input.signals.confidenceNotes.map((c) => `- ${c}`), 15, 8);
}

function estimatePackTokens(sections: ContextSection[], related: ContextPack['relatedFiles'], repoMap: string): number {
  const chars = sections.reduce((n, s) => n + s.title.length + s.body.length + 8, 0) + related.length * 40 + repoMap.length;
  return Math.ceil(chars / 4);
}

/** Build the full context pack. Sections are sorted by priority and safe to render or trim. */
export function buildContextPack(input: ContextInput): ContextPack {
  const reportPaths = new Set(input.reports.map((r) => r.path));
  const changed = changedTokens(input.reports, input.inferences);
  const historyMatches = matchHistory(input, reportPaths, changed);
  const relatedFiles = buildRelatedList(input);
  const callChains = buildCallChains(input);
  const rawSections: Array<ContextSection | undefined> = [
    overviewSection(input),
    intentSection(input),
    contractSection(input),
    behaviorSection(input),
    riskSection(input),
    focusSection(input),
    testSection(input),
    relatedSection(input, relatedFiles),
    chainSection(callChains),
    historySection(historyMatches),
    dependencySection(input),
    architectureSection(input),
    mapSection(input),
    questionSection(input),
    confidenceSection(input),
  ];
  const sections = rawSections.filter((s): s is ContextSection => !!s).sort((a, b) => a.priority - b.priority);
  const focusSet = new Set(input.reports.map((r) => r.path));
  const repoMap = repoMapText(input.graph, focusSet, 70);
  return {
    sections,
    relatedFiles,
    callChains,
    historyMatches,
    repoMap,
    readingOrder: input.signals.readingOrder,
    focus: input.signals.reviewFocus,
    testPlan: input.signals.testPlan,
    tokenEstimate: estimatePackTokens(sections, relatedFiles, repoMap),
  };
}

/** Render a subset of the context pack as Markdown for prompts. */
export function renderContextMarkdown(pack: ContextPack, maxPriority = 6, maxChars = 9000): string {
  const parts: string[] = [];
  let used = 0;
  for (const s of pack.sections) {
    if (s.priority > maxPriority) continue;
    let body = s.body;
    const block = `#### ${s.title}\n${body}\n`;
    if (used + block.length > maxChars) {
      const room = Math.max(200, maxChars - used - 40);
      if (s.priority > 3) break;
      body = body.slice(0, room).replace(/\n[^\n]*$/, '') + '\n...(truncated)';
    }
    const rendered = `#### ${s.title}\n${body}\n`;
    parts.push(rendered);
    used += rendered.length;
  }
  return parts.join('\n').trim();
}

/** Short context summary for the reply drawer / prompt Preview: id, title and byte size. */
export function contextSectionSummary(pack: ContextPack): Array<{ id: string; title: string; priority: number; chars: number; items: number }> {
  return pack.sections.map((s) => ({ id: s.id, title: s.title, priority: s.priority, chars: s.body.length, items: s.items }));
}

/** Pick sections whose combined size fits a character budget, always keeping overview and intents. */
export function trimContextSections(pack: ContextPack, maxChars: number): ContextSection[] {
  const required = new Set(['overview', 'intents']);
  const kept: ContextSection[] = [];
  let used = 0;
  for (const s of pack.sections) {
    const cost = s.body.length + s.title.length + 8;
    if (required.has(s.id) || used + cost <= maxChars) {
      kept.push(s);
      used += cost;
    }
  }
  return kept;
}

/** Encode the context pack for terminal-friendly display (used for `summary --context`, if surfaced). */
export function contextToLines(pack: ContextPack, limit = 60): string[] {
  const lines: string[] = [];
  for (const s of pack.sections) {
    if (lines.length >= limit) break;
    lines.push(`[${s.id}] ${s.title} (${s.items} item${s.items === 1 ? '' : 's'})`);
    for (const l of s.body.split('\n').slice(0, 8)) {
      lines.push(`  ${l}`);
      if (lines.length >= limit) break;
    }
  }
  return lines;
}

/** Quick check if a cursor location falls in a changed hunk. */
export function cursorInHunk(reports: FileReport[], cursor: { path: string; line: number }): boolean {
  const r = reports.find((x) => x.path === cursor.path);
  if (!r) return false;
  return r.hunks.some((h) => cursor.line >= h.newStart - 2 && cursor.line <= h.newStart + Math.max(h.newCount, 1) + 2);
}

/** Return nearby symbols for a cursor line (used to annotate prompts). */
export function cursorScope(reports: FileReport[], cursor: { path: string; line: number }): string | undefined {
  const r = reports.find((x) => x.path === cursor.path);
  if (!r) return undefined;
  return [...r.symbols].filter((s) => s.startLine <= cursor.line && s.endLine >= cursor.line).sort((a, b) => (a.endLine - a.startLine) - (b.endLine - b.startLine))[0]?.name;
}

/** Summarise the relationship of a context pack for the debug panel. */
export function packStats(pack: ContextPack): { sections: number; tokens: number; related: number; chains: number; history: number } {
  return { sections: pack.sections.length, tokens: pack.tokenEstimate, related: pack.relatedFiles.length, chains: pack.callChains.length, history: pack.historyMatches.length };
}

/** Count how many related files actually changed too. */
export function changedRelatedCount(pack: ContextPack): number {
  return pack.relatedFiles.filter((r) => r.changed).length;
}

/** Stable rank for focus priorities. */
export function focusPriorityRank(priority: ReviewFocus['priority']): number {
  return { p0: 0, p1: 1, p2: 2, p3: 3 }[priority];
}

/** Deterministic list of the top changed symbols used for call chains. */
export function chainSymbols(chains: CallChain[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const c of chains) {
    if (!seen.has(c.symbol)) {
      seen.add(c.symbol);
      out.push(c.symbol);
    }
  }
  return out;
}

/** Compose a one-paragraph context brief for PR bodies and the Summariser. */
export function contextBrief(input: ContextInput, pack: ContextPack): string {
  const s = input.signals;
  const topFocus = s.reviewFocus[0];
  const parts: string[] = [`${s.headline}. ${countPhrase(input.reports.length, 'file')} changed (${s.summary.split(';')[0]}).`];
  if (s.breaking) parts.push(`${s.breakingItems.length} breaking contract change${s.breakingItems.length === 1 ? '' : 's'} need migration.`);
  if (topFocus) parts.push(`First review item: ${topFocus.title} in ${topFocus.path}${topFocus.line ? `:${topFocus.line}` : ''}.`);
  if (pack.historyMatches.length) parts.push(`Similar earlier checkpoint: ${pack.historyMatches[0]!.message} (${pack.historyMatches[0]!.id.slice(0, 7)}).`);
  if (s.missingTests.length) parts.push(`No tests found for ${countPhrase(s.missingTests.length, 'changed source file')}.`);
  return parts.join(' ');
}

/** List test suggestions by file for compact append to context. */
export function testsByPath(testPlan: TestSuggestion[]): Array<{ path: string; suggestions: TestSuggestion[] }> {
  const map = new Map<string, TestSuggestion[]>();
  for (const t of testPlan) {
    const list = map.get(t.path) ?? [];
    list.push(t);
    map.set(t.path, list);
  }
  return [...map.entries()].map(([path, suggestions]) => ({ path, suggestions })).sort((a, b) => a.path.localeCompare(b.path));
}
