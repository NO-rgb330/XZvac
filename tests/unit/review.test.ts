import { describe, expect, it } from 'vitest';
import {
  analyzeReviewChange,
  diffReviewFindings,
  parseFixLinks,
  parseMentionLinks,
  reviewRisk,
  scanReviewFile,
  scanReviewFiles,
} from '../../src/engine/review';

describe('deterministic review scanner', () => {
  it('finds common security, correctness and maintainability findings with evidence', () => {
    const text = [
      'const password = "hunter22222";',
      'eval("2 + 2");',
      'const loose = a == b;',
      '// TODO: clean this up',
      'console.log("debug");',
      'try { risky(); } catch (e) {}',
      'const x: any = 1;',
      'document.body.innerHTML = userInput;',
      'const bad = "http://example.invalid/api";',
      'function longOne() {',
      '  return 1;',
      '}',
      '<<<<<<< HEAD',
      '=======',
      '>>>>>>> branch',
    ].join('\n');
    const findings = scanReviewFile('src/app.ts', text);
    const rules = findings.map((f) => f.rule);
    expect(rules).toEqual(
      expect.arrayContaining([
        'secret',
        'eval',
        'loose-equality',
        'todo-marker',
        'debug-leftover',
        'empty-catch',
        'any-type',
        'inner-html',
        'merge-conflict',
      ]),
    );
    const secret = findings.find((f) => f.rule === 'secret')!;
    expect(secret.evidence).not.toContain('hunter22222');
    expect(secret.severity).toBe('error');
    expect(secret.fingerprint).toMatch(/^[a-z0-9]+$/);
    expect(secret.suggestion.length).toBeGreaterThan(0);
    // Deterministic fingerprint and ordering.
    expect(scanReviewFile('src/app.ts', text)).toEqual(findings);
  });

  it('flags invalid JSON, unbalanced brackets, weak crypto, shell/SQL injection and large files', () => {
    expect(scanReviewFile('package.json', '{ "a": }').some((f) => f.rule === 'json-invalid')).toBe(true);
    expect(scanReviewFile('src/bad.ts', 'function a() {\n  return 1;\n').some((f) => f.rule === 'unbalanced-brackets')).toBe(true);
    const sec = scanReviewFile(
      'src/sec.js',
      [
        'const h = crypto.createHash("md5");',
        'execSync("ls " + userInput);',
        'db.query("SELECT * FROM users WHERE id = " + id);',
        'const url = "http://insecure.example.com/x";',
      ].join('\n'),
    );
    const rules = sec.map((f) => f.rule);
    expect(rules).toEqual(expect.arrayContaining(['weak-crypto', 'shell-inject', 'sql-inject', 'insecure-http']));
    const big = Array.from({ length: 2600 }, (_, i) => `const x${i} = ${i};`).join('\n');
    expect(scanReviewFile('src/big.ts', big).some((f) => f.rule === 'large-file')).toBe(true);
  });

  it('does not flag clean code or JSON', () => {
    expect(scanReviewFile('src/clean.ts', 'export const answer = 42;\nexport function add(a: number, b: number) {\n  return a + b;\n}\n').map((f) => f.rule)).toEqual([]);
    expect(scanReviewFile('ok.json', '{"name":"x"}\n').map((f) => f.rule)).toEqual([]);
  });

  it('diffs findings into new, fixed, improved and worsened by stable fingerprint', () => {
    const before = scanReviewFiles([
      { path: 'a.ts', text: 'eval("1");\nconsole.log("x");\n// TODO: later\n' },
    ]);
    const after = scanReviewFiles([
      { path: 'a.ts', text: '// TODO: later\nexecSync("rm " + input);\n' },
    ]);
    const diff = diffReviewFindings(before, after);
    const fixed = diff.findings.filter((f) => f.status === 'fixed').map((f) => f.rule).sort();
    const isNew = diff.findings.filter((f) => f.status === 'new').map((f) => f.rule).sort();
    expect(fixed).toEqual(['debug-leftover', 'eval']);
    expect(isNew).toContain('shell-inject');
    expect(diff.findings.find((f) => f.rule === 'todo-marker')?.status).toBe('still');
    expect(diff.counts.fixed).toBe(2);
    expect(diff.counts.new).toBeGreaterThanOrEqual(1);
    // Moving a line without changing evidence keeps the fingerprint.
    const moved = scanReviewFile('a.ts', 'console.log("x");\n// TODO: later\neval("1");\n');
    const beforeTodo = before.find((f) => f.rule === 'todo-marker')!;
    expect(moved.find((f) => f.rule === 'todo-marker')!.fingerprint).toBe(beforeTodo.fingerprint);
    // Empty baseline marks findings current.
    const empty = diffReviewFindings([], scanReviewFile('a.ts', 'eval("1");\n'), { emptyBaseline: true });
    expect(empty.findings[0]?.status).toBe('current');
  });

  it('computes deterministic risk grades', () => {
    const clean = reviewRisk([]);
    expect(clean.grade).toBe('low');
    const findings = scanReviewFile('a.ts', 'const password = "hunter22222";\neval("1");\nconsole.log("x");\n');
    const risk = reviewRisk(findings);
    expect(risk.score).toBeGreaterThan(20);
    expect(risk.factors.length).toBeGreaterThan(0);
    expect(['medium', 'high', 'critical']).toContain(risk.grade);
    const suppressed = findings.map((f) => ({ ...f, suppressed: true }));
    expect(reviewRisk(suppressed).score).toBe(0);
  });

  it('parses fix links and mention links', () => {
    expect(parseFixLinks('Fix debug output (#12) and closes #7, resolves #3')).toEqual([3, 7, 12]);
    expect(parseFixLinks('Fixes: #4; fixed #4')).toEqual([4]);
    expect(parseMentionLinks('Related to #2, see #9 and #2')).toEqual([2, 9]);
    expect(parseFixLinks('Refactor input handling (#5)')).toEqual([]);
  });
});

