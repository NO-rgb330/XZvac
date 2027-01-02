import type { Ctx } from '../shell/context';
import { CliError, XzError } from '../shell/errors';
import { colText, sanitize } from '../shell/format';
import { resolve } from '../shell/paths';
import { formatCounts } from '../lib/diff';
import type { FileFacts, FileReport } from '../engine/types';
import type { WorkspaceAnalysis } from '../engine/model';
import { intentMix, renderReviewFocus } from '../engine/signals';
import type { TabSummaryResult } from '../shell/protocol';

function relDisplay(path: string): string {
  return path.replace(/^\/home\/user\/?/, '').replaceAll('/', '\\') || '(home)';
}

function colorDiffLine(line: string): string {
  const clean = sanitize(line);
  if (line.startsWith('+++') || line.startsWith('---')) return `\x1b[1m${clean}\x1b[0m`;
  if (line.startsWith('@@')) return `\x1b[36m${clean}\x1b[0m`;
  if (line.startsWith('+')) return `\x1b[32m${clean}\x1b[0m`;
  if (line.startsWith('-')) return `\x1b[31m${clean}\x1b[0m`;
  return clean;
}

function pad(s: string, n: number): string {
  return s.length >= n ? s.slice(0, n - 1) + '~' : s.padEnd(n);
}

function tableText(reports: FileReport[]): string {
  const lines: string[] = [];
  lines.push(`  ${pad('FILE', 26)} ${pad('CHANGE', 10)} ${pad('LINES', 21)} WHAT`);
  for (const r of reports.slice(0, 200)) {
    const linesCell = r.binary
      ? '(binary)'
      : r.tooLarge
        ? '(large file)'
        : r.hunks.length
          ? `${r.hunks.map((h) => `${h.newStart}${h.newCount > 1 ? `-${h.newStart + h.newCount - 1}` : ''}`).join(', ')} (${formatCounts(r)})`
          : r.invisible.length
            ? `(${r.invisible[0]})`
            : '(no change)';
    const what = r.symbolChanges.length
      ? r.symbolChanges.slice(0, 2).map((c) => (c.kind === 'added' ? `+${c.name}` : c.kind === 'removed' ? `-${c.name}` : c.kind === 'renamed' ? `${c.from ?? '?'}->${c.name}` : c.kind === 'signature' ? `${c.name} signature` : c.name)).join(', ') + (r.symbolChanges.length > 2 ? ` +${r.symbolChanges.length - 2}` : '')
      : r.binary
        ? 'binary'
        : r.tooLarge
          ? 'too large'
          : r.invisible.length && !r.hunks.length
            ? r.invisible[0]!
            : r.kind === 'added'
              ? 'new file'
              : r.kind === 'deleted'
                ? 'removed'
                : r.kind === 'renamed'
                  ? 'renamed'
                  : 'changed';
    lines.push(`  ${pad(sanitize(relDisplay(r.path)), 26)} ${pad(r.kind, 10)} ${pad(linesCell, 24)} ${sanitize(what)}`);
  }
  if (reports.length > 200) lines.push(`  ...and ${reports.length - 200} more files.`);
  return lines.join('\n') + '\n';
}

function issuesText(reports: FileReport[], issues?: string[]): string {
  const lines: string[] = [];
  const all = reports.flatMap((r) => r.issues);
  if (all.length) {
    for (const i of all.slice(0, 20)) lines.push(`  ${sanitize(relDisplay(i.path) || '(workspace)')}${i.line ? `:${i.line}` : ''}  ${i.rule}  ${sanitize(i.message)}`);
    if (all.length > 20) lines.push(`  ...and ${all.length - 20} more.`);
  } else if (issues?.length) {
    for (const i of issues.slice(0, 20)) lines.push(`  ${sanitize(i)}`);
  } else {
    lines.push('  none found by the rule checks (TODO/FIXME markers, debug leftovers, secrets, bracket balance, duplicates, no tests)');
  }
  return lines.join('\n') + '\n';
}

