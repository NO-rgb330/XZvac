import type { FileReport, Issue, Severity } from './types';
import { SECRET_RULES } from './secrets';
import { maskSource } from './mask';
import { isConfigPath, isDocsPath, isTestPath, languageOf } from './symbols';

export interface IssueContext {
  /** Rule IDs turned off via setting `prompt.rules.off`. */
  off?: Set<string>;
  /** Full old/new texts keyed by path (needed for brackets, nesting and dup). */
  texts?: Record<string, { oldText: string; newText: string }>;
  /** Old texts of other files (for duplicate detection across files). */
  otherTexts?: Array<{ path: string; text: string }>;
  /** Overrides the "no test changed" rule; computed from reports when omitted. */
  testChanged?: boolean;
}

export const ISSUE_RULES: ReadonlyArray<{ id: string; description: string }> = [
  { id: 'marker', description: 'TODO, FIXME, HACK, XXX' },
  { id: 'debug', description: 'debugger, console.log, print( left in' },
  { id: 'empty-catch', description: 'catch with an empty body' },
  { id: 'loose-eq', description: '== or != in JS/TS, except == null' },
  { id: 'any', description: ': any or as any added' },
  { id: 'ts-ignore', description: '@ts-ignore added' },
  { id: 'inner-html', description: 'innerHTML assigned a non-literal' },
  { id: 'eval', description: 'eval( or new Function' },
  { id: 'merge', description: 'conflict markers' },
  { id: 'brackets', description: 'bracket balance changed from balanced to unbalanced' },
  { id: 'long-fn', description: 'changed function is over 80 lines' },
  { id: 'deep-nest', description: 'nesting depth over 4' },
  { id: 'secret', description: 'secret-looking value in an added line' },
  { id: 'no-test', description: 'source changed and no test file changed' },
  { id: 'dup', description: 'added block of 6+ lines already exists' },
];

interface AddedLine {
  text: string;
  line: number;
}

function addedLines(report: FileReport): AddedLine[] {
  const out: AddedLine[] = [];
  for (const h of report.hunks) {
    for (const op of h.ops) {
      if (op.type === 'insert') out.push({ text: op.text, line: op.newLine ?? 0 });
    }
  }
  return out;
}

function bracketNet(text: string, lang: string): { round: number; square: number; curly: number } {
  const masked = maskSource(text, lang).masked;
  let round = 0;
  let square = 0;
  let curly = 0;
  for (const ch of masked) {
    if (ch === '(') round++;
    else if (ch === ')') round--;
    else if (ch === '[') square++;
    else if (ch === ']') square--;
    else if (ch === '{') curly++;
    else if (ch === '}') curly--;
  }
  return { round, square, curly };
}

function maxDepthAt(text: string, lineNo: number, lang: string): number {
  const lines = maskSource(text, lang).masked.replace(/\r\n?/g, '\n').split('\n');
  let depth = 0;
  let max = 0;
  for (let i = 0; i < Math.min(lines.length, Math.max(0, lineNo)); i++) {
    for (const ch of lines[i]!) {
      if (ch === '{' || ch === '(') depth++;
      else if (ch === '}' || ch === ')') depth = Math.max(0, depth - 1);
    }
  }
  return depth;
}