describe('v1.0.15 semantic-lite and cross-file review additions', () => {
  it('flags unawaited async calls, unguarded lookups, unreachable code, missing returns and leaks', () => {
    const text = [
      'declare function fetch(u: string): Promise<unknown>;',
      'fetch("/api/users");',
      'const el = document.getElementById("x").value;',
      'function needsReturn(): number {',
      '}',
      'function dead(): number {',
      '  return 1;',
      '  console.log("unreachable");',
      '}',
      'const fd = fs.openSync("data.txt");',
    ].join('\n');
    const rules = scanReviewFile('src/a.ts', text).map((f) => f.rule);
    expect(rules).toEqual(expect.arrayContaining(['floating-promise', 'null-deref', 'missing-return', 'unreachable-code', 'resource-leak']));
  });

  it('detects relative imports that do not resolve in the repository file set', () => {
    const findings = scanReviewFiles([
      { path: 'src/a.ts', text: "import { x } from './missing';\nexport const a = 1;\n" },
      { path: 'src/b.ts', text: "import { a } from './a';\nexport const b = a;\n" },
    ]);
    const broken = findings.filter((f) => f.rule === 'broken-import');
    expect(broken).toHaveLength(1);
    expect(broken[0]!.path).toBe('src/a.ts');
    expect(broken[0]!.severity).toBe('error');
  });

  it('builds cross-file change insights (API changes, impact, routes, env, manifests, tests/docs)', () => {
    const before = [
      { path: 'src/a.ts', text: "import http from 'http';\nexport function oldApi() { return process.env.OLD_FLAG; }\napp.get('/old', handler);\n" },
      { path: 'src/use.ts', text: "import { oldApi } from './a';\nexport const used = oldApi;\n" },
      { path: 'README.md', text: '# Demo\n' },
      { path: 'package.json', text: '{"name":"demo"}\n' },
    ];
    const after = [
      { path: 'src/a.ts', text: "import http from 'http';\nexport function oldApi() { return process.env.OLD_FLAG; }\nexport function newApi() { return process.env.NEW_FLAG; }\napp.get('/old', handler);\napp.post('/new', handler);\n" },
      { path: 'src/use.ts', text: "import { oldApi } from './a';\nexport const used = oldApi;\n" },
      { path: 'README.md', text: '# Demo\n\nUpdated docs.\n' },
      { path: 'tests/a.test.ts', text: 'export const ok = true;\n' },
      { path: 'package.json', text: '{"name":"demo","dependencies":{"x":"1.0.0"}}\n' },
    ];
    const ins = analyzeReviewChange(before, after);
    expect(ins.changedFiles).toEqual(expect.arrayContaining(['src/a.ts', 'README.md', 'tests/a.test.ts', 'package.json']));
    expect(ins.addedLines).toBeGreaterThan(0);
    expect(ins.testsChanged).toContain('tests/a.test.ts');
    expect(ins.docsChanged).toContain('README.md');
    expect(ins.configChanged).toContain('package.json');
    expect(ins.apiChanges).toEqual(expect.arrayContaining([{ path: 'src/a.ts', name: 'newApi', kind: 'added' }]));
    expect(ins.impactedFiles).toContain('src/use.ts');
    expect(ins.routesAdded.join(' ')).toContain('/new');
    expect(ins.envAdded).toContain('NEW_FLAG');
    expect(ins.manifestNotes.join(' ')).toContain('lockfile');
  });
});
