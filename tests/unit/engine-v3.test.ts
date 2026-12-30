import { beforeEach, describe, expect, it } from 'vitest';
import { computeFileReport } from '../../src/engine/report';
import {
  analyzeForCommit,
  analyzeWorkspace,
  clearAnalysisCache,
  commitPlanFor,
  layerBreakdown,
  limitsLine,
  shouldIncludeRepoMap,
} from '../../src/engine/analysis';
import type { WorkspaceAnalysisInput } from '../../src/engine/model';
import type { FileReport } from '../../src/engine/types';

function report(path: string, oldText: string, newText: string): FileReport {
  const kind = !oldText ? 'added' : !newText ? 'deleted' : 'modified';
  return computeFileReport({ path, kind, oldText, newText });
}

function sampleInput(): WorkspaceAnalysisInput {
  const utilOld = `export function add(a: number, b: number): number {\n  return a + b;\n}\n`;
  const utilNew = `export function add(a: number, b: number): number {\n  return a + b;\n}\n\nexport function subtract(a: number, b: number): number {\n  return a - b;\n}\n`;
  const indexOld = `import { add } from './util';\n\nconsole.log(add(1, 2));\n`;
  const indexNew = `import { add, subtract } from './util';\n\nconsole.log(add(1, 2));\nconsole.log(subtract(5, 2));\n`;
  const testOld = `import { add } from '../src/util';\n\ntest('add', () => {\n  expect(add(1, 2)).toBe(3);\n});\n`;
  const testNew = `import { add, subtract } from '../src/util';\n\ntest('add', () => {\n  expect(add(1, 2)).toBe(3);\n});\n\ntest('subtract', () => {\n  expect(subtract(5, 2)).toBe(3);\n});\n`;
  const readmeOld = `# Math\n\nAdds numbers.\n`;
  const readmeNew = `# Math\n\nAdds and subtracts numbers.\n\n## Usage\n\n\`\`\`ts\nimport { add, subtract } from './src/util';\n\`\`\`\n`;
  const texts: WorkspaceAnalysisInput['texts'] = {
    'src/util.ts': { oldText: utilOld, newText: utilNew },
    'src/index.ts': { oldText: indexOld, newText: indexNew },
    'tests/util.test.ts': { oldText: testOld, newText: testNew },
    'README.md': { oldText: readmeOld, newText: readmeNew },
  };
  return {
    reports: Object.entries(texts).map(([p, t]) => report(p, t.oldText, t.newText)),
    texts,
    referenceFiles: [{ path: 'src/other.ts', text: `export const untouched = 1;\n` }],
    history: [{ id: 'r1', message: 'Add initial add() helper', at: 1000 }],
  };
}

function stable(analysis: ReturnType<typeof analyzeWorkspace>): string {
  // Timings are the only non-deterministic part of the analysis.
  const { timings: _timings, input: _input, ...rest } = analysis;
  return JSON.stringify(rest);
}

