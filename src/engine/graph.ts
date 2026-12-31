/** Workspace graph: import edges, symbol references, cycles, layers and test coverage hints. */
import type {
  FileGraphNode,
  FrameworkHit,
  GraphStats,
  LayerKind,
  ResolvedExport,
  ResolvedImport,
  SourceModel,
  SymbolReference,
  WorkspaceGraph,
} from './model';
import {
  detectFrameworks,
  fileBaseName,
  isConfigFileName,
  isDocsFileName,
  isEntryPath,
  isGeneratedPath,
  isTestFileName,
  kebabCase,
  layerOf,
  moduleNameOf,
  packageNameFromPath,
} from './heuristics';
import {
  extractAliases,
  extractPackages,
  makeBuiltins,
  modulePathFromGoMod,
  resolveSpec,
  type ResolverOptions,
} from './imports';
import { displaySymbol } from './symbols';

export interface GraphInput {
  /** New/current models keyed by path. */
  models: Record<string, SourceModel>;
  /** Models that only exist for reference (unchanged files). */
  referenceModels?: Record<string, SourceModel>;
  /** Raw text of config files such as package.json / tsconfig.json / go.mod. */
  configTexts?: Record<string, string>;
  /** Paths that exist in the workspace (models + references). */
  existingPaths?: string[];
}

interface RawNode {
  node: FileGraphNode;
  model: SourceModel;
  rawImports: ResolvedImport[];
}

function findGoMod(configTexts: Record<string, string>): string | undefined {
  const key = Object.keys(configTexts).find((k) => k === 'go.mod' || k.endsWith('/go.mod'));
  return key ? configTexts[key] : undefined;
}

function resolveNodeImports(path: string, model: SourceModel, allPaths: string[], aliases: Record<string, string>, packages: Record<string, { manifest: string; dependencies: string[]; devDependencies: string[]; scripts: string[] }>, modulePath: string | undefined, optsByLang: Map<string, ResolverOptions>): ResolvedImport[] {
  let opts = optsByLang.get(model.language);
  if (!opts) {
    opts = { files: allPaths, aliases, builtins: makeBuiltins(model.language), packages };
    optsByLang.set(model.language, opts);
  }
  const out: ResolvedImport[] = [];
  const seen = new Set<string>();
  for (const spec of model.imports) {
    const r = resolveSpec(path, spec, model.language, opts, modulePath);
    const key = `${r.kind}:${r.target ?? r.source}:${r.line}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(r);
  }
  return out;
}

function buildExports(model: SourceModel): ResolvedExport[] {
  const out: ResolvedExport[] = [];
  const seen = new Set<string>();
  for (const e of model.exports) {
    const key = `${e.name}:${e.kind}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ name: e.name, kind: e.kind, line: e.line, typeOnly: e.typeOnly, ...(e.signature ? { signature: e.signature } : {}) });
  }
  return out;
}

function chooseLayer(path: string, model: SourceModel, node: { isTest: boolean; isDocs: boolean; isConfig: boolean }): LayerKind {
  const fromPath = layerOf(path, node.isTest, node.isDocs, node.isConfig);
  if (fromPath !== 'unknown') return fromPath;
  if (model.routes.length) return 'route';
  if (model.jsxTags.length) return 'ui';
  if (model.language === 'typescript' || model.language === 'javascript') return 'util';
  return fromPath;
}

function makeNode(path: string, model: SourceModel, imports: ResolvedImport[], isReference: boolean): FileGraphNode {
  const isTest = isTestFileName(path);
  const isDocs = isDocsFileName(path);
  const isConfig = isConfigFileName(path);
  const layer = chooseLayer(path, model, { isTest, isDocs, isConfig });
  const bytes = model.text.length;
  const loc = model.lines.length;
  const node: FileGraphNode = {
    path,
    language: model.language,
    layer,
    moduleName: moduleNameOf(path),
    imports,
    importedBy: [],
    reExports: model.exports.filter((e) => e.from).map((e) => e.from!),
    exports: buildExports(model),
    calls: model.calls.slice(0, 300),
    symbols: model.symbols,
    tests: [],
    testedBy: [],
    loc,
    bytes,
    complexity: model.complexity.score,
    isTest,
    isDocs,
    isConfig,
    isEntry: isEntryPath(path),
    isGenerated: isGeneratedPath(path),
    ...(packageNameFromPath(path) ? { packageName: packageNameFromPath(path)! } : {}),
  };
  if (isReference) node.layer = layer;
  return node;
}

