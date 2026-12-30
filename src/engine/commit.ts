/** Deterministic commit message, changelog, PR text and branch-name generation. */
import type {
  ChangeIntent,
  CommitPlan,
  CommitSignal,
  CommitValidation,
  FileInference,
  WorkspaceGraph,
  WorkspaceSignals,
} from './model';
import type { FileReport } from './types';
import {
  CONVENTIONAL_TYPES,
  INTENT_LABELS,
  WEAK_TARGETS,
  commonDir,
  countPhrase,
  fileBaseName,
  humanizeIdentifier,
  joinNatural,
  kebabCase,
  normalizeWhitespace,
  quoteList,
  splitIdentifier,
  titleCase,
  trimToLength,
  uniqueBy,
} from './heuristics';
import { hottestFile } from './signals';

export interface CommitInput {
  reports: FileReport[];
  inferences: FileInference[];
  signals: WorkspaceSignals;
  graph: WorkspaceGraph;
  history?: Array<{ id: string; message: string; at: number }>;
}

const VALID_TYPES = new Set(['feat', 'fix', 'perf', 'refactor', 'docs', 'test', 'style', 'chore', 'build', 'ci', 'revert']);
const HEADER_RE = /^(feat|fix|perf|refactor|docs|test|style|chore|build|ci|revert)(\([a-z0-9][a-z0-9._/-]{0,23}\))?!?: \S/;

function codeIntentFrom(reports: FileReport[], signals: WorkspaceSignals): ChangeIntent {
  const facts = reports.map((r) => r.facts).filter((f): f is NonNullable<typeof f> => !!f);
  if (!facts.length) return signals.primaryIntent;
  const allDocs = facts.every((f) => f.isDocs || f.commentsOnly);
  const allTests = facts.every((f) => f.isTest);
  const allFormat = facts.every((f) => f.formattingOnly);
  const allConfig = facts.every((f) => f.isConfig);
  const allDeps = facts.every((f) => f.dependencyChanged || (f.isConfig && /lock|package|requirements|go\.mod|cargo\.toml|gemfile/i.test(f.path)));
  const anySource = facts.some((f) => !f.isDocs && !f.isTest && !f.isConfig);
  if (allFormat) return 'styling';
  if (allDocs) return 'documentation';
  if (allTests) return 'testing';
  if (allDeps) return 'dependency';
  if (allConfig && !anySource) return signals.primaryIntent === 'build' ? 'build' : 'configuration';
  if (signals.primaryIntent === 'build' && !anySource) return 'build';
  return signals.primaryIntent;
}

function conventionalType(intent: ChangeIntent, signals: WorkspaceSignals, reports: FileReport[]): string {
  if (signals.breaking && (intent === 'feature' || intent === 'bugfix' || intent === 'refactor')) return CONVENTIONAL_TYPES[intent] ?? 'feat';
  const allCi = reports.length > 0 && reports.every((r) => /(^|\/)(?:\.github|\.gitlab|ci)(\/|$)/.test(r.path.replace(/\\/g, '/')));
  if (allCi) return 'ci';
  if (intent === 'cleanup' && reports.some((r) => r.facts?.isTest)) return 'test';
  return CONVENTIONAL_TYPES[intent] ?? 'chore';
}

function scopeFor(input: CommitInput, intent: ChangeIntent): string | undefined {
  const paths = input.reports.map((r) => r.path);
  const sourcePaths = input.reports.filter((r) => !r.facts?.isDocs && !r.facts?.isTest).map((r) => r.path);
  const pool = sourcePaths.length ? sourcePaths : paths;
  const dir = commonDir(pool);
  if (dir) {
    const parts = dir.split('/').filter(Boolean);
    const last = parts[parts.length - 1] ?? '';
    if (last && !['src', 'lib', 'app', 'home', 'user', 'packages', 'modules'].includes(last.toLowerCase())) return sanitizeScope(last);
  }
  if (intent === 'documentation') return 'docs';
  if (intent === 'testing') return 'tests';
  if (intent === 'dependency' || intent === 'configuration') return 'config';
  if (intent === 'build') return 'build';
  if (pool.length <= 4) return sanitizeScope(fileBaseName(pool[0] ?? ''));
  const feature = input.signals.affectedFeatures[0];
  if (feature) {
    const seg = feature.split('/')[0] ?? feature;
    const cleaned = sanitizeScope(seg);
    if (cleaned) return cleaned;
  }
  const layer = input.inferences.find((i) => i.layer !== 'unknown' && i.layer !== 'docs' && i.layer !== 'test')?.layer;
  return layer ? sanitizeScope(layer) : undefined;
}