/** Rich, deterministic change analysis block shared by the terminal summary views. */
function analysisLines(analysis: WorkspaceAnalysis): string[] {
  const s = analysis.signals;
  const out: string[] = [];
  out.push('');
  out.push('Change analysis');
  out.push(`  ${sanitize(s.headline)}`);
  if (s.summary) out.push(`  ${sanitize(s.summary)}`);
  const mix = intentMix(s.intents);
  if (mix) out.push(`  intent: ${sanitize(mix)} (confidence ${s.confidence})`);
  if (s.breaking) {
    out.push(`  breaking: ${sanitize(s.breakingItems.slice(0, 4).map((c) => `${c.name} (${c.kind})`).join(', '))}`);
  }
  if (analysis.inferences.length) {
    out.push('');
    for (const inf of analysis.inferences.slice(0, 12)) {
      out.push(`  ${sanitize(relDisplay(inf.path))}: ${sanitize(inf.summary)} [${inf.primaryIntent}, ${inf.confidence}]`);
      for (const b of inf.behavior.slice(0, 2)) out.push(`    - ${sanitize(b.detail)}`);
      const contract = inf.contracts.filter((c) => c.breaking).slice(0, 2);
      for (const c of contract) out.push(`    - breaking ${sanitize(c.name)}: ${sanitize(c.detail)}`);
    }
    if (analysis.inferences.length > 12) out.push(`  ...and ${analysis.inferences.length - 12} more files.`);
  }
  out.push('');
  out.push(`Risk: ${s.riskScore}/100 (${s.riskGrade})`);
  for (const f of s.riskFactors.slice(0, 6)) out.push(`  - ${sanitize(f.label)}: ${sanitize(f.detail)}`);
  if (s.reviewFocus.length) {
    out.push('');
    out.push('Review focus');
    for (const line of renderReviewFocus(s.reviewFocus, 6)) out.push(`  ${sanitize(line)}`);
  }
  if (s.dependencyChanges.length || s.migrationNotes.length) {
    out.push('');
    out.push('Dependencies and migration');
    for (const d of s.dependencyChanges.slice(0, 8)) {
      const bits: string[] = [];
      if (d.added.length) bits.push(`+${d.added.join(', +')}`);
      if (d.removed.length) bits.push(`-${d.removed.join(', -')}`);
      if (d.changed.length) bits.push(`~${d.changed.join(', ~')}`);
      out.push(`  ${sanitize(d.manifest)} (${d.kind}): ${sanitize(bits.join(' ') || 'changed')}`);
    }
    for (const m of s.migrationNotes.slice(0, 6)) out.push(`  - ${sanitize(m)}`);
  }
  if (s.testPlan.length) {
    out.push('');
    out.push('Test plan');
    for (const t of s.testPlan.slice(0, 6)) out.push(`  [${t.kind}] ${sanitize(relDisplay(t.path))}: ${sanitize(t.title)}`);
  }
  if (s.openQuestions.length) {
    out.push('');
    out.push('Open questions');
    for (const q of s.openQuestions.slice(0, 5)) out.push(`  - ${sanitize(q)}`);
  }
  if (s.architectureNotes.length) {
    out.push('');
    out.push('Architecture notes');
    for (const n of s.architectureNotes.slice(0, 6)) out.push(`  - ${sanitize(n)}`);
  }
  if (analysis.approximate || analysis.limits.length) {
    out.push('');
    out.push(`Limits: ${sanitize(analysis.limits.length ? analysis.limits.join('; ') : 'some large files were sampled')}`);
  }
  return out;
}

function commitBlock(analysis: WorkspaceAnalysis): string {
  const plan = analysis.commit;
  const lines: string[] = [];
  lines.push(`Suggested commit (rules, ${plan.confidence} confidence)`);
  lines.push(`  ${sanitize(plan.header)}`);
  if (plan.reasons.length) lines.push(`  reasons: ${sanitize(plan.reasons.join('; '))}`);
  if (plan.body.length) {
    lines.push('  message:');
    for (const b of plan.body.slice(0, 8)) lines.push(`    ${sanitize(b)}`);
    for (const f of plan.footer.slice(0, 4)) lines.push(`    ${sanitize(f)}`);
  }
  if (plan.breaking) lines.push('  note: an exported symbol was removed; consider a breaking-change note.');
  if (plan.alternatives.length) lines.push(`  alternative: ${sanitize(plan.alternatives[0]!.subject)}`);
  return lines.join('\n') + '\n';
}