/** Tarjan strongly connected components; returns only components with at least one real cycle. */
export function findCycles(nodes: Record<string, FileGraphNode>): string[][] {
  let index = 0;
  const indices = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const cycles: string[][] = [];
  const edgeOf = (p: string): string[] => {
    const node = nodes[p];
    if (!node) return [];
    return node.imports
      .filter((i) => (i.kind === 'internal' || i.kind === 'alias') && i.target && nodes[i.target])
      .map((i) => i.target!)
      .filter((t, idx, arr) => t !== p && arr.indexOf(t) === idx);
  };
  const strong = (v: string): void => {
    indices.set(v, index);
    low.set(v, index);
    index++;
    stack.push(v);
    onStack.add(v);
    for (const w of edgeOf(v)) {
      if (!indices.has(w)) {
        strong(w);
        low.set(v, Math.min(low.get(v)!, low.get(w)!));
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v)!, indices.get(w)!));
      }
    }
    if (low.get(v) === indices.get(v)) {
      const comp: string[] = [];
      for (;;) {
        const w = stack.pop();
        if (w === undefined) break;
        onStack.delete(w);
        comp.push(w);
        if (w === v) break;
      }
      if (comp.length > 1) cycles.push(comp.sort());
    }
  };
  for (const p of Object.keys(nodes).sort()) {
    if (!indices.has(p)) strong(p);
  }
  for (const c of cycles) {
    // Verify the component has a true cycle rather than a one-way chain.
    let hasBackEdge = false;
    for (const a of c) {
      const node = nodes[a];
      if (!node) continue;
      const targets = node.imports.filter((i) => (i.kind === 'internal' || i.kind === 'alias') && i.target).map((i) => i.target!);
      if (targets.includes(a)) hasBackEdge = true;
      for (const t of targets) {
        if (t !== a && c.includes(t) && c.indexOf(t) < c.indexOf(a)) hasBackEdge = true;
      }
    }
    if (!hasBackEdge) c.length = 0;
  }
  return cycles.filter((c) => c.length > 1).sort((a, b) => b.length - a.length || a[0]!.localeCompare(b[0]!));
}

const SIGNATURE_STOP = new Set([
  'const', 'let', 'var', 'function', 'class', 'interface', 'type', 'return', 'export', 'default', 'async', 'await', 'import',
  'from', 'new', 'this', 'true', 'false', 'null', 'undefined', 'string', 'number', 'boolean', 'void', 'any', 'unknown', 'never',
  'Promise', 'Array', 'Record', 'Map', 'Set', 'Object', 'Error', 'public', 'private', 'protected', 'readonly', 'static',
]);

interface SymbolScan {
  ownerPaths: Set<string>;
  declRe: RegExp;
  callRe: RegExp;
  typeRe: RegExp;
  refs: SymbolReference[];
}