function sanitizeScope(scope: string): string | undefined {
  const clean = scope
    .replace(/\.[^.]+$/, '')
    .replace(/[^A-Za-z0-9._/-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase()
    .slice(0, 24);
  if (!clean || /^(?:index|main|mod|lib|app)$/.test(clean) && scope === clean && scope.length <= 3) return clean || undefined;
  return clean || undefined;
}

const VERB: Record<string, string> = {
  feat: 'add',
  fix: 'fix',
  perf: 'optimise',
  refactor: 'refactor',
  docs: 'document',
  test: 'test',
  style: 'format',
  chore: 'update',
  build: 'update',
  ci: 'update',
  revert: 'revert',
};

function pickSymbolNames(input: CommitInput): string[] {
  const out: string[] = [];
  const add = (n: string | undefined): void => {
    if (!n) return;
    const clean = n.replace(/\(.*$/, '').trim();
    if (clean.length < 3 || WEAK_TARGETS.has(clean.toLowerCase())) return;
    if (!out.includes(clean)) out.push(clean);
  };
  for (const inf of input.inferences) {
    for (const c of inf.contracts) {
      if (c.kind === 'added' || c.kind === 'signature') add(c.name);
    }
  }
  for (const inf of input.inferences) {
    for (const c of inf.contracts) if (c.kind === 'removed') add(c.name);
  }
  for (const r of input.reports) for (const c of r.symbolChanges) add(c.name);
  return out;
}

function pickModules(input: CommitInput): string[] {
  const out: string[] = [];
  for (const inf of input.inferences) {
    if (inf.primaryIntent === 'documentation' || inf.primaryIntent === 'testing') continue;
    const base = fileBaseName(inf.path, true);
    const label = humanizeIdentifier(base);
    if (label && !out.includes(label) && !['index', 'main', 'mod', 'lib', 'app'].includes(label.toLowerCase())) out.push(label);
  }
  for (const inf of input.inferences) {
    const label = humanizeIdentifier(fileBaseName(inf.path, true));
    if (label && !out.includes(label) && !['index', 'main', 'mod', 'lib', 'app'].includes(label.toLowerCase())) out.push(label);
  }
  return out;
}

function pickDocsTarget(input: CommitInput): string {
  const names = input.reports.map((r) => r.path.split('/').pop() ?? r.path);
  const readme = names.find((n) => /^readme/i.test(n));
  if (readme && names.length === 1) return 'README';
  if (names.length === 1) return (readme ?? names[0]!).replace(/\.(?:md|mdx|markdown|txt|rst)$/i, '');
  const docs = [...new Set(names.map((n) => n.replace(/\.(?:md|mdx|markdown|txt|rst)$/i, '')))];
  return docs.length <= 3 ? docs.join(', ') : `${docs.length} docs`;
}

interface CandidateDraft {
  summary: string;
  target: string;
  verb: string;
  reasons: string[];
  bonus: number;
}

function candidateDrafts(input: CommitInput, type: string, intent: ChangeIntent): CandidateDraft[] {
  const out: CandidateDraft[] = [];
  const symbols = pickSymbolNames(input);
  const modules = pickModules(input);
  const hot = hottestFile(input.reports, input.inferences);
  const hotName = hot ? humanizeIdentifier(fileBaseName(hot, true)) : undefined;
  const mainReason = input.signals.intents[0]?.reasons[0] ?? '';
  const add = (verb: string, target: string, bonus: number, reason: string): void => {
    const clean = normalizeWhitespace(target).replace(/^the\s+/i, '');
    if (!clean) return;
    const summary = `${verb} ${clean}`;
    if (out.some((c) => c.summary === summary)) return;
    out.push({ summary, target: clean, verb, reasons: [reason], bonus });
  };
  if (intent === 'documentation') {
    const target = pickDocsTarget(input);
    add('document', target, 3, 'documentation files changed');
    if (target !== 'README') add('update', `${target} docs`, 1.5, 'docs page changed');
    add('update', 'documentation', 0.2, 'fallback documentation wording');
  } else if (intent === 'testing') {
    const mods = [...new Set(input.inferences.map((i) => humanizeIdentifier(fileBaseName(i.path, true))))].filter(Boolean);
    if (mods.length) add('test', mods.slice(0, 2).join(' and '), 3, 'test files changed');
    add('add', 'tests for the changed behaviour', 0.8, 'test-only change');
    add('expand', 'test coverage', 0.4, 'test-only change');
  } else if (intent === 'styling') {
    const anyCss = input.reports.some((r) => /\.(?:css|scss|sass|less|styl|pcss)$/i.test(r.path));
    if (anyCss) {
      const mods = modules.slice(0, 2);
      if (mods.length) add('style', mods.join(' and '), 2.4, 'stylesheet changed');
      add('update', 'styles', 1.6, 'stylesheet changed');
    } else {
      add('format', modules.slice(0, 2).join(' and ') || 'code', 3, 'formatting-only change');
      add('format', 'files', 0.8, 'formatting-only change');
    }
  } else if (intent === 'performance') {
    const targets = symbols.length ? symbols.slice(0, 2) : modules.slice(0, 2);
    for (const t of targets) add('optimise', humanizeIdentifier(t), 2.4, mainReason || 'performance signals in the diff');
    if (hotName) add('speed up', hotName, 2, 'largest/highest-risk perf change');
    add('reduce', 'unnecessary work', 0.5, 'performance signals in the diff');
  } else if (intent === 'security' || intent === 'hardening') {
    const targets = symbols.length ? symbols.slice(0, 2) : modules.slice(0, 2);
    for (const t of targets) add('harden', humanizeIdentifier(t), 2.2, mainReason || 'validation or security changes');
    if (hotName) add('validate', hotName, 1.8, 'input handling changed');
    add('tighten', 'input validation', 1.2, 'security signals in the diff');
  } else if (intent === 'refactor') {
    const renamed = input.reports.flatMap((r) => r.symbolChanges.filter((c) => c.kind === 'renamed'));
    if (renamed.length) {
      const r = renamed[0]!;
      add('rename', `${r.from ?? 'symbol'} to ${r.name}`, 3.4, 'symbol renamed');
      add('move', `${humanizeIdentifier(r.name)} into its own module`, 1.2, 'symbol moved');
    }
    const removed = input.reports.flatMap((r) => r.symbolChanges.filter((c) => c.kind === 'removed'));
    const addedNames = symbols.filter((s) => !removed.some((r) => r.name === s));
    if (removed.length && addedNames.length) add('replace', `${humanizeIdentifier(removed[0]!.name)} with ${humanizeIdentifier(addedNames[0]!)}`, 3, 'symbols replaced');
    const mods = modules.slice(0, 2);
    if (mods.length) add('refactor', mods.join(' and '), 2.6, mainReason || 'structural change');
    add('simplify', 'shared logic', 1.0, 'structural change');
  } else if (intent === 'dependency') {
    const deps = input.signals.dependencyChanges;
    const added = deps.flatMap((d) => d.added);
    const removed = deps.flatMap((d) => d.removed);
    if (added.length) add('add', added.slice(0, 2).join(' and '), 2.2, 'new dependencies added');
    if (removed.length) add('remove', removed.slice(0, 2).join(' and '), 2.2, 'dependencies removed');
    if (deps.some((d) => d.changed.length)) add('bump', deps.flatMap((d) => d.changed).slice(0, 2).map((c) => c.split(' ')[0]!).join(' and '), 2.4, 'dependency versions changed');
    add('update', 'dependencies', 1.4, 'dependency manifest changed');
  } else if (intent === 'configuration' || intent === 'build') {
    const mods = modules.slice(0, 2);
    if (mods.length) add('update', `${mods.join(' and ')} config`, 2.2, mainReason || 'configuration changed');
    if (intent === 'configuration') add('configure', modules.slice(0, 2).join(' and ') || 'project settings', 1.8, 'configuration files changed');
    add('update', intent === 'build' ? 'build configuration' : 'project configuration', 1.0, 'configuration changed');
  } else if (intent === 'cleanup') {
    const removed = input.reports.flatMap((r) => r.symbolChanges.filter((c) => c.kind === 'removed').map((c) => c.name));
    if (removed.length) add('remove', humanizeIdentifier(removed[0]!), 3, 'symbol removed');
    if (input.reports.some((r) => r.kind === 'deleted')) add('remove', modules.slice(0, 2).join(' and ') || 'unused files', 2.4, 'files deleted');
    add('remove', 'dead code', 1.0, 'cleanup signals');
  } else if (intent === 'feature') {
    const ex = symbols.slice(0, 3);
    for (const s of ex) add('add', humanizeIdentifier(s), 3.2 + (input.inferences.some((i) => i.contracts.some((c) => c.kind === 'added' && c.name === s)) ? 0.6 : 0), 'new exported symbol');
    const routes = input.inferences.flatMap((i) => i.newRoutes);
    if (routes.length) add('add', `${routes[0]!.method === 'ANY' ? '' : `${routes[0]!.method} `}${routes[0]!.path} endpoint`.trim(), 2.8, 'new route');
    if (ex.length >= 2) add('add', `${ex.slice(0, 2).map((s) => humanizeIdentifier(s)).join(' and ')}`, 2.4, 'several new symbols');
    const mods = modules.slice(0, 2);
    if (mods.length) add('add', mods.join(' and ') + ' support', 2.0, 'new source file or capabilit' + (mods.length === 1 ? 'y' : 'ies'));
    if (input.reports.some((r) => r.kind === 'added' && !r.facts?.isTest && !r.facts?.isDocs)) add('add', modules[0] ?? 'new module', 1.8, 'new source file');
    add('add', 'new capability', 0.3, 'feature signals');
  } else if (intent === 'bugfix') {
    const guardTargets = symbols.slice(0, 2);
    if (guardTargets.length) add('fix', humanizeIdentifier(guardTargets[0]!), 2.8, mainReason || 'guard added');
    if (hotName) add('fix', `${hotName} edge cases`, 2.2, 'guards or boundary checks added');
    const terms = input.signals.keywords.filter((k) => /null|undefined|empty|missing|invalid|error|edge|boundary|race|leak|crash|overflow|fallback|retry/i.test(k));
    if (terms.length) add('handle', `${terms[0]} in ${modules[0] ?? 'the changed path'}`, 2.0, 'boundary handling changed');
    if (modules.length) add('fix', `${modules[0]} handling`, 1.5, 'code path corrected');
    add('fix', 'incorrect behaviour in the changed code', 0.4, 'fallback bugfix wording');
  } else {
    const mods = modules.slice(0, 2);
    if (mods.length) add('update', mods.join(' and '), 1.6, 'files changed');
    add('update', 'changed files', 0.4, 'fallback wording');
  }
  for (const c of out) {
    if (WEAK_TARGETS.has(c.target.toLowerCase())) c.bonus -= 2;
    if (/\.(?:ts|tsx|js|jsx|py|rb|go|rs|c|cpp|h)$/i.test(c.target)) c.bonus -= 0.6;
  }
  return out;
}

function scoreCandidate(draft: CandidateDraft, headers: Array<{ prefix: string; suffix: string }>, input: CommitInput): number {
  const best = headers[0]!;
  const subject = draft.summary;
  let score = draft.bonus + 1;
  const total = best.prefix.length + subject.length + best.suffix.length;
  if (total <= 50) score += 2.2;
  else if (total <= 60) score += 1.8;
  else if (total <= 72) score += 0.8;
  else if (total <= 80) score -= 1.6;
  else score -= 3.5;
  if (subject.length >= 12) score += 0.8;
  if (subject.length < 8) score -= 1;
  if (WEAK_TARGETS.has(draft.target.toLowerCase())) score -= 2.5;
  if (/\b(?:stuff|things|misc|various|some)\b/i.test(subject)) score -= 2;
  const lower = subject.toLowerCase();
  if (lower.startsWith(`${draft.verb} ${draft.verb} `)) score -= 1;
  if (/^(?:feat|fix|chore|docs|add|update|fix)\b/.test(lower) === false) score += 0.2;
  if (/\s{2,}/.test(subject)) score -= 1;
  if (/[.!?]$/.test(subject)) score -= 0.8;
  if (/[,;:]/.test(subject) && subject.length > 50) score -= 0.3;
  const ascii = /^[\x20-\x7e]+$/.test(subject);
  if (!ascii) score -= 0.8;
  const contextWords = (input.signals.keywords ?? []).filter((k) => lower.includes(k)).length;
  score += Math.min(1.2, contextWords * 0.3);
  void total;
  return Math.round(score * 100) / 100;
}

function wrapBodyLine(text: string, width = 100): string[] {
  const words = normalizeWhitespace(text).split(' ');
  const out: string[] = [];
  let cur = '';
  for (const w of words) {
    if (!cur) cur = w;
    else if (cur.length + 1 + w.length <= width) cur += ' ' + w;
    else {
      out.push(cur);
      cur = w;
    }
  }
  if (cur) out.push(cur);
  return out;
}

function bodyBullets(input: CommitInput, intent: ChangeIntent): string[] {
  const bullets: string[] = [];
  const push = (line: string): void => {
    const clean = normalizeWhitespace(line).replace(/\.$/, '');
    if (!clean || bullets.includes(clean) || bullets.length >= 9) return;
    bullets.push(clean);
  };
  const sorted = [...input.inferences].sort((a, b) => {
    const ra = input.reports.find((r) => r.path === a.path)?.risk ?? 0;
    const rb = input.reports.find((r) => r.path === b.path)?.risk ?? 0;
    return rb - ra || a.path.localeCompare(b.path);
  });
  const known = new Set<string>();
  for (const inf of sorted) {
    const report = input.reports.find((r) => r.path === inf.path);
    const top = inf.intents[0];
    const prefix = inf.path;
    const contract = inf.contracts.find((c) => c.kind === 'added' || c.kind === 'signature' || c.kind === 'removed');
    if (contract) {
      const key = `${contract.kind}:${contract.name}`;
      if (!known.has(key)) {
        known.add(key);
        push(`${contract.detail} in ${prefix}`);
      }
    }
    if (inf.behavior.length) {
      const b = inf.behavior.find((x) => x.category !== 'data-shape') ?? inf.behavior[0]!;
      const key = `beh:${b.category}:${b.detail}`;
      if (!known.has(key)) {
        known.add(key);
        push(`${b.detail}${b.lines[0] ? ` (${prefix}:${b.lines[0]})` : ` in ${prefix}`}`);
      }
    }
    if (!contract && report && report.symbolChanges.length === 0) {
      if (report.facts?.dependencyChanged) {
        const deps = input.signals.dependencyChanges.filter((d) => d.manifest === report.path);
        for (const d of deps) {
          if (d.added.length) push(`add ${d.added.join(', ')} in ${d.manifest}`);
          if (d.removed.length) push(`remove ${d.removed.join(', ')} from ${d.manifest}`);
          if (d.changed.length) push(`update ${d.changed.slice(0, 3).join(', ')} in ${d.manifest}`);
        }
      } else if (report.facts?.formattingOnly) push(`format ${prefix} without behaviour changes`);
      else if (report.facts?.commentsOnly) push(`update comments in ${prefix}`);
      else if (report.kind === 'added') push(`add ${prefix}`);
      else if (report.kind === 'deleted') push(`remove ${prefix}`);
      else if (report.kind === 'renamed' && report.oldPath) push(`rename ${report.oldPath} to ${prefix}`);
      else if (report.facts?.isDocs) push(`update ${prefix}${top ? ` (${top.reasons[0] ?? ''})`.replace(/ \(\)$/, '') : ''}`);
      else if (report.facts?.isTest) push(`update tests in ${prefix}`);
      else if (report.tooLarge || report.binary) push(`update ${prefix} (${report.binary ? 'binary' : 'large file, not line-diffed'})`);
    }
    if (bullets.length >= 9) break;
  }
  // Intent-level fallback bullets when files have no specific detail.
  if (bullets.length === 0) {
    const top = input.signals.intents[0];
    if (top) push(`${INTENT_LABELS[top.intent] ?? top.intent} change: ${top.reasons.slice(0, 2).join('; ') || 'files updated'}`);
  }
  if (input.signals.missingTests.length && bullets.length < 9) {
    push(`tests not found for ${quoteList(input.signals.missingTests.map((p) => p.split('/').pop() ?? p), 3)}`);
  }
  if (input.signals.breaking && bullets.length < 9) push('breaking change: see footer for migration notes');
  return bullets.slice(0, 9);
}

function footerLines(input: CommitInput): string[] {
  const out: string[] = [];
  const breaking = input.signals.breakingItems;
  if (input.signals.breaking) {
    const names = uniqueBy(breaking, (b) => `${b.kind}:${b.name}`).slice(0, 4).map((b) => `${b.name} (${b.kind}${b.path ? `, ${b.path}` : ''})`);
    const detail = breaking[0]?.detail ?? 'exported API changed';
    out.push(`BREAKING CHANGE: ${detail}${names.length ? ` [${names.join('; ')}]` : ''}`);
  }
  for (const dep of input.signals.dependencyChanges) {
    if (dep.added.length || dep.removed.length) {
      out.push(`Dependencies: ${dep.manifest} (${dep.kind})${dep.added.length ? ` +${dep.added.join(', +')}` : ''}${dep.removed.length ? ` -${dep.removed.join(', -')}` : ''}`);
      break;
    }
  }
  for (const note of input.signals.migrationNotes.slice(0, 2)) out.push(`Migration: ${note}`);
  return out.map((l) => trimToLength(l, 110));
}

function validateMessage(subject: string, type: string, scope: string | undefined, body: string[], footer: string[]): CommitValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  const header = `${type}${scope ? `(${scope})` : ''}${subject.endsWith('!') ? '' : ''}: ${subject}`;
  const fullHeader = header;
  const subjectLength = subject.length;
  if (!VALID_TYPES.has(type)) errors.push(`unknown Conventional Commit type "${type}"`);
  if (!HEADER_RE.test(fullHeader)) errors.push('header does not match "type(scope): summary"');
  if (fullHeader.length > 72) errors.push(`header is ${fullHeader.length} characters (limit 72)`);
  else if (fullHeader.length > 60) warnings.push(`header is ${fullHeader.length} characters (best under 60)`);
  if (subject && /[.!?]$/.test(subject)) warnings.push('subject ends with punctuation');
  if (subject && /^[A-Z]/.test(subject)) warnings.push('subject starts with a capital letter; imperative lowercase is conventional');
  if (subject && /\b(?:stuff|things|misc|various|some)\b/i.test(subject)) warnings.push('subject contains a vague word');
  if (scope && (scope.length > 24 || !/^[a-z0-9._/-]+$/.test(scope))) warnings.push('scope should be short lowercase text');
  if (subject.length < 8) warnings.push('subject is very short');
  if (/\s{2,}/.test(subject)) warnings.push('subject has repeated spaces');
  if (/^(feat|fix|chore|docs|test|refactor|perf|style|build|ci)(\([^)]*\))?: (feat|fix|chore|docs|test|refactor|perf|style|build|ci)\b/.test(fullHeader)) warnings.push('subject repeats the type word');
  for (const line of [...body, ...footer]) if (line.length > 110) warnings.push('body line exceeds 110 characters');
  const hasBody = body.length > 0;
  const hasFooter = footer.length > 0;
  return { ok: errors.length === 0, errors, warnings, headerLength: fullHeader.length, subjectLength, hasBody, hasFooter };
}

function buildChangelog(input: CommitInput, subject: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (line: string): void => {
    const clean = normalizeWhitespace(line).replace(/\.$/, '');
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    out.push(clean);
  };
  for (const inf of input.inferences) {
    for (const c of inf.contracts) {
      if (c.kind === 'added') {
        const kind = c.name === 'default' ? 'module' : 'export';
        add(`New ${kind} \`${c.name}\` in \`${inf.path}\``);
      } else if (c.kind === 'removed') add(`Removed \`${c.name}\` from \`${inf.path}\``);
      else if (c.kind === 'signature') add(`Changed the signature of \`${c.name}\` in \`${inf.path}\``);
      else if (c.kind === 'type' || c.kind === 'visibility') add(`Changed how \`${c.name}\` is exported from \`${inf.path}\``);
    }
    for (const r of inf.newRoutes) add(`New route \`${r.method} ${r.path}\` in \`${inf.path}\``);
    for (const r of inf.removedRoutes) add(`Removed route \`${r.method} ${r.path}\` from \`${inf.path}\``);
    for (const b of inf.behavior) {
      if (b.category === 'error-handling' && b.direction === 'added') add(`More robust error handling in \`${inf.path}\``);
      if (b.category === 'performance' && b.direction === 'added') add(`Faster path in \`${inf.path}\` (${b.detail})`);
      if (b.category === 'accessibility' && b.direction === 'added') add(`Accessibility improvement in \`${inf.path}\``);
      if (b.category === 'security' && b.direction === 'added') add(`Hardened input handling in \`${inf.path}\``);
    }
    if (inf.primaryIntent === 'documentation') add(`Documentation updated in \`${inf.path}\``);
    if (inf.primaryIntent === 'testing') add(`Tests updated in \`${inf.path}\``);
    if (inf.primaryIntent === 'bugfix' && inf.behavior.some((b) => b.category === 'error-handling' || b.category === 'validation')) add(`Fixed edge-case handling in \`${inf.path}\``);
  }
  for (const dep of input.signals.dependencyChanges) {
    if (dep.added.length) add(`Added dependencies: ${dep.added.join(', ')}`);
    if (dep.removed.length) add(`Removed dependencies: ${dep.removed.join(', ')}`);
    if (dep.changed.length) add(`Updated dependencies: ${dep.changed.slice(0, 4).join(', ')}${dep.changed.length > 4 ? ', ...' : ''}`);
  }
  if (!out.length && subject) add(subject);
  return out.slice(0, 12);
}

function buildPr(input: CommitInput, subject: string): { title: string; body: string } {
  const s = input.signals;
  const title = subject.length > 80 ? trimToLength(subject, 78) : subject;
  const lines: string[] = [];
  lines.push('## Summary');
  lines.push(`- ${s.headline}`);
  lines.push(`- ${countPhrase(input.reports.length, 'file')} changed (+${input.reports.reduce((n, r) => n + r.added, 0)} -${input.reports.reduce((n, r) => n + r.removed, 0)}), intent: ${INTENT_LABELS[s.primaryIntent] ?? s.primaryIntent} (${s.confidence} confidence).`);
  const highlights = input.inferences.slice(0, 4).map((i) => `- \`${i.path}\`: ${i.summary}`);
  if (highlights.length) {
    lines.push('', '## What changed');
    lines.push(...highlights);
  }
  const breaking = s.breakingItems;
  if (breaking.length) {
    lines.push('', '## Breaking changes');
    for (const c of breaking.slice(0, 6)) lines.push(`- \`${c.name}\` (${c.kind}) in \`${c.path}\`: ${c.detail}`);
    for (const m of s.migrationNotes.slice(0, 4)) lines.push(`- Migration: ${m}`);
  }
  if (s.riskFactors.length) {
    lines.push('', '## Risks');
    for (const r of s.riskFactors.slice(0, 5)) lines.push(`- ${r.label} (weight ${r.weight.toFixed(1)}): ${r.detail}`);
  }
  if (s.testPlan.length) {
    lines.push('', '## Test plan');
    for (const t of s.testPlan.slice(0, 6)) lines.push(`- [ ] ${t.title} — given ${t.given}, when ${t.when}, then ${t.then}`);
  }
  if (s.missingTests.length) lines.push(`- [ ] Add tests for: ${s.missingTests.slice(0, 5).join(', ')}`);
  if (s.openQuestions.length) {
    lines.push('', '## Open questions');
    for (const q of s.openQuestions.slice(0, 4)) lines.push(`- ${q}`);
  }
  lines.push('', '## Review notes');
  for (const f of s.reviewFocus.slice(0, 5)) lines.push(`- [${f.priority.toUpperCase()}] \`${f.path}${f.line ? `:${f.line}` : ''}\` ${f.title}`);
  return { title, body: lines.join('\n') };
}

function branchNameFor(type: string, scope: string | undefined, subject: string): string {
  const verbPhrase = subject.replace(/^(?:add|fix|update|remove|refactor|document|test|format|optimise|optimize|harden|replace|rename|move|simplify|configure|bump|handle|validate|speed up|style|expand)\s+/i, '');
  const slug = kebabCase(verbPhrase || subject).split('-').filter(Boolean).slice(0, 6).join('-') || 'change';
  const prefix = type === 'feat' ? 'feature' : type === 'fix' ? 'fix' : type === 'docs' ? 'docs' : type === 'perf' ? 'perf' : type === 'test' ? 'test' : type === 'refactor' ? 'refactor' : 'chore';
  const sc = scope ? `${scope.replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '')}-` : '';
  return `${prefix}/${sc}${slug}`.slice(0, 60).replace(/-+$/, '');
}

function releaseNoteFor(signals: WorkspaceSignals, changelog: string[]): string {
  const heading = signals.breaking ? 'Breaking release' : signals.primaryIntent === 'bugfix' ? 'Bug fixes' : signals.primaryIntent === 'feature' ? 'New features' : 'Maintenance';
  const lines = [heading];
  for (const l of changelog.slice(0, 5)) lines.push(`- ${l}`);
  if (signals.breaking) lines.push('- See BREAKING CHANGE notes in the commit message before upgrading.');
  return lines.join('\n');
}

/** Build the full commit plan from workspace analysis. */
export function buildCommitPlan(input: CommitInput): CommitPlan {
  const intent = codeIntentFrom(input.reports, input.signals);
  const type = conventionalType(intent, input.signals, input.reports);
  const scope = scopeFor(input, intent);
  const breaking = input.signals.breaking || input.reports.some((r) => r.facts?.removedExport);
  const drafts = candidateDrafts(input, type, intent);
  const headers = [{ prefix: `${type}${scope ? `(${scope})` : ''}${breaking ? '!' : ''}: `, suffix: '' }];
  const scored = drafts
    .map((d) => ({ ...d, score: scoreCandidate(d, headers, input) }))
    .sort((a, b) => b.score - a.score || a.summary.localeCompare(b.summary));
  const chosen = scored[0] ?? { summary: `update ${input.reports.length === 1 ? (input.reports[0]?.path.split('/').pop() ?? 'file') : 'project files'}`, target: 'files', verb: 'update', reasons: ['fallback'], bonus: 0, score: 0 };
  let subject = chosen.summary;
  const prefix = headers[0]!.prefix;
  if (prefix.length + subject.length > 72) {
    const room = Math.max(10, 72 - prefix.length);
    subject = trimToLength(subject, room).replace(/\.\.\.$/, '').replace(/[,;:\-]+$/, '');
  }
  subject = normalizeWhitespace(subject);
  const header = `${prefix}${subject}`;
  const bullets = bodyBullets(input, intent);
  const body = bullets.flatMap((b) => wrapBodyLine(`- ${b}`, 100));
  const footer = footerLines(input).flatMap((f) => wrapBodyLine(f, 100));
  const lines = [header, '', ...body, ...(footer.length ? ['', ...footer] : [])];
  const message = lines.join('\n').trim() + '\n';
  const validation = validateMessage(subject, type, scope, body, footer);
  const alternatives = scored.slice(1, 5).map((c) => {
    let alt = c.summary;
    if (prefix.length + alt.length > 72) alt = trimToLength(alt, Math.max(10, 72 - prefix.length)).replace(/\.\.\.$/, '').replace(/[,;:\-]+$/, '');
    return { subject: `${prefix}${alt}`, why: c.reasons[0] ?? 'alternative wording', score: c.score };
  });
  const changelog = buildChangelog(input, subject);
  const pr = buildPr(input, subject);
  const stats = {
    files: input.reports.length,
    added: input.reports.reduce((n, r) => n + r.added, 0),
    removed: input.reports.reduce((n, r) => n + r.removed, 0),
    tests: input.reports.filter((r) => r.facts?.isTest).length,
    docs: input.reports.filter((r) => r.facts?.isDocs).length,
  };
  return {
    type,
    ...(scope ? { scope } : {}),
    breaking,
    subject,
    header,
    body,
    footer,
    message,
    confidence: input.signals.confidence,
    reasons: [...new Set([...chosen.reasons, ...(input.signals.intents[0]?.reasons ?? []).slice(0, 2)])].slice(0, 5),
    alternatives,
    stats,
    changelog,
    prTitle: pr.title,
    prBody: pr.body,
    branchName: branchNameFor(type, scope, subject),
    releaseNote: releaseNoteFor(input.signals, changelog),
    validation,
    intents: input.signals.intents.slice(0, 5).map((i) => i.intent),
  };
}

/** Convert a commit plan into alternative CommitSignal entries (for UIs that let the user pick). */
export function commitSignals(plan: CommitPlan): CommitSignal[] {
  const out: CommitSignal[] = [
    {
      type: plan.type, ...(plan.scope ? { scope: plan.scope } : {}), target: plan.subject, verb: plan.subject.split(' ')[0] ?? '', summary: plan.subject,
      bodyBullets: plan.body.map((b) => b.replace(/^- /, '')), breaking: plan.breaking, breakingNotes: plan.footer.filter((f) => f.startsWith('BREAKING')),
      migration: plan.footer.filter((f) => f.startsWith('Migration:')), reasons: plan.reasons, confidence: plan.confidence, score: 100,
    },
    ...plan.alternatives.map((a, i) => ({
      type: plan.type, ...(plan.scope ? { scope: plan.scope } : {}), target: a.subject.replace(/^[^:]+:\s*/, ''), verb: '', summary: a.subject,
      bodyBullets: [], breaking: plan.breaking, breakingNotes: [], migration: [], reasons: [a.why], confidence: plan.confidence, score: Math.max(0, 95 - i * 7),
    })),
  ];
  return out;
}

/** Validate any hand-written commit message against the same rules. */
export function validateCommitMessage(message: string): CommitValidation {
  const lines = message.replace(/\r\n?/g, '\n').split('\n');
  const header = lines[0] ?? '';
  const m = /^([a-z]+)(?:\(([^)]*)\))?(!)?: (.*)$/.exec(header);
  const type = m?.[1] ?? '';
  const scope = m?.[2];
  const subject = m?.[4] ?? header;
  const rest = lines.slice(1);
  const blank = rest[0] === '' ? 1 : 0;
  const footerStart = rest.findIndex((l) => /^(?:BREAKING CHANGE|Refs|Closes|Fixes|Migration|Dependencies):/.test(l));
  const bodyLines = rest.slice(blank, footerStart >= 0 ? footerStart : rest.length).filter((l, i) => !(blank && i === 0));
  const footerLinesRaw = footerStart >= 0 ? rest.slice(footerStart) : [];
  const errors: string[] = [];
  if (lines.length > 1 && rest[0] !== '') errors.push('second line must be blank');
  if (m && !m[3] && /^[A-Z]/.test(subject)) errors.push('subject should start lowercase');
  const base = validateMessage(subject, type, scope, bodyLines, footerLinesRaw);
  return { ...base, ok: base.errors.length === 0 && errors.length === 0, errors: [...errors, ...base.errors] };
}

