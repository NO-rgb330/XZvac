/**
 * Deterministic repository review scanner (v1.0.8). Pure TypeScript, offline,
 * no model or network: rule-based findings with stable fingerprints so the IDE
 * and Summariser can compare a baseline against a working tree/commit/PR and
 * report new, still-present, fixed, improved or worsened findings.
 */
import { detectLanguage } from '../lib/languages';
import { maskSource } from './mask';
import { SECRET_RULES } from './secrets';
import { diffOps } from './diff';

export type ReviewSeverity = 'error' | 'warn' | 'note';
export type ReviewConfidence = 'low' | 'medium' | 'high';
export type ReviewCategory = 'security' | 'correctness' | 'reliability' | 'maintainability' | 'config' | 'style';
export type ReviewStatus = 'new' | 'fixed' | 'still' | 'improved' | 'worsened' | 'current';

export interface ReviewFinding {
  fingerprint: string;
  rule: string;
  title: string;
  category: ReviewCategory;
  severity: ReviewSeverity;
  confidence: ReviewConfidence;
  path: string;
  line: number;
  evidence: string;
  message: string;
  suggestion: string;
  status?: ReviewStatus;
  beforeSeverity?: ReviewSeverity;
  suppressed?: boolean;
}

export interface ReviewRuleInfo {
  id: string;
  title: string;
  category: ReviewCategory;
  severity: ReviewSeverity;
  confidence: ReviewConfidence;
  description: string;
  suggestion: string;
}

export const REVIEW_RULES: ReadonlyArray<ReviewRuleInfo> = [
  { id: 'secret', title: 'Hardcoded secret', category: 'security', severity: 'error', confidence: 'high', description: 'A value looks like a private key, token, API key or password literal.', suggestion: 'Move it to an environment variable or local vault and rotate the credential.' },
  { id: 'eval', title: 'Dynamic code execution', category: 'security', severity: 'error', confidence: 'high', description: 'eval() or new Function() executes strings as code.', suggestion: 'Replace dynamic evaluation with explicit logic or a safe parser.' },
  { id: 'shell-inject', title: 'Possible command injection', category: 'security', severity: 'error', confidence: 'medium', description: 'A shell/process call is built from concatenated or interpolated input.', suggestion: 'Use an argument array / execFile with fixed arguments and validate input.' },
  { id: 'sql-inject', title: 'Possible SQL injection', category: 'security', severity: 'error', confidence: 'medium', description: 'A SQL statement is assembled with concatenation or interpolation.', suggestion: 'Use parameterised queries or placeholders.' },
  { id: 'inner-html', title: 'Unsafe HTML assignment', category: 'security', severity: 'warn', confidence: 'medium', description: 'innerHTML/outerHTML/dangerouslySetInnerHTML receives a non-literal value.', suggestion: 'Use textContent or sanitise the HTML with an allow-list.' },
  { id: 'document-write', title: 'document.write usage', category: 'security', severity: 'warn', confidence: 'medium', description: 'document.write() can inject markup and breaks streaming.', suggestion: 'Build DOM nodes with textContent instead.' },
  { id: 'weak-crypto', title: 'Weak hash algorithm', category: 'security', severity: 'warn', confidence: 'medium', description: 'MD5 or SHA-1 is used for hashing.', suggestion: 'Use SHA-256 (or a password KDF such as PBKDF2/scrypt/Argon2 for passwords).' },
  { id: 'insecure-http', title: 'Insecure HTTP URL', category: 'security', severity: 'note', confidence: 'low', description: 'An http:// URL is hardcoded outside localhost.', suggestion: 'Use https:// for remote endpoints.' },
  { id: 'merge-conflict', title: 'Merge conflict marker', category: 'reliability', severity: 'error', confidence: 'high', description: 'A conflict marker (<<<<<<<, =======, >>>>>>>) was left in the file.', suggestion: 'Resolve the conflict and remove the markers.' },
  { id: 'json-invalid', title: 'Invalid JSON', category: 'config', severity: 'error', confidence: 'high', description: 'The file is not valid JSON.', suggestion: 'Fix the JSON syntax.' },
  { id: 'unbalanced-brackets', title: 'Unbalanced brackets', category: 'correctness', severity: 'error', confidence: 'high', description: 'Brackets, braces or parentheses are not balanced.', suggestion: 'Find the missing or extra delimiter.' },
  { id: 'empty-catch', title: 'Swallowed error', category: 'correctness', severity: 'warn', confidence: 'high', description: 'An empty catch/except block silently ignores an error.', suggestion: 'Handle, log or rethrow the error; add a comment only if ignoring is intentional.' },
  { id: 'loose-equality', title: 'Loose equality', category: 'correctness', severity: 'warn', confidence: 'medium', description: '== or != performs type coercion (except == null checks).', suggestion: 'Use === / !== unless comparing with null.' },
  { id: 'debug-leftover', title: 'Leftover debug output', category: 'maintainability', severity: 'warn', confidence: 'medium', description: 'debugger/console.log/print left in source.', suggestion: 'Remove debug output or replace it with a proper logger.' },
  { id: 'any-type', title: 'Loose type escape', category: 'maintainability', severity: 'note', confidence: 'medium', description: ': any / as any / @ts-ignore weakens type checking.', suggestion: 'Use a concrete type, unknown with narrowing, or fix the underlying type error.' },
  { id: 'todo-marker', title: 'TODO/FIXME marker', category: 'maintainability', severity: 'note', confidence: 'high', description: 'A TODO/FIXME/HACK/XXX marker is present.', suggestion: 'Resolve it or turn it into a tracked issue.' },
  { id: 'long-function', title: 'Long function', category: 'maintainability', severity: 'note', confidence: 'medium', description: 'A function spans more than 80 lines.', suggestion: 'Split the function into smaller named pieces.' },
  { id: 'deep-nesting', title: 'Deep nesting', category: 'maintainability', severity: 'note', confidence: 'low', description: 'Nesting depth exceeds 5.', suggestion: 'Flatten with early returns or helper functions.' },
  { id: 'duplicate-block', title: 'Duplicate code block', category: 'maintainability', severity: 'note', confidence: 'low', description: 'The same 6+ line block appears more than once in the file.', suggestion: 'Extract the repeated block into a shared function.' },
  { id: 'large-file', title: 'Large file', category: 'maintainability', severity: 'note', confidence: 'medium', description: 'The file is over 2500 lines or 1 MB.', suggestion: 'Consider splitting the module into smaller files.' },
  { id: 'broken-import', title: 'Broken relative import', category: 'correctness', severity: 'error', confidence: 'high', description: 'A relative import does not resolve to a file in this repository.', suggestion: 'Fix the path or restore the missing module.' },
  { id: 'floating-promise', title: 'Unawaited async call', category: 'correctness', severity: 'warn', confidence: 'medium', description: 'An async-looking call is used as a statement without await, return, assignment or catch.', suggestion: 'Await it, return it, or attach a .catch handler explicitly.' },
  { id: 'null-deref', title: 'Unguarded nullable lookup', category: 'correctness', severity: 'warn', confidence: 'low', description: 'A lookup that may return null/undefined is dereferenced immediately.', suggestion: 'Check for null or use optional chaining (object?.property).' },
  { id: 'unreachable-code', title: 'Unreachable code', category: 'correctness', severity: 'warn', confidence: 'low', description: 'Code appears after return/throw/break/continue in the same block.', suggestion: 'Remove the unreachable statement or fix the control flow.' },
  { id: 'missing-return', title: 'Missing return', category: 'correctness', severity: 'warn', confidence: 'low', description: 'A function with a non-void return type has no return statement.', suggestion: 'Return a value on every path or widen the return type to void.' },
  { id: 'resource-leak', title: 'Possible resource leak', category: 'reliability', severity: 'warn', confidence: 'medium', description: 'A file/descriptor is opened but never closed in this file.', suggestion: 'Use with/try-finally or close the handle explicitly.' },
  { id: 'await-in-loop', title: 'Await inside loop', category: 'style', severity: 'note', confidence: 'low', description: 'An await inside a loop serialises asynchronous work.', suggestion: 'Consider Promise.all / batching when the iterations are independent.' },
];