function scanSymbolReferences(nodes: Record<string, FileGraphNode>, models: Record<string, SourceModel>, symbolTargets: Map<string, Array<{ path: string; name: string; kind: 'value' | 'type' }>>): Record<string, SymbolReference[]> {
  const index: Record<string, SymbolReference[]> = {};
  const sortedPaths = Object.keys(nodes).sort();
  const active = new Map<string, SymbolScan>();
  for (const [symbol, targets] of symbolTargets) {
    if (!/^[A-Za-z_$][\w$]*$/.test(symbol) || symbol.length < 3 || SIGNATURE_STOP.has(symbol)) continue;
    const esc = symbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    active.set(symbol, {
      ownerPaths: new Set(targets.map((t) => t.path)),
      declRe: new RegExp(`\\b(?:function|class|interface|type|const|let|var|def|fn|func|struct|enum|trait)\\s+${esc}\\b`),
      callRe: new RegExp(`${esc}\\s*\\(`),
      typeRe: new RegExp(`:\\s*${esc}\\b|<${esc}[,>]|\\bas\\s+${esc}\\b|implements\\s+${esc}\\b|extends\\s+${esc}\\b`),
      refs: [],
    });
  }
  // Import references first: these are strong evidence.
  for (const path of sortedPaths) {
    const node = nodes[path]!;
    const model = models[path];
    if (node.isGenerated || !model) continue;
    for (const imp of node.imports) {
      if (!imp.target) continue;
      for (const name of imp.names) {
        const scan = active.get(name);
        if (scan && scan.ownerPaths.has(imp.target) && scan.refs.length < 60) {
          scan.refs.push({ path, line: imp.line, symbol: name, context: imp.source, kind: 'import' });
        }
      }
    }
  }
  // One token pass per file instead of one regex pass per exported symbol.
  for (const path of sortedPaths) {
    const node = nodes[path]!;
    const model = models[path];
    if (node.isGenerated || !model) continue;
    const limit = Math.min(model.lines.length, node.isTest ? 3000 : 4000);
    const scanned = new Map<string, number>();
    for (let i = 0; i < limit; i++) {
      const raw = model.lines[i]!;
      if (raw.length > 3000) continue;
      const masked = model.maskedLines[i] ?? '';
      if (!masked) continue;
      const tokens = masked.match(/[\p{L}_$][\p{L}\p{N}_$]*/gu);
      if (!tokens) continue;
      const seen = new Set<string>();
      for (const word of tokens) {
        const scan = active.get(word);
        if (!scan || scan.refs.length >= 60 || seen.has(word)) continue;
        const used = scanned.get(word) ?? 0;
        if (used >= 24) continue;
        seen.add(word);
        scanned.set(word, used + 1);
        if (scan.ownerPaths.has(path) && scan.declRe.test(raw)) continue;
        const isCall = scan.callRe.test(raw);
        const isType = scan.typeRe.test(raw);
        const isExport = /^\s*export\b/.test(raw);
        scan.refs.push({
          path,
          line: i + 1,
          symbol: word,
          context: raw.trim().slice(0, 140),
          kind: node.isTest ? 'test' : isCall ? 'call' : isExport ? 'export' : isType ? 'type' : 'mention',
        });
      }
    }
  }
  for (const [symbol, scan] of active) if (scan.refs.length) index[symbol] = scan.refs;
  return index;
}

function linkTests(nodes: Record<string, FileGraphNode>, models: Record<string, SourceModel>): void {
  const testPaths = Object.keys(nodes).filter((p) => nodes[p]!.isTest).sort();
  const sourcePaths = Object.keys(nodes).filter((p) => !nodes[p]!.isTest).sort();
  for (const test of testPaths) {
    const node = nodes[test]!;
    const model = models[test];
    const covered = new Set<string>();
    for (const imp of node.imports) {
      if ((imp.kind === 'internal' || imp.kind === 'alias') && imp.target && nodes[imp.target] && !nodes[imp.target]!.isTest) {
        covered.add(imp.target);
      }
    }
    const base = fileBaseName(test, true).toLowerCase();
    if (!covered.size) {
      for (const src of sourcePaths) {
        if (nodes[src]!.isGenerated) continue;
        const mbase = fileBaseName(src, false).toLowerCase();
        if (!mbase || mbase.length < 3) continue;
        if (mbase === base || (base.length >= 4 && (base.includes(mbase) || mbase.includes(base)))) covered.add(src);
      }
    }
    // Mentions of exported names from otherwise unimported source files.
    if (model) {
      const text = model.text;
      if (covered.size < 8) {
        for (const src of sourcePaths) {
          if (covered.has(src) || covered.size >= 8) continue;
          const exports = nodes[src]!.exports;
          if (!exports.length) continue;
          const hit = exports.filter((e) => e.name.length >= 4 && !SIGNATURE_STOP.has(e.name) && new RegExp(`(?<![\\w$])${e.name}(?![\\w$])`).test(text));
          if (hit.length >= Math.min(2, exports.length)) covered.add(src);
        }
      }
    }
    for (const target of covered) {
      const tn = nodes[target];
      if (!tn) continue;
      if (!tn.tests.includes(test)) tn.tests.push(test);
      if (!node.testedBy.includes(target)) node.testedBy.push(target);
    }
    node.tests = [...new Set(node.tests)].sort();
    node.testedBy = [...new Set(node.testedBy)].sort();
  }
}