/** Parse a Conventional Commit message into type/scope/breaking/subject for display. */
export function parseCommitMessage(message: string): { type: string; scope?: string; breaking: boolean; subject: string; body: string[]; footer: string[] } | undefined {
  const lines = message.replace(/\r\n?/g, '\n').split('\n');
  const header = lines[0] ?? '';
  const m = /^([a-z]+)(?:\(([^)]*)\))?(!)?: (.*)$/.exec(header);
  if (!m) return undefined;
  const rest = lines.slice(2);
  const footerAt = rest.findIndex((l) => /^(?:BREAKING CHANGE|Migration|Dependencies):/.test(l));
  return {
    type: m[1]!,
    ...(m[2] ? { scope: m[2] } : {}),
    breaking: !!m[3],
    subject: m[4]!,
    body: (footerAt >= 0 ? rest.slice(0, footerAt) : rest).filter((l) => l.trim().length > 0),
    footer: footerAt >= 0 ? rest.slice(footerAt).filter(Boolean) : [],
  };
}

/** Subject suggestions for the UI: the chosen subject plus scored alternatives. */
export function subjectSuggestions(plan: CommitPlan, limit = 5): Array<{ subject: string; score: number; why: string }> {
  return [{ subject: plan.subject, score: 100, why: plan.reasons[0] ?? 'best match' }, ...plan.alternatives.map((a) => ({ subject: a.subject, score: a.score, why: a.why }))].slice(0, limit);
}