function fileAnalysisLines(analysis: WorkspaceAnalysis, path: string): string[] {
  const inf = analysis.inferences.find((i) => i.path === path);
  if (!inf) return [];
  const out: string[] = [];
  out.push('\nChange notes\n');
  out.push(`  ${sanitize(inf.narrative || inf.summary)}\n`);
  if (inf.behavior.length) {
    for (const b of inf.behavior.slice(0, 6)) out.push(`  - ${sanitize(b.detail)}\n`);
  }
  if (inf.contracts.length) {
    for (const c of inf.contracts.slice(0, 6)) out.push(`  - ${c.breaking ? 'BREAKING ' : ''}${sanitize(c.name)} (${c.kind}): ${sanitize(c.detail)}\n`);
  }
  if (inf.directDependents.length) out.push(`  dependents: ${sanitize(inf.directDependents.slice(0, 6).join(', '))}\n`);
  const focus = analysis.signals.reviewFocus.filter((f) => f.path === path).slice(0, 4);
  if (focus.length) {
    out.push('  review focus:\n');
    for (const f of focus) out.push(`  - [${f.priority.toUpperCase()}] ${sanitize(f.title)} — ${sanitize(f.reason)}\n`);
  }
  return out;
}

function reportSummary(r: FileReport): Record<string, unknown> {
  return {
    path: r.path,
    kind: r.kind,
    binary: r.binary,
    tooLarge: r.tooLarge,
    added: r.added,
    removed: r.removed,
    hunks: r.hunks.length,
    language: r.language,
    risk: r.risk,
    commit: { type: r.commit.type, confidence: r.commit.confidence, reasons: r.commit.reasons }, 
    symbols: r.symbolChanges.map((s) => ({ name: s.name, kind: s.kind, detail: s.detail })),
    issues: r.issues.map((i) => ({ path: i.path, line: i.line, rule: i.rule, severity: i.severity, message: i.message })),
    invisible: r.invisible.slice(0, 20),
  };
}

function summaryMarkdown(scope: string, data: { hasCheckpoint: boolean; baseId?: string | null; baseMessage?: string | null; files: FileReport[] }, analysis?: WorkspaceAnalysis): string {
  const lines: string[] = [];
  lines.push(`# Summary: ${scope}`, '');
  if (data.baseId) lines.push(`- Base checkpoint: \`${data.baseId.slice(0, 7)}\` ${data.baseMessage ?? ''}`.trim());
  else lines.push('- Base checkpoint: none yet');
  const reports = data.files;
  const added = reports.reduce((n, r) => n + r.added, 0);
  const removed = reports.reduce((n, r) => n + r.removed, 0);
  lines.push(`- Files changed: ${reports.length}`, `- Lines: +${added} -${removed}`, '');
  if (!reports.length) {
    lines.push('Nothing changed since the last checkpoint.');
    return lines.join('\n') + '\n';
  }
  lines.push('| File | Change | Lines | Risk | Commit |', '|---|---|---|---|---|');
  for (const r of reports.slice(0, 200)) {
    lines.push(`| \`${sanitize(r.path)}\` | ${r.kind}${r.binary ? ' (binary)' : ''} | +${r.added} -${r.removed} | ${r.risk} | ${sanitize(r.commit.type)} (${sanitize(r.commit.confidence)}) |`);
  }
  lines.push('');
  const issues = reports.flatMap((r) => r.issues);
  lines.push('## Issues', '');
  if (!issues.length) lines.push('No rule issues found.');
  else for (const i of issues.slice(0, 100)) lines.push(`- \`${sanitize(i.path)}:${i.line}\` **${i.rule}**: ${sanitize(i.message)}`);
  lines.push('');
  if (analysis) {
    lines.push('## Analysis', '');
    lines.push(`- Risk: ${analysis.signals.riskScore}/100 (${analysis.signals.riskGrade})`);
    lines.push(`- Intent: ${analysis.signals.headline}`);
    for (const c of analysis.commit.body.slice(0, 8)) lines.push(`- ${sanitize(c)}`);
    lines.push('');
  }
  return lines.join('\n');
}

