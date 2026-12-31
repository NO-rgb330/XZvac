import { describe, expect, it } from 'vitest';
import { parseSource } from '../../src/engine/source';
import { validateCommitMessage, parseCommitMessage } from '../../src/engine/commit';
import { analyzeWorkspace } from '../../src/engine/analysis';
import { computeFileReport } from '../../src/engine/report';
import { diffOps } from '../../src/engine/diff';

describe('audit regressions: source parsing', () => {
  it('extracts route handlers after the path argument', () => {
    const model = parseSource(
      'server.ts',
      `app.get('/users', listUsers);\nrouter.post("/users", createUser);\n// app.get('/commented', nope);\n`,
    );
    const routes = model.routes.filter((r) => r.path.startsWith('/'));
    const get = routes.find((r) => r.method === 'GET' && r.path === '/users');
    expect(get?.handler).toBe('listUsers');
    const post = routes.find((r) => r.method === 'POST' && r.path === '/users');
    expect(post?.handler).toBe('createUser');
    expect(routes.some((r) => r.path === '/commented')).toBe(false);
  });

  it('reads Python __all__ exports from real string literals', () => {
    const model = parseSource('pkg/__init__.py', `__all__ = ['public_fn', "Other"]\n\ndef public_fn():\n    return 1\n`);
    expect(model.exports.map((e) => e.name)).toEqual(['public_fn', 'Other']);
    expect(model.exports.every((e) => e.kind === 're-export')).toBe(true);
  });

  it('parses language-specific comments including inline block comments', () => {
    const ts = parseSource('a.ts', `/* TODO: fix edge */\nconst x = 1;\n// FIXME: later\n// NOTE: keep\n`);
    expect(ts.comments.map((c) => c.text)).toEqual(expect.arrayContaining(['TODO: fix edge', 'FIXME: later', 'NOTE: keep']));
    expect(ts.comments.find((c) => c.text.includes('edge'))?.marker).toBe('TODO');

    const py = parseSource('a.py', `# TODO: python note\nx = 1\n`);
    expect(py.comments[0]?.text).toBe('TODO: python note');

    const md = parseSource('a.md', `<!-- NOTE: markdown note -->\n# Title\n`);
    expect(md.comments.some((c) => c.text.includes('markdown note') && c.marker === 'NOTE')).toBe(true);
  });
});

describe('audit regressions: commit validation and scope', () => {
  it('keeps the first body line when validating a commit message', () => {
    const message = 'fix(core): correct route handler\n\nHandle trailing commas in handler detection.\n\nCloses: #12\n';
    const result = validateCommitMessage(message);
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.hasBody).toBe(true);
    expect(result.hasFooter).toBe(true);
    const parsed = parseCommitMessage(message);
    expect(parsed?.body[0]).toBe('Handle trailing commas in handler detection.');
  });

  it('omits generic index scope from a generated commit header', () => {
    const oldText = 'export const value = 1;\n';
    const newText = 'export const value = 2;\n';
    const analysis = analyzeWorkspace({
      reports: [computeFileReport({ path: 'index.ts', kind: 'modified', oldText, newText })],
      texts: { 'index.ts': { oldText, newText } },
    });
    expect(analysis.commit.header).not.toContain('(index)');
  });
});

describe('audit regressions: diff empty sides', () => {
  it('handles empty left or right sides without approximation', () => {
    const add = diffOps([], ['a', 'b']);
    expect(add.approximate).toBe(false);
    expect(add.ops.map((o) => [o.type, o.text])).toEqual([['insert', 'a'], ['insert', 'b']]);
    const del = diffOps(['a', 'b'], []);
    expect(del.approximate).toBe(false);
    expect(del.ops.map((o) => [o.type, o.text])).toEqual([['delete', 'a'], ['delete', 'b']]);
  });
});