describe('engine v3: workspace analysis', () => {
  beforeEach(() => clearAnalysisCache());

  it('builds source models, a dependency graph and inferences', () => {
    const input = sampleInput();
    const analysis = analyzeWorkspace(input);
    expect(Object.keys(analysis.files).sort()).toEqual(['README.md', 'src/index.ts', 'src/util.ts', 'tests/util.test.ts']);
    expect(analysis.fileCount).toBe(4);
    expect(analysis.files['src/util.ts']!.language).toBe('typescript');
    expect(analysis.files['src/util.ts']!.exports.map((e) => e.name)).toContain('subtract');
    expect(analysis.files['src/index.ts']!.imports.map((i) => i.source)).toContain('./util');

    const utilNode = analysis.graph.nodes['src/util.ts'];
    expect(utilNode).toBeDefined();
    expect(utilNode!.exports.some((e) => e.name === 'subtract')).toBe(true);
    expect(utilNode!.importedBy).toContain('src/index.ts');
    expect(analysis.graph.stats.internalEdges).toBeGreaterThanOrEqual(2);
    expect(analysis.graph.nodes['tests/util.test.ts']?.isTest).toBe(true);
    expect(analysis.graph.nodes['README.md']?.isDocs).toBe(true);
    expect(analysis.graph.stats.languages.typescript).toBeGreaterThanOrEqual(2);

    const utilInference = analysis.inferences.find((i) => i.path === 'src/util.ts');
    expect(utilInference).toBeDefined();
    expect(utilInference!.summary.length).toBeGreaterThan(0);
    expect(utilInference!.primaryIntent).toBeTruthy();
    expect(utilInference!.directDependents).toContain('src/index.ts');
    expect(utilInference!.behavior.length).toBeGreaterThan(0);
    expect(analysis.signals.headline.length).toBeGreaterThan(0);
    expect(['low', 'medium', 'high', 'critical']).toContain(analysis.signals.riskGrade);
    expect(analysis.signals.summary.length).toBeGreaterThan(0);
  });

  it('produces a deterministic conventional commit plan', () => {
    const a = analyzeWorkspace(sampleInput());
    clearAnalysisCache();
    const b = analyzeWorkspace(sampleInput());
    expect(stable(a)).toBe(stable(b));
    expect(a.commit).toEqual(b.commit);

    const plan = a.commit;
    expect(plan.header).toMatch(/^[a-z]+(\([^)]+\))?!?: .+/);
    expect(plan.subject.length).toBeGreaterThan(0);
    expect(plan.message.startsWith(plan.header)).toBe(true);
    expect(['low', 'medium', 'high']).toContain(plan.confidence);
    expect(plan.stats.files).toBe(4);
    expect(plan.stats.tests).toBe(1);
    expect(plan.stats.docs).toBe(1);
    expect(plan.stats.added).toBeGreaterThan(0);
    expect(plan.reasons.length).toBeGreaterThan(0);
    expect(plan.branchName).toMatch(/^[a-z0-9][a-z0-9/_-]*$/);
    expect(plan.prTitle.length).toBeGreaterThan(0);
    expect(['feat', 'fix', 'refactor', 'test', 'docs', 'chore']).toContain(plan.type);
    expect(commitPlanFor(sampleInput())).toEqual(plan);
    expect(analyzeForCommit(sampleInput()).commit).toEqual(plan);
  });

  it('packs context within budget and exposes helpers', () => {
    const analysis = analyzeWorkspace(sampleInput());
    expect(analysis.context.sections.length).toBeGreaterThan(0);
    expect(analysis.context.sections.map((s) => s.id)).toContain('overview');
    const priorities = analysis.context.sections.map((s) => s.priority);
    expect(priorities).toEqual([...priorities].sort((x, y) => x - y));
    expect(analysis.context.repoMap.length).toBeGreaterThan(0);
    expect(shouldIncludeRepoMap(analysis)).toBe(true);
    expect(limitsLine(analysis)).toBeTypeOf('string');
    const layers = layerBreakdown(analysis);
    expect(Array.isArray(layers)).toBe(true);
    expect(layers.reduce((n, l) => n + l.count, 0)).toBeGreaterThan(0);
  });

  it('stays honest about empty and oversized inputs', () => {
    const empty = analyzeWorkspace({ reports: [], texts: {} });
    expect(empty.fileCount).toBe(0);
    expect(empty.inferences).toEqual([]);
    expect(empty.signals.riskGrade).toBe('low');
    expect(empty.commit.header.length).toBeGreaterThan(0);
    expect(empty.commit.stats.files).toBe(0);
    expect(shouldIncludeRepoMap(empty)).toBe(false);

    const reports: FileReport[] = [];
    const texts: WorkspaceAnalysisInput['texts'] = {};
    for (let i = 0; i < 420; i++) {
      const path = `src/f${i}.ts`;
      const oldText = `export const v${i} = ${i};\n`;
      const newText = `export const v${i} = ${i + 1};\n`;
      reports.push(report(path, oldText, newText));
      texts[path] = { oldText, newText };
    }
    const big = analyzeWorkspace({ reports, texts });
    expect(big.limits.length).toBeGreaterThan(0);
    expect(limitsLine(big)).toContain('400');
    expect(Object.keys(big.files).length).toBeLessThanOrEqual(400);
  });
});