export default {
  async run(ctx: Ctx): Promise<number> {
    const core = await import('../shell/prompt-core');
    const allWords = ctx.rawTokens.filter((t) => t.length > 0);
    const jsonFlag = allWords.includes('--json');
    const markdownFlag = allWords.includes('--markdown') || allWords.includes('--md');
    let outArg: string | undefined;
    const words: string[] = [];
    for (let i = 0; i < allWords.length; i++) {
      const t = allWords[i]!;
      if (t === '--out') {
        outArg = allWords[++i];
        if (!outArg) throw new CliError('Say where to save: summary --json --out <file>.');
        continue;
      }
      if (t.startsWith('--out=')) {
        outArg = t.slice(6);
        if (!outArg) throw new CliError('Say where to save: summary --json --out=<file>.');
        continue;
      }
      if (t.startsWith('--')) {
        if (t !== '--json' && t !== '--markdown' && t !== '--md') {
          throw new CliError(`Unknown summary option '${t}'. Use --json, --markdown or --out <file>.`);
        }
        continue;
      }
      words.push(t);
    }
    let outAbs: string | undefined;
    if (outArg !== undefined) {
      if (!jsonFlag && !markdownFlag) throw new CliError('Use --out together with --json or --markdown.');
      outAbs = resolve(ctx.cwd, outArg);
      if (!outAbs.startsWith('/home/user/')) throw new CliError('Summary files must be saved under /home/user.');
      const slash = outAbs.lastIndexOf('/');
      const parent = ctx.vfs.tree.lookup(slash <= 0 ? '/' : outAbs.slice(0, slash));
      if (!parent || parent.type !== 'dir') throw new CliError(`No folder called '${sanitize(outAbs.slice(0, slash) || '/')}'.`);
    }
    const emit = async (text: string): Promise<number> => {
      if (!outAbs) {
        ctx.out(text);
        return 0;
      }
      const name = outAbs.slice(outAbs.lastIndexOf('/') + 1);
      const parent = ctx.vfs.tree.lookup(outAbs.slice(0, outAbs.lastIndexOf('/')) || '/');
      const blob = new Blob([text], { type: jsonFlag ? 'application/json' : 'text/markdown' });
      const existing = ctx.vfs.tree.lookup(outAbs);
      if (existing?.type === 'file') await ctx.vfs.replaceContent(existing, blob, { mime: blob.type });
      else if (parent && parent.type === 'dir') await ctx.vfs.writeNewFile({ dirId: parent.id, name, source: blob, mime: blob.type });
      await ctx.vfs.flush().catch(() => undefined);
      ctx.out(`Saved summary to ${outAbs.replace('/home/user', 'C:\\home\\user')}.\n`);
      return 0;
    };
    const target = words.join(' ').trim();

    // summary <a> <b>: compare two checkpoints.
    if (words.length === 2 && /^[0-9a-f]{4,}$/i.test(words[0]!) && /^[0-9a-f]{4,}$/i.test(words[1]!)) {
      const cmp = await core.compareSnapshots(ctx.vfs, words[0]!, words[1]!);
      if (!cmp.ok || !cmp.from || !cmp.to) throw new CliError(cmp.errors.join(' ') || 'Could not compare those checkpoints.');
      ctx.out(`Checkpoint ${cmp.from.id.slice(0, 7)} "${sanitize(cmp.from.message)}" -> ${cmp.to.id.slice(0, 7)} "${sanitize(cmp.to.message)}"\n`);
      if (!cmp.reports.length) {
        ctx.out('Both checkpoints have the same files and contents.\n');
        return 0;
      }
      ctx.out(`\n${cmp.reports.length} file${cmp.reports.length === 1 ? '' : 's'} changed, +${cmp.added} -${cmp.removed}\n\n`);
      ctx.out(tableText(cmp.reports));
      ctx.out('\nPossible issues\n');
      ctx.out(issuesText(cmp.reports));
      if (cmp.analysis) {
        ctx.out(`\n${commitBlock(cmp.analysis)}`);
        ctx.out(analysisLines(cmp.analysis).join('\n') + '\n');
      } else {
        const facts = cmp.reports.map((r) => r.facts).filter((f): f is FileFacts => !!f);
        if (facts.length) {
          const { classifyFiles } = await import('../engine/classify');
          const cls = classifyFiles(facts);
          ctx.out(`\nSuggested commit (rules, ${cls.info.confidence} confidence)\n  ${sanitize(cls.subject)}\n`);
        }
      }
      return 0;
    }

    // summary <file>: one file against the last checkpoint, with its diff.
    if (target) {
      const abs = resolve(ctx.cwd, target);
      const node = ctx.vfs.tree.lookup(abs);
      if (!node) throw new XzError('notFound', target);
      if (node.type !== 'file') throw new CliError(`'${target}' is a folder. Use 'summary' for the whole workspace.`);
      if (!abs.startsWith('/home/user/')) throw new CliError('Only files under C:\\home\\user can be summarised.');
      const { data, analysis } = await core.promptBundle(ctx.vfs, { path: abs, target: 'saved', contextLines: 3 });
      const r = data.files[0];
      if (!r) {
        if (jsonFlag) {
          return emit(JSON.stringify({ format: 'xzvac-summary', version: 1, scope: target, ok: true, hasCheckpoint: data.hasCheckpoint, files: [], issues: [], analysis: analysis ? { risk: analysis.signals.riskScore, grade: analysis.signals.riskGrade, headline: analysis.signals.headline } : null }, null, 2) + '\n');
        }
        if (markdownFlag) {
          return emit(summaryMarkdown(target, { ...data, files: [] }, analysis));
        }
        throw new CliError(`No changes to '${target}' since the last checkpoint.`);
      }
      if (jsonFlag) {
        return emit(JSON.stringify({
          format: 'xzvac-summary', version: 1, scope: target, ok: true, hasCheckpoint: data.hasCheckpoint,
          files: data.files.map(reportSummary),
          issues: r.issues.map((i) => ({ path: i.path, line: i.line, rule: i.rule, severity: i.severity, message: i.message })),
          analysis: analysis ? { risk: analysis.signals.riskScore, grade: analysis.signals.riskGrade, headline: analysis.signals.headline, summary: analysis.signals.summary, commit: { type: analysis.commit.type, confidence: analysis.commit.confidence, reasons: analysis.commit.reasons } } : null,
        }, null, 2) + '\n');
      }
      if (markdownFlag) {
        return emit(summaryMarkdown(target, data, analysis));
      }
      ctx.out(`\n${r.path} (${r.language}), ${formatCounts(r)} in ${r.hunks.length} hunk${r.hunks.length === 1 ? '' : 's'}, ${r.newLines} line${r.newLines === 1 ? '' : 's'}\n`);
      if (!data.hasCheckpoint) ctx.out('No checkpoint yet, so the whole file counts as new.\n');
      if (r.binary) ctx.out('  (binary file; no line diff)\n');
      else if (r.tooLarge) ctx.out('  (file is too large for a line diff)\n');
      if (r.invisible.length) ctx.out(`  Invisible change: ${r.invisible.join('; ')}\n`);
      if (r.hunks.length) {
        ctx.out('\n');
        const { toUnified } = await import('../engine/hunks');
        const unified = toUnified(r.path, r.hunks, r.ends, r.kind === 'renamed' ? 'modified' : r.kind);
        for (const line of unified.replace(/\n$/, '').split('\n')) ctx.out(colorDiffLine(line) + '\n');
      } else if (!r.invisible.length && !r.binary && !r.tooLarge) {
        ctx.out('  No changes to this file since the last checkpoint.\n');
      }
      if (r.symbolChanges.length) {
        ctx.out('\nSymbols\n');
        for (const c of r.symbolChanges.slice(0, 10)) ctx.out(`  ${sanitize(c.detail)}\n`);
      }
      if (r.issues.length) {
        ctx.out('\nPossible issues\n');
        for (const i of r.issues.slice(0, 10)) ctx.out(`  ${sanitize(i.path)}:${i.line}  ${i.rule}  ${sanitize(i.message)}\n`);
      }
      if (analysis) {
        for (const line of fileAnalysisLines(analysis, r.path)) ctx.out(line);
        if (analysis.commit.stats.files === 1) ctx.out(`\n${commitBlock(analysis)}`);
      }
      return 0;
    }

    // summary: whole workspace against the last checkpoint.
    const detailed = await core.tabSummaryDetailed(ctx.vfs);
    const summary: TabSummaryResult = detailed.result;
    const data = detailed.data;
    const analysis = detailed.analysis;
    if (!data) {
      ctx.out(summary.text);
      return 0;
    }
    const reports = data.files;
    if (!reports.length) {
      if (jsonFlag) {
        return emit(JSON.stringify({ format: 'xzvac-summary', version: 1, scope: 'workspace', ok: true, hasCheckpoint: data.hasCheckpoint, files: [], issues: summary.issues, analysis: analysis ? { risk: analysis.signals.riskScore, grade: analysis.signals.riskGrade, headline: analysis.signals.headline } : null }, null, 2) + '\n');
      }
      if (markdownFlag) {
        return emit(summaryMarkdown('workspace', { ...data, files: [] }, analysis));
      }
      if (!data.hasCheckpoint) ctx.out('No checkpoint yet, so every file counts as new. Run commit to save the first one.\n');
      ctx.out('Nothing changed since the last checkpoint. Working tree matches it.\n');
      return 0;
    }
    if (jsonFlag) {
      return emit(JSON.stringify({
        format: 'xzvac-summary', version: 1, scope: 'workspace', ok: true, hasCheckpoint: data.hasCheckpoint,
        base: data.baseId ? { id: data.baseId, message: data.baseMessage, at: data.baseAt } : null,
        files: reports.map(reportSummary),
        issues: reports.flatMap((r) => r.issues.map((i) => ({ path: i.path, line: i.line, rule: i.rule, severity: i.severity, message: i.message }))),
        analysis: analysis ? { risk: analysis.signals.riskScore, grade: analysis.signals.riskGrade, headline: analysis.signals.headline, summary: analysis.signals.summary, commit: analysis.commit } : null,
        text: summary.text,
      }, null, 2) + '\n');
    }
    if (markdownFlag) {
      return emit(summaryMarkdown('workspace', data, analysis));
    }
    const added = reports.reduce((n, r) => n + r.added, 0);
    const removed = reports.reduce((n, r) => n + r.removed, 0);
    ctx.out(`\n${reports.length} file${reports.length === 1 ? '' : 's'} changed, +${added} -${removed}\n\n`);
    if (!data.hasCheckpoint) ctx.out('No checkpoint yet, so every file counts as new.\n\n');
    ctx.out(tableText(reports));
    ctx.out('\nPossible issues\n');
    ctx.out(issuesText(reports, summary.issues));
    if (analysis) {
      ctx.out(`\n${commitBlock(analysis)}`);
      ctx.out(analysisLines(analysis).join('\n') + '\n');
    } else {
      const facts = reports.map((r) => r.facts).filter((f): f is FileFacts => !!f);
      if (facts.length) {
        const { classifyFiles } = await import('../engine/classify');
        const cls = classifyFiles(facts);
        ctx.out(`\nSuggested commit (rules, ${cls.info.confidence} confidence)\n  ${sanitize(cls.subject)}\n`);
        if (cls.info.reasons.length) ctx.out(`  reasons: ${sanitize(cls.info.reasons.join('; '))}\n`);
        if (cls.breaking) ctx.out('  note: an exported symbol was removed; consider a breaking-change note.\n');
      }
    }
    return 0;
  },
};