/** Explain the commit type choice with evidence lines. */
export function explainCommitPlan(plan: CommitPlan): string[] {
  const out: string[] = [];
  out.push(`${plan.type}${plan.scope ? `(${plan.scope})` : ''}${plan.breaking ? '!' : ''}: ${plan.subject}`);
  out.push(`confidence: ${plan.confidence}${plan.intents.length ? `; intents: ${plan.intents.map((i) => INTENT_LABELS[i] ?? i).join(' > ')}` : ''}`);
  for (const r of plan.reasons) out.push(`why: ${r}`);
  if (plan.alternatives.length) {
    out.push('alternatives:');
    for (const a of plan.alternatives.slice(0, 3)) out.push(`  ${a.subject} (score ${a.score.toFixed(1)})`);
  }
  if (plan.validation.warnings.length) out.push(`warnings: ${plan.validation.warnings.join('; ')}`);
  if (plan.validation.errors.length) out.push(`errors: ${plan.validation.errors.join('; ')}`);
  return out;
}

/** Compact one-liner for terminal tables. */
export function commitPlanLine(plan: CommitPlan): string {
  return `${plan.header} [${plan.confidence}, ${plan.stats.files} file${plan.stats.files === 1 ? '' : 's'}]`;
}

/** Suggested next steps derived from the plan's risk and missing coverage. */
export function commitNextSteps(plan: CommitPlan, missingTests: string[], hasBreaking: boolean): string[] {
  const out: string[] = [];
  if (hasBreaking) out.push('update callers for the breaking API before merging');
  if (missingTests.length) out.push(`add tests for ${missingTests.slice(0, 3).map((p) => p.split('/').pop() ?? p).join(', ')}`);
  if (plan.validation.warnings.length) out.push(`tighten message: ${plan.validation.warnings[0]}`);
  if (!out.length) out.push('checkpoint is ready to save');
  return out;
}