function buildSymbolTargets(nodes: Record<string, FileGraphNode>): Map<string, Array<{ path: string; name: string; kind: 'value' | 'type' }>> {
  const map = new Map<string, Array<{ path: string; name: string; kind: 'value' | 'type' }>>();
  for (const [path, node] of Object.entries(nodes)) {
    if (node.isTest || node.isGenerated) continue;
    for (const e of node.exports) {
      if (!e.name || e.name === 'default' || e.name === '*') continue;
      if (e.name.length < 3) continue;
      const list = map.get(e.name) ?? [];
      list.push({ path, name: e.name, kind: e.typeOnly ? 'type' : 'value' });
      map.set(e.name, list);
    }
  }
  return map;
}

function computeStats(nodes: Record<string, FileGraphNode>, cycles: string[][]): GraphStats {
  const languages: Record<string, number> = {};
  let edges = 0;
  let internal = 0;
  let external = 0;
  let unresolved = 0;
  let sumComplexity = 0;
  let maxComplexity = 0;
  let maxComplexityFile = '';
  let isolated = 0;
  let tests = 0;
  const paths = Object.keys(nodes).sort();
  for (const p of paths) {
    const n = nodes[p]!;
    languages[n.language] = (languages[n.language] ?? 0) + 1;
    edges += n.imports.length;
    for (const i of n.imports) {
      if (i.kind === 'internal' || i.kind === 'alias') internal++;
      else if (i.kind === 'external') external++;
      else if (i.kind === 'unresolved') unresolved++;
    }
    sumComplexity += n.complexity;
    if (n.complexity > maxComplexity) {
      maxComplexity = n.complexity;
      maxComplexityFile = p;
    }
    if (!n.importedBy.length && !n.imports.some((i) => i.kind === 'internal' || i.kind === 'alias')) isolated++;
    if (n.isTest) tests++;
  }
  return {
    files: paths.length,
    edges,
    internalEdges: internal,
    externalEdges: external,
    unresolvedEdges: unresolved,
    cycles: cycles.length,
    layers: new Set(paths.map((p) => nodes[p]!.layer)).size,
    languages,
    avgComplexity: paths.length ? Math.round((sumComplexity / paths.length) * 10) / 10 : 0,
    maxComplexity,
    maxComplexityFile,
    isolated,
    tests,
  };
}

/** Build the full workspace graph. Deterministic: every map is keyed in sorted order. */
export function buildWorkspaceGraph(input: GraphInput): WorkspaceGraph {
  const referenceModels = input.referenceModels ?? {};
  const allModels = { ...referenceModels, ...input.models };
  const paths = (input.existingPaths ?? [...Object.keys(allModels)]).filter((p) => allModels[p] || !p).slice();
  const pathSet = new Set<string>([...paths, ...Object.keys(allModels)]);
  const sortedPaths = [...pathSet].sort();
  const configTexts = input.configTexts ?? {};
  const packages = extractPackages(configTexts);
  const aliases = extractAliases(configTexts);
  const modulePath = modulePathFromGoMod(findGoMod(configTexts));

  const nodes: Record<string, FileGraphNode> = {};
  const rawById: Record<string, RawNode> = {};
  const optsByLang = new Map<string, ResolverOptions>();
  for (const p of sortedPaths) {
    const model = allModels[p];
    if (!model) continue;
    const resolved = resolveNodeImports(p, model, sortedPaths, aliases, packages, modulePath, optsByLang);
    const node = makeNode(p, model, resolved, !(p in input.models));
    nodes[p] = node;
    rawById[p] = { node, model, rawImports: resolved };
  }
  for (const p of Object.keys(nodes).sort()) {
    const node = nodes[p]!;
    for (const imp of node.imports) {
      if ((imp.kind === 'internal' || imp.kind === 'alias') && imp.target && imp.target !== p && nodes[imp.target]) {
        if (!nodes[imp.target]!.importedBy.includes(p)) nodes[imp.target]!.importedBy.push(p);
      }
    }
  }
  for (const n of Object.values(nodes)) n.importedBy.sort();

  linkTests(nodes, allModels);
  const cycles = findCycles(nodes);
  const symbolTargets = buildSymbolTargets(nodes);
  const symbolIndex = scanSymbolReferences(nodes, allModels, symbolTargets);

  const layerCounts: Record<string, number> = {};
  for (const n of Object.values(nodes)) layerCounts[n.layer] = (layerCounts[n.layer] ?? 0) + 1;
  const entryPoints = Object.keys(nodes).filter((p) => nodes[p]!.isEntry).sort();
  const externalDeps: Record<string, string[]> = {};
  for (const n of Object.values(nodes)) {
    for (const i of n.imports) {
      if (i.kind !== 'external' || !i.target) continue;
      const list = externalDeps[i.target] ?? [];
      if (!list.includes(n.path)) list.push(n.path);
      externalDeps[i.target] = list;
    }
  }
  const allText = Object.values(allModels).map((m) => m.text.slice(0, 8000)).join('\n').slice(0, 400_000);
  const frameworks: FrameworkHit[] = detectFrameworks(Object.keys(allModels), Object.entries(configTexts).filter(([p]) => p.endsWith('package.json')).map(([, t]) => t), allText);
  const orphanExports: string[] = [];
  for (const [symbol, refs] of Object.entries(symbolIndex)) {
    const targets = symbolTargets.get(symbol) ?? [];
    const externalRef = refs.some((r) => !targets.some((t) => t.path === r.path) || r.kind === 'export');
    const ownDecl = new Set(targets.map((t) => t.path));
    if (!externalRef && refs.every((r) => ownDecl.has(r.path))) orphanExports.push(symbol);
  }

  return {
    nodes,
    order: Object.keys(nodes).sort(),
    packages,
    frameworks,
    entryPoints,
    cycles,
    layerCounts,
    symbolIndex,
    externalDeps,
    orphanExports: orphanExports.sort(),
    stats: computeStats(nodes, cycles),
  };
}