export function runIssueRules(reports: FileReport[], ctx: IssueContext = {}): Issue[] {
  const off = ctx.off ?? new Set<string>();
  const on = (rule: string): boolean => !off.has(rule);
  const issues: Issue[] = [];
  const seen = new Set<string>();
  const push = (path: string, line: number, rule: string, severity: Severity, message: string): void => {
    if (!on(rule)) return;
    const key = `${path}:${line}:${rule}`;
    if (seen.has(key)) return;
    seen.add(key);
    issues.push({ path, line, rule, severity, message });
  };

  for (const report of reports) {
    if (report.binary || report.tooLarge) continue;
    const lang = report.language;
    const jsLike = lang === 'typescript' || lang === 'javascript';
    const tsLike = lang === 'typescript';
    const added = addedLines(report);
    const full = ctx.texts?.[report.path];
    const maskedNew = full ? maskSource(full.newText, lang).masked : '';
    const newLines = full ? full.newText.replace(/\r\n?/g, '\n').split('\n') : [];
    const oldTextLines = full ? maskSource(full.oldText, lang).masked.replace(/\r\n?/g, '\n').split('\n') : [];

    for (const a of added) {
      const t = a.text;
      const t0 = t.trim();
      if (!t0) continue;
      if (/\b(TODO|FIXME|HACK|XXX)\b/.test(t)) push(report.path, a.line, 'marker', 'note', `${/\b(TODO|FIXME|HACK|XXX)\b/.exec(t)![1]} marker added`);
      if (/\bdebugger\b/.test(t)) push(report.path, a.line, 'debug', 'warn', 'debugger statement left in');
      else if (/\bconsole\.log\s*\(/.test(t)) push(report.path, a.line, 'debug', 'warn', 'console.log left in');
      else if (lang === 'python' && /^\s*print\s*\(/.test(t)) push(report.path, a.line, 'debug', 'warn', 'print() left in');
      if (/\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(t) || /\bcatch\s*(?:\([^)]*\))?\s*\{\s*\/\/[^}]*\}\s*$/.test(t)) {
        push(report.path, a.line, 'empty-catch', 'warn', 'catch block has an empty body');
      }
      if (jsLike) {
        const hasLoose = /[^=!<>]==(?!=)|(?<![=!<>])!=(?!=)/.test(t);
        if (hasLoose && !/[!=]==?\s*null\b/.test(t) && !/^\s*\/\//.test(t0)) push(report.path, a.line, 'loose-eq', 'warn', 'loose equality (== or !=) added');
      }
      if (tsLike && /:\s*any\b|\bas\s+any\b/.test(t)) push(report.path, a.line, 'any', 'warn', '`any` type added');
      if (tsLike && /@ts-ignore\b/.test(t)) push(report.path, a.line, 'ts-ignore', 'warn', '@ts-ignore added');
      if (jsLike && /\.(?:inner|outer)HTML\s*=\s*(?!['"`])/.test(t)) push(report.path, a.line, 'inner-html', 'warn', 'innerHTML assigned a non-literal value');
      if (/\beval\s*\(|\bnew\s+Function\s*\(/.test(t)) push(report.path, a.line, 'eval', 'warn', 'eval() or new Function() added');
      if (/^(<{7}|={7}|>{7})(\s|$)/.test(t0)) push(report.path, a.line, 'merge', 'error', 'merge conflict marker added');
      for (const [kind, re] of SECRET_RULES) {
        re.lastIndex = 0;
        if (re.test(t)) {
          re.lastIndex = 0;
          push(report.path, a.line, 'secret', 'error', `possible ${kind} in an added line`);
          break;
        }
      }
      if (full && (lang === 'python' || lang === 'yaml')) {
        const indent = (t.match(/^[ \t]*/)?.[0] ?? '').replace(/\t/g, '    ').length;
        const depth = Math.floor(indent / 4);
        if (depth > 4) push(report.path, a.line, 'deep-nest', 'note', `indentation depth ${depth} exceeds 4`);
      } else if (full && ['typescript', 'javascript', 'rust', 'go', 'c', 'cpp'].includes(lang)) {
        const before = maxDepthAt(full.newText, Math.max(0, a.line - 1), lang);
        const opens = (t.match(/\{/g) ?? []).length;
        if (before + opens > 4) push(report.path, a.line, 'deep-nest', 'note', `nesting depth ${before + opens} exceeds 4`);
      }
    }

    // long-function: changed function now over 80 lines
    if (on('long-fn')) {
      const changed = new Set(report.symbolChanges.filter((c) => c.kind !== 'removed').map((c) => c.name));
      for (const s of report.symbols) {
        if (!changed.has(s.name)) continue;
        const len = s.endLine - s.startLine + 1;
        if (len > 80) push(report.path, s.startLine, 'long-fn', 'note', `changed function ${s.name} is ${len} lines long (over 80)`);
      }
    }

    // brackets: balanced before, unbalanced after
    if (on('brackets') && full) {
      const a = bracketNet(full.oldText, lang);
      const b = bracketNet(full.newText, lang);
      const oldBal = a.round === 0 && a.square === 0 && a.curly === 0;
      const newBal = b.round === 0 && b.square === 0 && b.curly === 0;
      if (oldBal && !newBal) {
        const line = added[0]?.line ?? 1;
        push(report.path, line, 'brackets', 'warn', `bracket balance changed from balanced to unbalanced (round ${b.round}, square ${b.square}, curly ${b.curly})`);
      }
    }

    // dup: an added block of 6+ consecutive non-empty lines that already exists
    if (on('dup') && full) {
      const norm = (s: string[]): string => s.map((l) => l.trim()).join('\n');
      const oldWindows = new Set<string>();
      for (let i = 0; i + 6 <= oldTextLines.length; i++) oldWindows.add(norm(oldTextLines.slice(i, i + 6)));
      const otherWindows = new Map<string, string>();
      for (const other of ctx.otherTexts ?? []) {
        if (other.path === report.path) continue;
        const lines = other.text.replace(/\r\n?/g, '\n').split('\n').map((l) => l.trim());
        for (let i = 0; i + 6 <= lines.length; i++) otherWindows.set(norm(lines.slice(i, i + 6)), other.path);
      }
      // Consecutive insert ops form blocks; scan each block.
      let block: AddedLine[] = [];
      const flush = (): void => {
        if (block.length >= 6) {
          for (let start = 0; start + 6 <= block.length; start++) {
            const win = block.slice(start, start + 6);
            if (win.some((l) => !l.text.trim())) continue;
            const key = norm(win.map((l) => l.text));
            if (oldWindows.has(key)) {
              push(report.path, win[0]!.line, 'dup', 'note', 'an added 6-line block already exists earlier in the file');
              break;
            }
            const otherPath = otherWindows.get(key);
            if (otherPath) {
              push(report.path, win[0]!.line, 'dup', 'note', `an added 6-line block already exists in ${otherPath}`);
              break;
            }
          }
        }
        block = [];
      };
      for (const h of report.hunks) {
        for (const op of h.ops) {
          if (op.type === 'insert') block.push({ text: op.text, line: op.newLine ?? 0 });
          else if (op.type === 'equal') flush();
          // A delete between inserts does not break a block of new lines? It does in the new file only if
          // the delete sits between them; coalesce keeps delete+insert order, so keep the block open.
        }
      }
      flush();
    }
    void newLines;
    void maskedNew;
  }

  // no-test: source changed but no test file changed in the same set.
  if (on('no-test')) {
    const testChanged = ctx.testChanged ?? reports.some((r) => isTestPath(r.path));
    const source = reports.filter((r) => !r.binary && !r.tooLarge && !isTestPath(r.path) && !isDocsPath(r.path) && !isConfigPath(r.path));
    if (source.length && !testChanged) {
      const first = source[0]!;
      push(first.path, 0, 'no-test', 'note', 'source code changed, but no test file changed');
    }
  }
  return issues;
}

export function isSourcePath(path: string): boolean {
  return !isTestPath(path) && !isDocsPath(path) && !isConfigPath(path) && ['typescript', 'javascript', 'python', 'rust', 'go', 'c', 'cpp', 'css', 'html'].includes(languageOf(path));
}

export function formatIssue(issue: Issue): string {
  const where = issue.path ? `${issue.path}:${issue.line}  ` : '';
  return `${where}${issue.rule}  ${issue.message} (${issue.severity})`;
}
