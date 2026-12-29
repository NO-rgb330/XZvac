import type { Ctx } from '../shell/context';
import { CliError, XzError } from '../shell/errors';
import { colText, sanitize } from '../shell/format';
import { resolve } from '../shell/paths';
import { formatCounts, possibleIssues } from '../lib/diff';
import { computeSummary, diffPrompt, type ChangeRow, type SummaryData } from './summary-lib';
import { SUMMARY_SYSTEM, generateWithModel, modelDownloaded, selectedModel } from './llm-client';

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

function linesCell(row: ChangeRow): string {
  const st = row.stat;
  if (!st) return '(not counted)';
  if (row.binary || row.tooLarge) return `(${row.binary ? 'binary' : 'large file'})`;
  const counts = formatCounts(st);
  if (row.change.kind === 'added') return `1-${Math.max(1, st.added)} (${counts})`;
  if (row.change.kind === 'deleted') return `1-${Math.max(1, st.removed)} (${counts})`;
  return `${st.ranges || '-'} (${counts})`;
}

function table(data: SummaryData): string {
  const lines: string[] = [];
  lines.push(`  ${colText('FILE', 24)} ${colText('CHANGE', 10)} ${colText('LINES', 24)} WHAT`);
  for (const r of data.rows.slice(0, 200)) {
    const kind = r.change.kind === 'renamed' ? 'renamed' : r.change.kind;
    lines.push(`  ${colText(sanitize(relDisplay(r.change.path)), 24)} ${colText(kind, 10)} ${colText(linesCell(r), 24)} ${sanitize(r.what)}`);
  }
  if (data.rows.length > 200) lines.push(`  ...and ${data.rows.length - 200} more files.`);
  return lines.join('\n') + '\n';
}

function header(data: SummaryData): string {
  const n = data.rows.length;
  return `\n${n} file${n === 1 ? '' : 's'} changed, ${formatCounts({ added: data.added, removed: data.removed })}\n`;
}

async function singleFile(ctx: Ctx, input: string, data: SummaryData): Promise<number> {
  const path = resolve(ctx.cwd, input);
  const node = ctx.vfs.tree.lookup(path);
  let row = data.rows.find((r) => r.change.path === path);
  if (!row && node && node.type === 'file') {
    // Unchanged file.
    ctx.out(`No changes to ${relDisplay(path)} since the last checkpoint.\n`);
    return 0;
  }
  if (!row) {
    // Might be a deleted file named from history: try matching by suffix.
    const matches = data.rows.filter((r) => r.display.endsWith('/' + input.replaceAll('\\', '/')));
    if (matches.length === 1) row = matches[0];
  }
  if (!row) {
    if (!node) throw new XzError('notFound', input);
    throw new CliError(`No changes to '${input}' since the last checkpoint.`);
  }
  const n = 1;
  ctx.out(`\n${n} file changed, ${formatCounts(row.stat ?? { added: 0, removed: 0 })}\n\n`);
  ctx.out(`  ${colText('FILE', 24)} ${colText('CHANGE', 10)} ${colText('LINES', 24)} WHAT\n`);
  ctx.out(`  ${colText(sanitize(relDisplay(row.change.path)), 24)} ${colText(row.change.kind, 10)} ${colText(linesCell(row), 24)} ${sanitize(row.what)}\n\n`);
  if (row.diff) {
    for (const line of row.diff.replace(/\n$/, '').split('\n')) ctx.out(colorDiffLine(line) + '\n');
  } else if (row.binary) {
    ctx.out('  (binary or unreadable contents; no line diff)\n');
  } else if (row.tooLarge) {
    ctx.out('  (file is too large for a line diff; counts are not available)\n');
  } else {
    ctx.out('  (contents unavailable; no line diff)\n');
  }
  return 0;
}

async function modelNotes(ctx: Ctx, data: SummaryData): Promise<{ line: string; body: string } | undefined> {
  const chosen = selectedModel(ctx);
  if (!chosen) return undefined;
  if (!(await modelDownloaded(ctx, chosen.setting))) return undefined;
  const info = await ctx.ui.clientInfo();
  if (!info.webgpu) return undefined;
  try {
    const reply = await generateWithModel(ctx, {
      system: SUMMARY_SYSTEM,
      user: `<diff>\n${diffPrompt(data.rows)}\n</diff>\nChanged files: ${data.rows.length}; added lines: ${data.added}; removed lines: ${data.removed}.`,
      maxTokens: 120,
      temperature: 0.2,
    });
    const text = reply
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(0, 6)
      .join('\n  ');
    if (!text) return undefined;
    return { line: `Walkthrough (written by the local model ${chosen.info.label}; may be wrong; counts above are exact)`, body: `  ${text}\n` };
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') throw e;
    return { line: 'Walkthrough (the local model failed, so this is the rule-based version; may be wrong)', body: data.walkthrough.map((w) => `  ${sanitize(w)}`).join('\n') + '\n' };
  }
}

export default {
  async run(ctx: Ctx): Promise<number> {
    const data = await computeSummary(ctx);
    const target = ctx.rawTokens.join(' ').trim();
    if (target) return singleFile(ctx, target, data);

    ctx.out(header(data));
    if (!data.hasSnapshot) {
      ctx.out('No checkpoint yet, so every file counts as new. Run commit to save the first one.\n\n');
    }
    if (!data.rows.length) {
      ctx.out('Nothing changed since the last checkpoint. Working tree matches it.\n');
      return 0;
    }
    ctx.out(table(data));

    const model = await modelNotes(ctx, data);
    if (model) {
      ctx.out(`\n${model.line}\n${model.body}`);
    } else {
      const chosen = selectedModel(ctx);
      const reason = !chosen
        ? 'the summary model is off'
        : !(await modelDownloaded(ctx, chosen.setting))
          ? 'the summary model is not downloaded (commit offers to download it)'
          : 'WebGPU is not available';
      ctx.out(`\nWalkthrough (rule-based suggestion; ${reason}; may be wrong)\n`);
      ctx.out(data.walkthrough.map((w) => `  ${sanitize(w)}`).join('\n') + '\n');
    }
    const issues = possibleIssues(
      data.rows.map((r) => ({
        path: r.change.path,
        kind: r.change.kind,
        ...(r.change.from !== undefined ? { from: r.change.from } : {}),
        ...(r.diff !== undefined ? { diff: r.diff } : {}),
        binary: r.binary,
        tooLarge: r.tooLarge,
      })),
    );
    ctx.out('\nPossible issues\n');
    if (issues.length) {
      ctx.out('  (rule-based suggestions; may be wrong)\n');
      for (const issue of issues) ctx.out(`  ${sanitize(issue)}\n`);
    } else {
      ctx.out('  none found by the simple rule check (TODO/FIXME markers, debug statements, deletions, binary or oversized files)\n');
    }
    ctx.out(`\nSuggested commit\n  ${sanitize(data.draftMessage)}\n`);
    return 0;
  },
};