/** Forward BFS: files that (transitively) import `path`. */
export function dependentsOf(graph: WorkspaceGraph, path: string, limit = 60): { direct: string[]; indirect: string[] } {
  const direct = (graph.nodes[path]?.importedBy ?? []).filter((p) => p !== path);
  const seen = new Set<string>(direct);
  const queue = direct.slice();
  const indirect: string[] = [];
  while (queue.length && seen.size < limit) {
    const cur = queue.shift()!;
    for (const d of graph.nodes[cur]?.importedBy ?? []) {
      if (d === path || seen.has(d)) continue;
      seen.add(d);
      indirect.push(d);
      queue.push(d);
      if (seen.size >= limit) break;
    }
  }
  return { direct: direct.sort(), indirect: indirect.sort() };
}

/** Files transitively reached by following imports from `path`. */
export function dependenciesOf(graph: WorkspaceGraph, path: string, limit = 40): string[] {
  const seen = new Set<string>();
  const queue = [path];
  while (queue.length && seen.size < limit) {
    const cur = queue.shift()!;
    for (const imp of graph.nodes[cur]?.imports ?? []) {
      if ((imp.kind === 'internal' || imp.kind === 'alias') && imp.target && !seen.has(imp.target) && imp.target !== path) {
        seen.add(imp.target);
        queue.push(imp.target);
      }
    }
  }
  return [...seen].sort();
}

/** Direct path from any root to the target via import edges (up to maxDepth). */
export function importPathTo(graph: WorkspaceGraph, target: string, maxDepth = 5): string[] | undefined {
  const rev = new Map<string, string>();
  const queue: Array<{ path: string; depth: number }> = [{ path: target, depth: 0 }];
  const seen = new Set<string>([target]);
  while (queue.length) {
    const cur = queue.shift()!;
    if (cur.depth >= maxDepth) continue;
    for (const importer of graph.nodes[cur.path]?.importedBy ?? []) {
      if (seen.has(importer)) continue;
      seen.add(importer);
      rev.set(importer, cur.path);
      if (graph.nodes[importer]?.isEntry || graph.nodes[importer]?.layer === 'cli') {
        const chain = [importer];
        let at = importer;
        while (rev.has(at)) {
          at = rev.get(at)!;
          chain.push(at);
        }
        return chain;
      }
      queue.push({ path: importer, depth: cur.depth + 1 });
    }
  }
  return undefined;
}