const RULE_MAP = new Map(REVIEW_RULES.map((r) => [r.id, r]));
const SEVERITY_RANK: Record<ReviewSeverity, number> = { error: 3, warn: 2, note: 1 };
const CONFIDENCE_RANK: Record<ReviewConfidence, number> = { high: 1, medium: 0.75, low: 0.5 };

function stableHash(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ c, 0x85ebca6b);
    h2 ^= h2 >>> 13;
  }
  const a = (h1 >>> 0).toString(36).padStart(7, '0');
  const b = (h2 >>> 0).toString(36).padStart(7, '0');
  return `${a}${b}`;
}

function normalizeEvidence(text: string): string {
  return text.trim().replace(/\s+/g, ' ').slice(0, 220);
}

function langKind(path: string, text: string): string {
  return detectLanguage(path, text).id;
}

function isTestPath(path: string): boolean {
  return /(^|\/)(tests?|__tests__|spec)\//i.test(path) || /\.(?:test|spec)\.[a-z0-9]+$/i.test(path);
}

function isDocsPath(path: string): boolean {
  return /\.(?:md|markdown|rst|txt)$/i.test(path) || /(^|\/)(docs?|readme)/i.test(path);
}

interface RawFinding {
  path: string;
  line: number;
  rule: string;
  evidence: string;
  displayEvidence?: string;
  /** Stable key for fingerprinting when evidence carries volatile counts/sizes. */
  fingerprintKey?: string;
  message?: string;
  severity?: ReviewSeverity;
  confidence?: ReviewConfidence;
}

function finalize(raw: RawFinding[]): ReviewFinding[] {
  const sorted = [...raw].sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line || a.rule.localeCompare(b.rule));
  const occurrences = new Map<string, number>();
  const out: ReviewFinding[] = [];
  for (const r of sorted) {
    const rule = RULE_MAP.get(r.rule);
    if (!rule) continue;
    const norm = normalizeEvidence(r.fingerprintKey ?? r.evidence);
    const occKey = `${r.rule}\0${r.path}\0${norm}`;
    const occ = occurrences.get(occKey) ?? 0;
    occurrences.set(occKey, occ + 1);
    const fingerprint = stableHash(`${occKey}\0${occ}`);
    out.push({
      fingerprint,
      rule: r.rule,
      title: rule.title,
      category: rule.category,
      severity: r.severity ?? rule.severity,
      confidence: r.confidence ?? rule.confidence,
      path: r.path,
      line: Math.max(1, r.line),
      evidence: normalizeEvidence(r.displayEvidence ?? r.evidence),
      message: r.message ?? rule.description,
      suggestion: rule.suggestion,
    });
  }
  return out;
}