/** Short branch slug when no type is known. */
export function safeBranchSlug(text: string, max = 40): string {
  return kebabCase(text).slice(0, max).replace(/-+$/, '') || 'change';
}

/** Format a list of alternative subjects with scores for plain text output. */
export function alternativesList(plan: CommitPlan): string[] {
  return plan.alternatives.map((a, i) => `${i + 1}. ${a.subject} (${a.score.toFixed(1)}) - ${a.why}`);
}

/** Human title for a commit plan (used in tab headings). */
export function commitTitle(plan: CommitPlan): string {
  if (plan.stats.files === 0) return 'No changed files';
  const label = titleCase(plan.subject.split(' ').slice(0, 6).join(' '));
  return `${label}${plan.subject.split(' ').length > 6 ? '...' : ''}`;
}

/** Full multiple-paragraph release note body. */
export function releaseNotes(plan: CommitPlan, headline: string): string {
  const lines: string[] = [headline, ''];
  if (plan.changelog.length) {
    lines.push('### Changes');
    for (const c of plan.changelog) lines.push(`- ${c}`);
  }
  if (plan.breaking) {
    lines.push('', '### Breaking changes');
    for (const f of plan.footer.filter((x) => x.startsWith('BREAKING CHANGE:'))) lines.push(`- ${f.replace(/^BREAKING CHANGE:\s*/, '')}`);
  }
  if (plan.footer.some((f) => f.startsWith('Migration:'))) {
    lines.push('', '### Migration');
    for (const f of plan.footer.filter((x) => x.startsWith('Migration:'))) lines.push(`- ${f.replace(/^Migration:\s*/, '')}`);
  }
  return lines.join('\n');
}