/** Deterministic reading order: entry points, changed files, their dependencies, then dependents. */
export function graphReadingOrder(graph: WorkspaceGraph, changedPaths: string[], max = 12): Array<{ path: string; why: string; minutes: number }> {
  const out: Array<{ path: string; why: string; minutes: number }> = [];
  const seen = new Set<string>();
  const add = (path: string, why: string): void => {
    if (seen.has(path) || out.length >= max) return;
    const node = graph.nodes[path];
    if (!node) return;
    seen.add(path);
    out.push({ path, why, minutes: Math.max(1, Math.round(node.loc / 80)) });
  };
  for (const p of changedPaths) add(p, graph.nodes[p]?.isTest ? 'changed test coverage' : 'start here: changed file');
  for (const p of changedPaths) {
    for (const dep of dependenciesOf(graph, p, 6)) if (!seen.has(dep)) add(dep, `imported by ${p}`);
  }
  for (const p of changedPaths) {
    const { direct } = dependentsOf(graph, p, 6);
    for (const d of direct) if (!seen.has(d)) add(d, `calls into ${p}`);
  }
  for (const p of graph.entryPoints) if (!seen.has(p)) add(p, 'entry point for context');
  return out;
}

/** Rank files by graph centrality (imports + dependents + exports + symbol refs). */
export function rankGraphNodes(graph: WorkspaceGraph): Array<{ path: string; score: number; reasons: string[] }> {
  const out: Array<{ path: string; score: number; reasons: string[] }> = [];
  for (const path of graph.order) {
    const n = graph.nodes[path]!;
    if (n.isGenerated) continue;
    let score = 0;
    const reasons: string[] = [];
    if (n.importedBy.length) {
      score += Math.min(20, n.importedBy.length * 3);
      reasons.push(`${n.importedBy.length} importer${n.importedBy.length === 1 ? '' : 's'}`);
    }
    if (n.exports.length) {
      score += Math.min(12, n.exports.length);
      reasons.push(`${n.exports.length} export${n.exports.length === 1 ? '' : 's'}`);
    }
    if (n.isEntry) {
      score += 8;
      reasons.push('entry point');
    }
    const refs = n.exports.reduce((sum, e) => sum + (graph.symbolIndex[e.name]?.length ?? 0), 0);
    if (refs) {
      score += Math.min(15, refs);
      reasons.push(`${refs} symbol reference${refs === 1 ? '' : 's'}`);
    }
    if (n.isTest) score -= 4;
    if (n.layer === 'core' || n.layer === 'engine') score += 3;
    out.push({ path, score, reasons });
  }
  return out.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
}

/** Find symbols in a file that are used outside it (candidate API surface). */
export function publicSurface(graph: WorkspaceGraph, path: string): Array<{ name: string; externalRefs: number; tests: number }> {
  const node = graph.nodes[path];
  if (!node) return [];
  const out: Array<{ name: string; externalRefs: number; tests: number }> = [];
  for (const e of node.exports) {
    const refs = graph.symbolIndex[e.name] ?? [];
    const external = refs.filter((r) => r.path !== path);
    const tests = new Set(external.filter((r) => graph.nodes[r.path]?.isTest).map((r) => r.path)).size;
    out.push({ name: e.name, externalRefs: external.length, tests });
  }
  return out.sort((a, b) => b.externalRefs - a.externalRefs || a.name.localeCompare(b.name));
}

/** Produce a compact repository map for prompts and the Summariser context. */
export function repoMapText(graph: WorkspaceGraph, focusPaths: Set<string>, maxEntries = 60): string {
  const dirs = new Map<string, string[]>();
  for (const path of graph.order) {
    const node = graph.nodes[path]!;
    const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '.';
    const label = `${focusPaths.has(path) ? '*' : ' '} ${path.split('/').pop() ?? path} (${node.language}, ${node.loc}L${node.exports.length ? `, ${node.exports.length} exp` : ''}${node.importedBy.length ? `, ${node.importedBy.length} used` : ''})`;
    const list = dirs.get(dir) ?? [];
    if (list.length < 6) list.push(label);
    dirs.set(dir, list);
  }
  const lines: string[] = [];
  let count = 0;
  for (const dir of [...dirs.keys()].sort()) {
    if (count >= maxEntries) {
      lines.push(`... (${dirs.size - lines.filter((l) => l.endsWith(':')).length} more folders)`);
      break;
    }
    lines.push(`${dir}/`);
    for (const item of dirs.get(dir)!) {
      if (count >= maxEntries) break;
      lines.push(item);
      count++;
    }
  }
  return lines.join('\n');
}

export function symbolDisplayList(model: SourceModel, limit = 12): string[] {
  return model.symbols.slice(0, limit).map((s) => `${displaySymbol(s)} (${s.kind}, L${s.startLine}-${s.endLine})`);
}

export function moduleStem(path: string): string {
  return kebabCase(fileBaseName(path, true)) || 'project';
}