/** Scan one file's complete text with the deterministic review rules. */
export function scanReviewFile(path: string, text: string): ReviewFinding[] {
  if (!text || text.includes('\u0000')) return [];
  const raw: RawFinding[] = [];
  const lang = langKind(path, text);
  const jsLike = lang === 'typescript' || lang === 'javascript';
  const tsLike = lang === 'typescript';
  const pyLike = lang === 'python';
  const normalized = text.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const masked = maskSource(normalized, lang).masked;
  const maskedLines = masked.split('\n');
  const docs = isDocsPath(path);
  const test = isTestPath(path);
  // Line-level brace matching in one pass, reused by function/loop/return rules.
  const braceClose = new Map<number, number>();
  if (!docs) {
    const stack: number[] = [];
    for (let li = 0; li < maskedLines.length; li++) {
      for (const ch of maskedLines[li] ?? '') {
        if (ch === '{') stack.push(li);
        else if (ch === '}' && stack.length) braceClose.set(stack.pop()!, li);
      }
    }
  }
  const codeLine = (i: number): string => maskedLines[i] ?? '';
  const origLine = (i: number): string => lines[i] ?? '';
  const add = (i: number, rule: string, evidence?: string, extra: Partial<RawFinding> = {}): void => {
    raw.push({ path, line: i + 1, rule, evidence: evidence ?? origLine(i), ...extra });
  };

  // Secrets: check every line (also in comments/config). Private keys may be multiline.
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    let hitKind: string | undefined;
    if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(line)) hitKind = 'private key';
    else {
      for (const [kind, re] of SECRET_RULES) {
        re.lastIndex = 0;
        if (re.test(line)) {
          hitKind = kind;
          re.lastIndex = 0;
          break;
        }
        re.lastIndex = 0;
      }
    }
    if (hitKind) {
      const redacted = line
        .replace(/(["'])([^"']{4,})\1/g, '$1[REDACTED]$1')
        .replace(/\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|AKIA[0-9A-Z]{16}|sk-[A-Za-z0-9_-]{20,})\b/g, '[REDACTED]');
      add(i, 'secret', line, { displayEvidence: redacted, message: `Possible ${hitKind} hardcoded in source` });
    }
  }

  // Merge conflict markers (any text file).
  for (let i = 0; i < lines.length; i++) {
    if (/^(<{7}|={7}|>{7})(\s|$)/.test(origLine(i).trim())) add(i, 'merge-conflict');
  }

  // JSON validity.
  if (/\.json$/i.test(path)) {
    try {
      JSON.parse(normalized);
    } catch (e) {
      const msg = (e as Error)?.message ?? 'invalid JSON';
      const pos = /position\s+(\d+)/i.exec(msg);
      const line = pos ? normalized.slice(0, Number(pos[1])).split('\n').length : 1;
      raw.push({ path, line, rule: 'json-invalid', evidence: `JSON parse error: ${msg}`, fingerprintKey: 'invalid-json', message: `Valid JSON expected: ${msg}` });
    }
  }

  // Bracket balance on code files.
  if (!docs && !['markdown', 'text', 'plaintext', 'json', 'yaml', 'toml', 'ini'].includes(lang)) {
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
    if (round !== 0 || square !== 0 || curly !== 0) {
      raw.push({
        path,
        line: lines.length,
        rule: 'unbalanced-brackets',
        evidence: `round ${round}, square ${square}, curly ${curly}`,
        fingerprintKey: 'unbalanced-brackets',
        message: `Brackets are unbalanced (round ${round}, square ${square}, curly ${curly})`,
      });
    }
  }

  // Line-oriented rules on masked code where comments/strings should not trigger.
  let maxDepth = 0;
  let maxDepthLine = 1;
  let pyDepth = 0;
  let pyDepthLine = 1;
  let depth = 0;
  for (let i = 0; i < lines.length; i++) {
    const orig = origLine(i);
    const maskedLine = codeLine(i);
    const t = orig.trim();
    const mt = maskedLine.trim();
    if (!t) continue;

    if (/\b(TODO|FIXME|HACK|XXX)\b/.test(orig) && !docs) add(i, 'todo-marker');
    if (/\bdebugger\b/.test(maskedLine)) add(i, 'debug-leftover', orig, { message: 'debugger statement left in source' });
    else if (/\bconsole\.(?:log|debug|trace)\s*\(/.test(maskedLine)) add(i, 'debug-leftover', orig, { message: 'console.log/debug/trace left in source' });
    else if (pyLike && /^\s*print\s*\(/.test(maskedLine) && !test) add(i, 'debug-leftover', orig, { message: 'print() left in source' });
    if (/\beval\s*\(|\bnew\s+Function\s*\(/.test(maskedLine)) add(i, 'eval', orig);
    if (/\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(maskedLine) || (pyLike && /^except\b[^:]*:\s*pass\b/.test(maskedLine))) {
      add(i, 'empty-catch', orig, { message: 'empty catch/except block silently swallows an error' });
    }
    if (
      jsLike &&
      /(?<![=!<>])==(?!=)|(?<![=!<>])!=(?!=)/.test(maskedLine) &&
      !/(?:[!=]==?\s*null\b|\bnull\s*[!=]==?)/.test(maskedLine)
    ) {
      add(i, 'loose-equality', orig);
    }
    if (tsLike && (/(?::\s*any\b|\bas\s+any\b)/.test(maskedLine) || /@ts-(?:ignore|expect-error)\b/.test(orig))) {
      add(i, 'any-type', orig);
    }
    // Security patterns on original lines (because arguments include strings/templates).
    if (/\.(?:inner|outer)HTML\s*=(?!=)\s*(?!['"`])|dangerouslySetInnerHTML\s*=(?!=)\s*\{\s*\{\s*__html\s*:\s*(?!['"`])/.test(orig)) {
      add(i, 'inner-html', orig);
    }
    if (/\bdocument\.write\s*\(/.test(maskedLine)) add(i, 'document-write', orig);
    if (
      /(?:(?<![.\w$])|\b(?:child_process|cp)\.)(?:exec|execSync|spawnSync|execFileSync)\s*\([^)]*(?:\+|\$\{)/.test(orig) ||
      /\bos\.system\s*\([^)]*(?:f["']|\+|%|format\()/.test(orig) ||
      /\bsubprocess\.(?:run|call|Popen|check_output|check_call)\s*\([^)]*shell\s*=\s*True/.test(orig)
    ) {
      add(i, 'shell-inject', orig);
    }
    if (/\b(?:SELECT|INSERT|UPDATE|DELETE)\b[^\n]*(?:\+\s*[A-Za-z_$]|\$\{|\.format\s*\()/i.test(orig) && /(?:query|execute|raw|sql)\s*\(/i.test(orig)) {
      add(i, 'sql-inject', orig);
    }
    if (/\bcreateHash\s*\(\s*['"](?:md5|sha1)['"]|crypto\.createHash\s*\(\s*['"](?:md5|sha1)['"]|\bmd5\s*\(/i.test(orig)) {
      add(i, 'weak-crypto', orig);
    }
    if (/https?:\/\//i.test(orig) && /\bhttp:\/\//i.test(orig) && !/http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]|example\.(?:com|org)|www\.w3\.org)/i.test(orig)) {
      add(i, 'insecure-http', orig);
    }

    // Bracket depth tracking for deep nesting (code) and Python indentation.
    if (!docs && ['typescript', 'javascript', 'rust', 'go', 'c', 'cpp', 'java', 'csharp', 'php', 'kotlin', 'swift'].includes(lang)) {
      for (const ch of maskedLine) {
        if (ch === '{' || ch === '(') {
          depth++;
          if (depth > maxDepth) {
            maxDepth = depth;
            maxDepthLine = i + 1;
          }
        } else if (ch === '}' || ch === ')') depth = Math.max(0, depth - 1);
      }
    } else if ((pyLike || lang === 'yaml') && !docs) {
      const indent = (orig.match(/^[ \t]*/)?.[0] ?? '').replace(/\t/g, '    ').length;
      const d = Math.floor(indent / 4);
      if (t && !t.startsWith('#') && d > pyDepth) {
        pyDepth = d;
        pyDepthLine = i + 1;
      }
    }
  }
  if (pyDepth > 5) {
    raw.push({ path, line: pyDepthLine, rule: 'deep-nesting', evidence: origLine(pyDepthLine - 1), message: `Indentation depth ${pyDepth} exceeds 5` });
  }
  if (maxDepth > 5) {
    raw.push({
      path,
      line: maxDepthLine,
      rule: 'deep-nesting',
      evidence: (maskedLines[maxDepthLine - 1] ?? '').trim() || `depth ${maxDepth}`,
      message: `Nesting depth ${maxDepth} exceeds 5`,
    });
  }

  // Long functions: approximate via brace/indent blocks.
  if (!docs && !test) {
    for (let i = 0; i < lines.length; i++) {
      const start = origLine(i);
      const isFn =
        /\b(?:function\s+[A-Za-z_$][\w$]*|(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=\s*(?:async\s*)?\([^)]*\)\s*=>|(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=\s*(?:async\s*)?[A-Za-z_$][\w$]*\s*=>|(?!(?:if|for|while|switch|catch|with|return)\b)(?:async\s+)?[A-Za-z_$][\w$]*\s*\([^)]*\)\s*\{)/.test(start) ||
        (pyLike && /^\s*(?:async\s+)?def\s+[A-Za-z_]\w*\s*\(/.test(start)) ||
        (lang === 'rust' && /\bfn\s+[A-Za-z_]\w*\s*\(/.test(start)) ||
        (lang === 'go' && /^\s*func\s+(?:\([^)]*\)\s*)?[A-Za-z_]\w*\s*\(/.test(start));
      if (!isFn) continue;
      let end = i;
      if (pyLike) {
        const baseIndent = (start.match(/^[ \t]*/)?.[0] ?? '').replace(/\t/g, '    ').length;
        end = i + 1;
        while (end < lines.length) {
          const l = lines[end]!;
          if (l.trim()) {
            const ind = (l.match(/^[ \t]*/)?.[0] ?? '').replace(/\t/g, '    ').length;
            if (ind <= baseIndent) break;
          }
          end++;
        }
        end = Math.max(i, end - 1);
      } else {
        const close = braceClose.get(i);
        if (close !== undefined) {
          end = close;
        } else {
          let d = 0;
          let sawBrace = false;
          for (let j = i; j < lines.length; j++) {
            for (const ch of maskedLines[j] ?? '') {
              if (ch === '{') {
                d++;
                sawBrace = true;
              } else if (ch === '}') d--;
            }
            if (sawBrace && d <= 0) {
              end = j;
              break;
            }
            if (!sawBrace && j > i + 2) break;
            end = j;
          }
        }
      }
      if (end - i + 1 > 80) {
        raw.push({ path, line: i + 1, rule: 'long-function', evidence: start, message: `Function spans ${end - i + 1} lines (over 80)` });
        i = end;
      }
    }
  }

  // Duplicate 6-line blocks inside the same file (code files only).
  if (!docs && !test && lines.length >= 12) {
    const blocks = new Map<string, number>();
    const windowSize = 6;
    const trimmed = lines.map((l) => l.trim());
    const usable = trimmed.map((l) => !!l && !l.startsWith('//') && !l.startsWith('#') && !l.startsWith('*'));
    // Rolling count of unusable lines in the 6-line window keeps this O(n).
    let bad = 0;
    for (let i = 0; i < windowSize; i++) if (!usable[i]) bad++;
    for (let i = 0; i + windowSize <= lines.length; i++) {
      if (i > 0) {
        if (!usable[i - 1]) bad--;
        if (!usable[i + windowSize - 1]) bad++;
      }
      if (bad > 0) continue;
      const block = trimmed.slice(i, i + windowSize);
      const key = block.join('\n');
      const first = blocks.get(key);
      if (first !== undefined) {
        raw.push({ path, line: i + 1, rule: 'duplicate-block', evidence: block.join(' ; '), message: `A ${windowSize}-line block duplicates lines ${first + 1}-${first + windowSize}` });
        break;
      }
      blocks.set(key, i);
    }
  }

  // File size heuristic.
  if (lines.length > 2500 || normalized.length > 1_000_000) {
    raw.push({ path, line: 1, rule: 'large-file', evidence: `size ${normalized.length} chars, ${lines.length} lines`, fingerprintKey: 'large-file', message: `Large file: ${lines.length} lines / ${normalized.length} characters` });
  }

  // ---- v1.0.15 semantic-lite rules ----
  if (!docs && !test) {
    // Async-looking call used as a bare statement without await/return/assignment/catch.
    if (jsLike) {
      for (let i = 0; i < lines.length; i++) {
        const orig = origLine(i).trim();
        const maskedLine = codeLine(i).trim();
        if (!orig || orig.startsWith('//') || orig.startsWith('*')) continue;
        const m = /^(?:fetch|axios\.(?:get|post|put|delete|patch)|Promise\.\w+|readFile|writeFile|query)\s*\(/.exec(maskedLine);
        if (m && !/^(?:await|return|const|let|var|export|yield)\b/.test(maskedLine) && !/\.(?:then|catch|finally)\s*\(/.test(maskedLine) && !/[=]/.test(maskedLine)) {
          add(i, 'floating-promise', orig);
        }
      }
      // Unguarded nullable lookup dereference (getElementById/querySelector/find/findOne).
      for (let i = 0; i < lines.length; i++) {
        const orig = origLine(i);
        if (/\b(?:getElementById|querySelector|find|findOne)\s*\([^)]*\)\s*\./.test(orig) && !/\?\./.test(orig)) {
          add(i, 'null-deref', orig);
        }
      }
      // Unreachable code after a terminating statement in the same indented block.
      let prevTerm = -1;
      for (let i = 0; i < lines.length; i++) {
        const orig = origLine(i);
        const t = orig.trim();
        if (!t || t.startsWith('//') || t.startsWith('*')) continue;
        if (prevTerm >= 0) {
          const prevIndent = (origLine(prevTerm).match(/^[ \t]*/)?.[0] ?? '').length;
          const indent = (orig.match(/^[ \t]*/)?.[0] ?? '').length;
          if (indent >= prevIndent && !/^(?:}|\}|\)|\)|case\b|default\s*:|else\b|catch\b|finally\b)/.test(t)) {
            add(i, 'unreachable-code', orig);
          }
          prevTerm = -1;
        }
        if (/^(?:return\b.*;|throw\b.*;|break\b.*;|continue\b.*;)$/.test(t)) prevTerm = i;
      }
      // Missing return: explicit non-void return type on a function with a braced body and no return inside.
      for (let i = 0; i < lines.length; i++) {
        const start = origLine(i);
        const m =
          /(?:\bfunction\s+[A-Za-z_$][\w$]*|^\s*(?:(?:public|private|protected|static|async)\s+)*[A-Za-z_$][\w$]*)\s*\([^)]*\)\s*:\s*([A-Za-z_$][\w$<>\[\]|, ]*)\s*\{/.exec(start) ??
          /\([^)]*\)\s*:\s*([A-Za-z_$][\w$<>\[\]|, ]*)\s*=>\s*\{/.exec(start);
        if (!m) continue;
        const rt = m[1]!.trim();
        if (/^(?:void|never|any|unknown|undefined)$/.test(rt) || /^(?:Promise|Thenable)\s*<\s*(?:void|never|undefined|any|unknown)\s*>$/.test(rt)) continue;
        const end = braceClose.get(i);
        if (end === undefined) continue;
        const body = maskedLines.slice(i, end + 1).join('\n');
        if (!/\breturn\b/.test(body)) add(i, 'missing-return', start, { message: `Function declares return type ${rt} but has no return statement` });
      }
      // Await inside a loop.
      for (let i = 0; i < lines.length; i++) {
        const t = maskedLines[i] ?? '';
        if (/\b(?:for|while)\s*\(/.test(t)) {
          const hasBrace = t.includes('{');
          const bodyEnd = hasBrace ? (braceClose.get(i) ?? lines.length - 1) : Math.min(lines.length - 1, i + 1);
          const body = maskedLines.slice(i, bodyEnd + 1).join('\n');
          if (/\bawait\b/.test(body)) add(i, 'await-in-loop', origLine(i));
        }
      }
    } else if (pyLike) {
      for (let i = 0; i < lines.length; i++) {
        const maskedLine = codeLine(i);
        if (/^\s*(?:async\s+)?for\s+.+\s+in\s+.+:/.test(maskedLine)) {
          const baseIndent = (origLine(i).match(/^[ \t]*/)?.[0] ?? '').length;
          let end = i + 1;
          while (end < lines.length) {
            const l = lines[end]!;
            if (l.trim()) {
              const ind = (l.match(/^[ \t]*/)?.[0] ?? '').length;
              if (ind <= baseIndent) break;
            }
            end++;
          }
          if (/\bawait\b/.test(maskedLines.slice(i + 1, end).join('\n'))) add(i, 'await-in-loop', origLine(i));
        }
      }
    }
    // Resource leak: opened handle with no close anywhere in the file.
    const hasClose = /\b(?:closeSync|close\s*\(|\.close\b)/.test(normalized);
    if (!hasClose) {
      for (let i = 0; i < lines.length; i++) {
        const orig = origLine(i);
        if (/\b(?:fs\.)?openSync\s*\(|\bfs\.open\s*\(|\bcreateReadStream\s*\(|\bcreateWriteStream\s*\(/.test(orig)) {
          add(i, 'resource-leak', orig);
          break;
        }
        if (pyLike && /\bopen\s*\(/.test(orig) && !/^\s*with\b/.test(orig)) {
          add(i, 'resource-leak', orig);
          break;
        }
      }
    }
  }

  // Ensure at least one finding object for non-empty rule hits; finalize resolves metadata/fingerprints.
  return finalize(raw);
}

function splitNormalized(text: string): string[] {
  return text.replace(/\r\n?/g, '\n').split('\n');
}

function resolveRelativeImport(fromPath: string, spec: string, fileSet: Set<string>): boolean {
  if (!spec.startsWith('.')) return true;
  const py = spec.startsWith('.') && !fromPath.match(/\.(?:[cm]?[jt]sx?|tsx?)$/i);
  let base: string;
  let specPath = spec;
  if (py && /^\.+/.test(spec)) {
    const dots = /^\.+/.exec(spec)![0].length;
    const rest = spec.slice(dots).replace(/\./g, '/');
    const dir = fromPath.split('/').slice(0, -1);
    for (let i = 1; i < dots; i++) dir.pop();
    base = dir.concat(rest ? rest.split('/') : []).join('/');
    const candidates = [base + '.py', base + '/__init__.py', base];
    return candidates.some((c) => c && !c.startsWith('..') && fileSet.has(c));
  }
  const dir = fromPath.split('/').slice(0, -1);
  const parts = spec.split('/');
  const out = [...dir];
  for (const part of parts) {
    if (part === '.' || part === '') continue;
    if (part === '..') {
      if (!out.length) return true; // outside repository root: not judged
      out.pop();
    } else out.push(part);
  }
  base = out.join('/');
  if (!base) return true;
  const ext = /\.(?:[cm]?[jt]sx?|json|py|rb|go|rs|css|scss|html?)$/i.test(base);
  const candidates = ext
    ? [base]
    : [base, base + '.ts', base + '.tsx', base + '.js', base + '.jsx', base + '.mjs', base + '.cjs', base + '.json', base + '.py', base + '/index.ts', base + '/index.tsx', base + '/index.js', base + '/index.jsx', base + '/__init__.py'];
  return candidates.some((c) => fileSet.has(c));
}

function importSpecs(path: string, text: string): Array<{ line: number; spec: string; evidence: string }> {
  const out: Array<{ line: number; spec: string; evidence: string }> = [];
  const lines = splitNormalized(text);
  const isJs = /\.(?:[cm]?[jt]sx?)$/i.test(path);
  const isPy = /\.py$/i.test(path);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (isJs) {
      const res = [
        /(?:^|\s)(?:import|export)\s+[^;\n]*?from\s*['"]([^'"]+)['"]/g,
        /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
        /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
      ];
      for (const re of res) {
        let m: RegExpExecArray | null;
        while ((m = re.exec(line))) {
          if (m[1]!.startsWith('.')) out.push({ line: i + 1, spec: m[1]!, evidence: line.trim() });
        }
      }
    } else if (isPy) {
      const m = /^\s*(?:from\s+(\.+[\w.]*)|import\s+(\.+[\w.]*))/.exec(line);
      const spec = m?.[1] ?? m?.[2];
      if (spec) out.push({ line: i + 1, spec, evidence: line.trim() });
    }
  }
  return out;
}

/** Relative import validation for one file against a set of repository paths. */
export function scanImportIssuesForFile(path: string, text: string, filePaths: Iterable<string>): ReviewFinding[] {
  const set = filePaths instanceof Set ? (filePaths as Set<string>) : new Set(filePaths);
  const raw: RawFinding[] = [];
  for (const imp of importSpecs(path, text)) {
    if (!resolveRelativeImport(path, imp.spec, set)) {
      raw.push({
        path,
        line: imp.line,
        rule: 'broken-import',
        evidence: imp.evidence,
        message: `Relative import '${imp.spec}' does not resolve to a file in this repository`,
      });
    }
  }
  return finalize(raw).sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line || a.rule.localeCompare(b.rule));
}

/** Cross-file relative import validation (JS/TS/Python). Exported for incremental caches. */
export function scanImportIssues(files: Array<{ path: string; text: string }>): ReviewFinding[] {
  const set = new Set(files.map((f) => f.path));
  const raw: RawFinding[] = [];
  for (const f of files) {
    for (const imp of importSpecs(f.path, f.text)) {
      if (!resolveRelativeImport(f.path, imp.spec, set)) {
        raw.push({
          path: f.path,
          line: imp.line,
          rule: 'broken-import',
          evidence: imp.evidence,
          message: `Relative import '${imp.spec}' does not resolve to a file in this repository`,
        });
      }
    }
  }
  return finalize(raw).sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line || a.rule.localeCompare(b.rule));
}

export function scanReviewFiles(files: Array<{ path: string; text: string }>): ReviewFinding[] {
  const out: ReviewFinding[] = [];
  for (const f of files) {
    for (const finding of scanReviewFile(f.path, f.text)) out.push(finding);
  }
  for (const finding of scanImportIssues(files)) out.push(finding);
  out.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line || a.rule.localeCompare(b.rule));
  return out;
}

export interface ReviewCounts {
  new: number;
  fixed: number;
  still: number;
  improved: number;
  worsened: number;
  current: number;
  errors: number;
  warnings: number;
  notes: number;
  suppressed: number;
  total: number;
}

export const EMPTY_REVIEW_COUNTS: ReviewCounts = {
  new: 0,
  fixed: 0,
  still: 0,
  improved: 0,
  worsened: 0,
  current: 0,
  errors: 0,
  warnings: 0,
  notes: 0,
  suppressed: 0,
  total: 0,
};

/**
 * Compare two finding sets by fingerprint and return after-findings annotated
 * with status plus fixed findings removed from after. Deterministic ordering.
 */
export function diffReviewFindings(
  before: ReviewFinding[],
  after: ReviewFinding[],
  opts: { emptyBaseline?: boolean } = {},
): { findings: ReviewFinding[]; counts: ReviewCounts } {
  const beforeMap = new Map(before.map((f) => [f.fingerprint, f]));
  const afterMap = new Map(after.map((f) => [f.fingerprint, f]));
  const out: ReviewFinding[] = [];
  const counts: ReviewCounts = { ...EMPTY_REVIEW_COUNTS };
  for (const f of after) {
    const prev = beforeMap.get(f.fingerprint);
    let status: ReviewStatus;
    const annotated: ReviewFinding = { ...f };
    if (opts.emptyBaseline) status = 'current';
    else if (!prev) status = 'new';
    else {
      const a = SEVERITY_RANK[f.severity];
      const b = SEVERITY_RANK[prev.severity];
      if (a < b) {
        status = 'improved';
        annotated.beforeSeverity = prev.severity;
      } else if (a > b) {
        status = 'worsened';
        annotated.beforeSeverity = prev.severity;
      } else status = 'still';
    }
    annotated.status = status;
    out.push(annotated);
    if (status === 'new') counts.new++;
    else if (status === 'still') counts.still++;
    else if (status === 'improved') counts.improved++;
    else if (status === 'worsened') counts.worsened++;
    else if (status === 'current') counts.current++;
    if (status === 'current' || status === 'new' || status === 'still' || status === 'improved' || status === 'worsened') {
      if (f.severity === 'error') counts.errors++;
      else if (f.severity === 'warn') counts.warnings++;
      else counts.notes++;
    }
  }
  for (const f of before) {
    if (afterMap.has(f.fingerprint)) continue;
    out.push({ ...f, status: 'fixed' });
    counts.fixed++;
  }
  const order: Record<ReviewStatus, number> = { worsened: 0, new: 1, still: 2, improved: 3, current: 4, fixed: 5 };
  out.sort(
    (a, b) =>
      order[a.status ?? 'still'] - order[b.status ?? 'still'] ||
      SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] ||
      a.path.localeCompare(b.path) ||
      a.line - b.line ||
      a.rule.localeCompare(b.rule),
  );
  counts.total = out.length;
  return { findings: out, counts };
}

export function reviewRisk(findings: ReviewFinding[]): { score: number; grade: 'low' | 'medium' | 'high' | 'critical'; factors: string[] } {
  let score = 0;
  const byRule = new Map<string, number>();
  const byCategory = new Map<string, number>();
  for (const f of findings) {
    if (f.status === 'fixed' || f.suppressed) continue;
    const weight = (f.severity === 'error' ? 14 : f.severity === 'warn' ? 5 : 1.5) * CONFIDENCE_RANK[f.confidence];
    score += weight;
    byRule.set(f.title, (byRule.get(f.title) ?? 0) + 1);
    byCategory.set(f.category, (byCategory.get(f.category) ?? 0) + 1);
  }
  const rounded = Math.min(100, Math.round(score));
  const grade = rounded >= 70 ? 'critical' : rounded >= 40 ? 'high' : rounded >= 15 ? 'medium' : 'low';
  const factors: string[] = [];
  const topRules = [...byRule.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 4);
  for (const [title, n] of topRules) factors.push(`${title} (${n})`);
  const topCats = [...byCategory.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 3);
  if (topCats.length) factors.push(`categories: ${topCats.map(([c, n]) => `${c} ${n}`).join(', ')}`);
  if (!factors.length) factors.push('no active review findings');
  return { score: rounded, grade, factors };
}

/** Parse `Fixes #12`, `Closes #3`, `Resolves #4` style links from a message. */
export function parseFixLinks(message: string): number[] {
  const out = new Set<number>();
  const re = /\b(?:fix(?:e[sd])?|close[sd]?|resolve[sd]?|address(?:e[sd])?)\s*:?\s*#(\d+)\b/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(message))) out.add(Number(m[1]));
  // Also accept a fix verb anywhere in the sentence plus issue mentions, e.g. "Fix debug output (#12)".
  if (/\b(?:fix(?:e[sd])?|close[sd]?|resolve[sd]?|address(?:e[sd])?)\b/i.test(message.replace(/#\d+/g, ''))) {
    for (const n of parseMentionLinks(message)) out.add(n);
  }
  return [...out].sort((a, b) => a - b);
}

/** Parse every #N issue reference from a message. */
export function parseMentionLinks(message: string): number[] {
  const out = new Set<number>();
  const re = /(?:^|[^\w#])#(\d+)\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(message))) out.add(Number(m[1]));
  return [...out].sort((a, b) => a - b);
}

export interface ReviewChangeInsights {
  changedFiles: string[];
  addedLines: number;
  removedLines: number;
  testsChanged: string[];
  docsChanged: string[];
  configChanged: string[];
  apiChanges: Array<{ path: string; name: string; kind: 'added' | 'removed' | 'signature' }>;
  impactedFiles: string[];
  routesAdded: string[];
  routesRemoved: string[];
  envAdded: string[];
  envRemoved: string[];
  manifestNotes: string[];
}

function exportsOf(path: string, text: string): Map<string, string> {
  const out = new Map<string, string>();
  if (!/\.(?:[cm]?[jt]sx?)$/i.test(path)) return out;
  const re = /\bexport\s+(?:default\s+)?(?:async\s+)?(?:function|class|const|let|var|interface|type|enum)\s+([A-Za-z_$][\w$]*)([^\n{;]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) out.set(m[1]!, m[0].replace(/\s+/g, ' ').trim());
  return out;
}

function routesOf(path: string, text: string): Set<string> {
  const out = new Set<string>();
  if (!/\.(?:[cm]?[jt]sx?|py)$/i.test(path)) return out;
  const re = /\.(?:get|post|put|delete|patch)\s*\(\s*['"`]([^'"`]+)['"`]|@\w+\.route\s*\(\s*['"]([^'"]+)['"]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) out.add(m[1] ?? m[2] ?? '');
  return out;
}

function envOf(text: string): Set<string> {
  const out = new Set<string>();
  const re = /(?:process\.env\.([A-Z][A-Z0-9_]*)|process\.env\[\s*['"]([A-Z][A-Z0-9_]*)['"]\s*\]|import\.meta\.env\.([A-Z][A-Z0-9_]*)|os\.environ(?:\.get)?[\[(]\s*['"]?([A-Z][A-Z0-9_]*))/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) out.add(m[1] ?? m[2] ?? m[3] ?? m[4] ?? '');
  return out;
}

function isConfigReviewPath(path: string): boolean {
  return /\.(?:json|jsonc|toml|ya?ml|ini|cfg|conf)$/i.test(path) || /(^|\/)(?:package\.json|tsconfig.*\.json|vite\.config\.[cm]?[jt]s|Dockerfile|Makefile|go\.mod|Cargo\.toml)$/i.test(path);
}

/** Cross-file change insights for the IDE Review summary and commit/PR briefs. */
export function analyzeReviewChange(beforeFiles: Array<{ path: string; text: string }>, afterFiles: Array<{ path: string; text: string }>): ReviewChangeInsights {
  const before = new Map(beforeFiles.map((f) => [f.path, f.text]));
  const after = new Map(afterFiles.map((f) => [f.path, f.text]));
  const paths = [...new Set([...before.keys(), ...after.keys()])].sort();
  const changed: string[] = [];
  let addedLines = 0;
  let removedLines = 0;
  const apiChanges: ReviewChangeInsights['apiChanges'] = [];
  const routesAdded: string[] = [];
  const routesRemoved: string[] = [];
  const envAdded: string[] = [];
  const envRemoved: string[] = [];
  const changedTargets = new Set<string>();
  for (const path of paths) {
    const a = before.get(path);
    const b = after.get(path);
    if (a === b) continue;
    changed.push(path);
    changedTargets.add(path);
    if (a === undefined) {
      addedLines += splitNormalized(b ?? '').length;
      for (const [name] of exportsOf(path, b ?? '')) apiChanges.push({ path, name, kind: 'added' });
      for (const r of routesOf(path, b ?? '')) routesAdded.push(`${path}: ${r}`);
      for (const v of envOf(b ?? '')) envAdded.push(v);
    } else if (b === undefined) {
      removedLines += splitNormalized(a).length;
      for (const [name] of exportsOf(path, a)) apiChanges.push({ path, name, kind: 'removed' });
      for (const r of routesOf(path, a)) routesRemoved.push(`${path}: ${r}`);
      for (const v of envOf(a)) envRemoved.push(v);
    } else {
      const ops = diffOps(splitNormalized(a), splitNormalized(b)).ops;
      for (const op of ops) {
        if (op.type === 'insert') addedLines++;
        else if (op.type === 'delete') removedLines++;
      }
      const ea = exportsOf(path, a);
      const eb = exportsOf(path, b);
      for (const [name, sig] of eb) {
        if (!ea.has(name)) apiChanges.push({ path, name, kind: 'added' });
        else if (ea.get(name) !== sig) apiChanges.push({ path, name, kind: 'signature' });
      }
      for (const name of ea.keys()) if (!eb.has(name)) apiChanges.push({ path, name, kind: 'removed' });
      const ra = routesOf(path, a);
      const rb = routesOf(path, b);
      for (const r of rb) if (!ra.has(r)) routesAdded.push(`${path}: ${r}`);
      for (const r of ra) if (!rb.has(r)) routesRemoved.push(`${path}: ${r}`);
      const va = envOf(a);
      const vb = envOf(b);
      for (const v of vb) if (!va.has(v)) envAdded.push(v);
      for (const v of va) if (!vb.has(v)) envRemoved.push(v);
    }
  }
  const afterSet = new Set(after.keys());
  // Every path that equals a changed file, or is a prefix of one ending before a '.' or '/',
  // is a valid import target stem; checking membership is O(1) instead of scanning all targets.
  const targetStems = new Set<string>();
  for (const c of changedTargets) {
    targetStems.add(c);
    for (let i = 0; i < c.length; i++) {
      const ch = c.charCodeAt(i);
      if (ch === 46 || ch === 47) targetStems.add(c.slice(0, i));
    }
  }
  const impacted = new Set<string>();
  for (const f of afterFiles) {
    if (changedTargets.has(f.path)) continue;
    const specs = importSpecs(f.path, f.text);
    if (!specs.length) continue;
    let dir: string[] | undefined;
    for (const imp of specs) {
      if (!imp.spec.startsWith('.')) continue;
      if (!dir) dir = f.path.split('/').slice(0, -1);
      const out = [...dir];
      for (const part of imp.spec.split('/')) {
        if (part === '.' || part === '') continue;
        if (part === '..') out.pop();
        else out.push(part);
      }
      if (targetStems.has(out.join('/'))) {
        impacted.add(f.path);
        break;
      }
    }
  }
  const manifestNotes: string[] = [];
  if (changed.includes('package.json') && afterSet.has('package.json')) {
    const hasLock = ['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lockb'].some((n) => afterSet.has(n));
    if (!hasLock) manifestNotes.push('package.json changed without a lockfile in the repository');
  }
  return {
    changedFiles: changed,
    addedLines,
    removedLines,
    testsChanged: changed.filter(isTestPath),
    docsChanged: changed.filter(isDocsPath),
    configChanged: changed.filter(isConfigReviewPath),
    apiChanges: apiChanges.slice(0, 60),
    impactedFiles: [...impacted].sort().slice(0, 60),
    routesAdded: [...new Set(routesAdded)],
    routesRemoved: [...new Set(routesRemoved)],
    envAdded: [...new Set(envAdded)],
    envRemoved: [...new Set(envRemoved)],
    manifestNotes,
  };
}

export function findingSeverityRank(s: ReviewSeverity): number {
  return SEVERITY_RANK[s];
}

export function ruleInfo(id: string): ReviewRuleInfo | undefined {
  return RULE_MAP.get(id);
}
