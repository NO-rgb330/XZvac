import type { CommitInfo, FileFacts } from './types';
import { languageOf, isConfigPath, isDocsPath, isTestPath } from './symbols';

export type { FileFacts } from './types';

/**
 * Mechanical base facts for a file that has not been analysed yet (used when
 * building the prompt data; report.ts adds symbols and guards on top).
 */
export function baseFacts(path: string, kind: FileFacts['kind'], oldPath?: string): FileFacts {
  return {
    path,
    ...(oldPath ? { oldPath } : {}),
    kind,
    language: languageOf(path),
    added: 0,
    removed: 0,
    isTest: isTestPath(path),
    isDocs: isDocsPath(path),
    isConfig: isConfigPath(path),
    commentsOnly: false,
    formattingOnly: false,
    importsOnly: false,
    dependencyChanged: false,
    newExport: false,
    removedExport: false,
    signatureChanged: false,
    symbolAdded: false,
    symbolRemoved: false,
    symbolRenamed: false,
    symbolMoved: false,
    guardAdded: false,
    removedStillUsed: 0,
    names: [],
  };
}

const GUARD_PATTERNS: RegExp[] = [
  /\?\./,
  /\?\?/,
  /\btry\s*\{/,
  /\bcatch\s*(?:\(|\{)/,
  /\b(?:===|!==|==|!=)\s*(?:null|undefined)\b/,
  /\b(?:null|undefined)\s*(?:===|!==|==|!=)/,
  /\btypeof\s+[^)]*\)/,
  /\.length\s*(?:===|!==|==|!=|<=|>=|<|>)\s*\d/,
  /\bif\s*\(\s*!/,
  /<=|>=/,
];

const GUARD_EXCLUDE = /^\s*(?:\/\/|#|\*|\/\*)/;

/** Added lines that look like a guard (optional chaining, null checks, try/catch, bounds). */
export function detectGuardAdded(addedLines: string[]): boolean {
  for (const raw of addedLines) {
    const line = raw.trim();
    if (!line || GUARD_EXCLUDE.test(line)) continue;
    // Comparisons in plain prose or CSS are not guards.
    if (/[;{}()=?:]/.test(line) === false) continue;
    if (GUARD_PATTERNS.some((re) => re.test(line))) return true;
  }
  return false;
}

interface Candidate {
  type: string;
  score: number;
  reasons: string[];
}

function add(cands: Map<string, Candidate>, type: string, score: number, reason: string): void {
  if (score <= 0) return;
  let c = cands.get(type);
  if (!c) {
    c = { type, score: 0, reasons: [] };
    cands.set(type, c);
  }
  c.score += score;
  if (reason && !c.reasons.includes(reason)) c.reasons.push(reason);
}

function reasonGap(score: number): 'low' | 'medium' | 'high' {
  return score >= 1.5 ? 'high' : score >= 0.6 ? 'medium' : 'low';
}

/** Deepest common folder of the changed files (its last path segment). */
export function commonScope(paths: string[]): string | undefined {
  const dirs = paths.map((p) => p.replace(/\\/g, '/').split('/').slice(0, -1));
  if (!dirs.length) return undefined;
  let common = dirs[0]!;
  for (const d of dirs.slice(1)) {
    let i = 0;
    while (i < common.length && i < d.length && common[i] === d[i]) i++;
    common = common.slice(0, i);
  }
  const scope = common[common.length - 1];
  return scope ? scope.replace(/[^A-Za-z0-9_.-]/g, '') || undefined : undefined;
}

interface Scored {
  info: CommitInfo;
  ranked: Candidate[];
}

function scoreAll(facts: FileFacts[]): Scored {
  const cands = new Map<string, Candidate>();
  if (!facts.length) {
    add(cands, 'chore', 1, 'no changed files');
    return { info: { type: 'chore', confidence: 'low', reasons: ['no changed files'] }, ranked: [...cands.values()] };
  }
  const code = facts.filter((f) => !f.isDocs && !f.isTest && !f.isConfig);
  const anyDeps = facts.some((f) => f.dependencyChanged);
  const allDocs = facts.every((f) => f.isDocs) || facts.every((f) => f.commentsOnly);
  const allTests = facts.every((f) => f.isTest);
  const allConfig = facts.every((f) => f.isConfig);
  const allFormatting = facts.every((f) => f.formattingOnly);
  const allComments = facts.every((f) => f.commentsOnly);
  const anyNewExport = facts.some((f) => f.newExport);
  const newSourceFile = code.some((f) => f.kind === 'added');
  const guard = code.some((f) => f.guardAdded);
  const renamed = facts.some((f) => f.symbolRenamed);
  const moved = facts.some((f) => f.symbolMoved);
  const sigChanged = facts.some((f) => f.signatureChanged);
  const symbolAdded = facts.some((f) => f.symbolAdded);
  const removedUsed = facts.reduce((n, f) => n + f.removedStillUsed, 0);
  const added = facts.reduce((n, f) => n + f.added, 0);
  const removed = facts.reduce((n, f) => n + f.removed, 0);
  const similarCounts = added > 0 && removed > 0 && Math.max(added, removed) / Math.max(1, Math.min(added, removed)) <= 3;

  if (allDocs) add(cands, 'docs', 3.2, allComments ? 'only comments changed' : 'only documentation files changed');
  if (allTests) add(cands, 'test', 3.2, 'only test files changed');
  if (allFormatting) add(cands, 'style', 3.2, 'formatting only (same tokens)');
  if (allConfig) add(cands, 'chore', 3.0, anyDeps ? 'only config/dependency files changed' : 'only configuration files changed');

  if (anyNewExport) add(cands, 'feat', 2.2, 'new exported symbols');
  if (symbolAdded && !anyNewExport) add(cands, 'feat', 0.8, 'new symbols added');
  if (newSourceFile) add(cands, 'feat', 1.6, 'new source file added');
  if (guard) add(cands, 'fix', 2.0, 'added guards or boundary checks');
  if (removedUsed > 0) add(cands, 'refactor', 0.8, `removed symbols still mentioned in ${removedUsed} place${removedUsed === 1 ? '' : 's'}`);
  if (renamed || moved) add(cands, 'refactor', 2.0, renamed ? 'symbols renamed' : 'symbols moved');
  if (sigChanged && !anyNewExport) add(cands, 'refactor', 1.0, 'signatures changed');
  if (similarCounts && !anyNewExport && !guard) add(cands, 'refactor', 1.0, 'similar numbers of lines added and removed');
  if (code.length && code.every((f) => f.kind === 'deleted')) add(cands, 'refactor', 0.9, 'code removed');

  // Low baseline so every change gets a type, but real evidence outranks it.
  if (![...cands.values()].some((c) => c.score >= 1)) {
    add(cands, code.length ? 'fix' : 'chore', 0.5, code.length ? 'small code change' : 'project files changed');
  }
  const ranked = [...cands.values()].sort((a, b) => b.score - a.score || a.type.localeCompare(b.type));
  const top = ranked[0]!;
  const second = ranked[1]?.score ?? 0;
  const info: CommitInfo = {
    type: top.type,
    confidence: reasonGap(top.score - second),
    reasons: top.reasons.slice(0, 4),
  };
  return { info, ranked };
}

function relPath(path: string): string {
  return path.replace(/^\/home\/user\/?/, '').replace(/^\/+/, '') || path;
}

function topName(facts: FileFacts[]): string | undefined {
  for (const f of facts) {
    const n = f.names.find((x) => x.change === 'signature' || x.change === 'renamed' || x.change === 'added');
    if (n) return n.name;
  }
  const first = facts[0]?.names[0];
  if (first) return first.name;
  return undefined;
}

const VERBS: Record<string, string> = {
  feat: 'add',
  fix: 'fix',
  docs: 'document',
  test: 'test',
  style: 'format',
  chore: 'update',
  refactor: 'refactor',
  perf: 'optimise',
};

function buildMessage(facts: FileFacts[], scored: Scored): { subject: string; message: string; breaking: boolean } {
  const info = scored.info;
  const scope = commonScope(facts.map((f) => f.path));
  const breaking = facts.some((f) => f.removedExport);
  const baseTarget = topName(facts);
  const files = facts.map((f) => relPath(f.path));
  const target = baseTarget ?? (files.length === 1 ? (files[0]!.split('/').pop() ?? 'files') : `${files.length} files`);
  const head = `${info.type}${scope ? `(${scope})` : ''}${breaking ? '!' : ''}: `;
  let verb = VERBS[info.type] ?? 'update';
  if (info.type === 'fix' && facts.every((f) => f.isDocs)) verb = 'fix';
  let subject = `${head}${verb} ${target}`;
  if (subject.length > 72) {
    const room = Math.max(8, 72 - head.length - verb.length - 1);
    subject = `${head}${verb} ${target.slice(0, room)}`;
  }
  const bullets: string[] = [];
  const push = (line: string): void => {
    if (line && !bullets.includes(line) && bullets.length < 8) bullets.push(line);
  };
  for (const f of facts) {
    const rel = relPath(f.path);
    let wrote = false;
    for (const n of f.names) {
      const suffix = n.change === 'removed' && f.removedStillUsed > 0 ? ` (still mentioned in ${f.removedStillUsed} place${f.removedStillUsed === 1 ? '' : 's'})` : '';
      if (n.change === 'added') push(`add ${n.name} in ${rel}`);
      else if (n.change === 'removed') push(`remove ${n.name} in ${rel}${suffix}`);
      else if (n.change === 'renamed') push(`rename ${n.from ?? '?'} to ${n.name} in ${rel}`);
      else if (n.change === 'signature') push(`change ${n.name} signature in ${rel}`);
      else push(`update ${n.name} in ${rel}`);
      wrote = true;
    }
    if (!wrote) {
      if (f.kind === 'added') push(`add ${rel}`);
      else if (f.kind === 'deleted') push(`remove ${rel}`);
      else if (f.kind === 'renamed' && f.oldPath) push(`rename ${relPath(f.oldPath)} to ${rel}`);
      else if (f.formattingOnly) push(`format ${rel}`);
      else if (f.commentsOnly) push(`update comments in ${rel}`);
      else if (f.dependencyChanged) push(`update dependencies in ${rel}`);
      else push(`update ${rel}`);
    }
  }
  const lines = [subject, '', ...bullets.map((b) => `- ${b}`)];
  if (breaking) lines.push('', 'BREAKING CHANGE: an exported symbol was removed.');
  return { subject, message: lines.join('\n'), breaking };
}

export interface ClassifyResult {
  info: CommitInfo;
  subject: string;
  message: string;
  breaking: boolean;
}

/** Classify a set of changed files (one file or the whole workspace) for commit messages. */
export function classifyFiles(facts: FileFacts[]): ClassifyResult {
  const scored = scoreAll(facts);
  const scope = commonScope(facts.map((f) => f.path));
  const info: CommitInfo = { ...scored.info, ...(scope ? { scope } : {}) };
  const message = buildMessage(facts, scored);
  return { info, subject: message.subject, message: message.message, breaking: message.breaking };
}