/** Determine if an existing previous commit message overlaps enough to reuse its wording. */
export function findSimilarCommit(plan: CommitPlan, history: Array<{ id: string; message: string; at: number }>): { id: string; message: string } | undefined {
  const words = new Set(splitIdentifier(`${plan.subject} ${plan.type}`).filter((w) => w.length >= 3));
  let best: { id: string; message: string; overlap: number } | undefined;
  for (const h of history.slice(-30)) {
    const hw = new Set(splitIdentifier(h.message).filter((w) => w.length >= 3));
    let common = 0;
    for (const w of words) if (hw.has(w)) common++;
    const overlap = common / Math.max(1, words.size);
    if (overlap >= 0.5 && (!best || overlap > best.overlap)) best = { id: h.id, message: h.message, overlap };
  }
  return best ? { id: best.id, message: best.message } : undefined;
}

/** Export list of valid commit types for autocomplete / help text. */
export const COMMIT_TYPES = [...VALID_TYPES];

/** Produce a tiny help hint when the message contains a common mistake. */
export function commitHint(plan: CommitPlan): string | undefined {
  if (!plan.validation.ok) return plan.validation.errors[0];
  if (plan.validation.warnings.length) return plan.validation.warnings[0];
  if (plan.alternatives.length) return `alternative: ${plan.alternatives[0]!.subject}`;
  return undefined;
}

/** Merge two commit plans choosing the clearer subject (used when a preset asks for a shorter header). */
export function shorterHeader(plan: CommitPlan, max = 60): string {
  const head = plan.header;
  if (head.length <= max) return head;
  const room = Math.max(8, max - (plan.header.length - plan.subject.length));
  return `${plan.header.slice(0, plan.header.length - plan.subject.length)}${trimToLength(plan.subject, room).replace(/\.\.\.$/, '')}`;
}

/** Join bullets into sentence style for compact terminal output. */
export function bodyDigest(plan: CommitPlan): string {
  return joinNatural(plan.body.map((b) => b.replace(/^- /, '')).slice(0, 3));
}
