/**
 * Core-side helpers for the deterministic diff / prompt engine (Summariser v2).
 * Loaded lazily by the core worker; never blocks the UI, never touches the network.
 */
import type { Vfs } from '../vfs/vfs';
import type { Inode, StoredSnapshot } from '../vfs/types';
import { SYS_IDS } from '../vfs/types';
import { blobMap, changedFiles, formatCounts } from '../lib/diff';
import { relativeTime } from './format';
import type {
  PromptAnalysisSummary,
  PromptBuildOptions,
  PromptBuildOutput,
  PromptData,
  PromptInput,
  PromptRevertInput,
  PromptRevertResult,
  PromptUndoResult,
  ReplyApplyResult,
  ReplyPreviewFile,
  ReplyPreviewResult,
  TabSnapshotInfo,
  TabSummaryResult,
} from './protocol';
import type { FileReport, Hunk } from '../engine/types';
import { decodeTextBytes, encodeText } from '../vfs/text';
import { revertHunkText, RevertHunkError } from '../engine/revert';
import { buildPrompt, fence, objectiveFor, PRESETS, TOKEN_BUDGETS, type PromptFile, type Section } from '../engine/assemble';
import { computeFileReport, lineRanges, refreshWorkspaceIssues, reportWhat } from '../engine/report';
import { classifyFiles, type FileFacts } from '../engine/classify';
import { formatIssue } from '../engine/issues';
import { planReplyPatches } from '../engine/patch';
import { isTestPath } from '../engine/symbols';
import { analyzeWorkspace } from '../engine/analysis';
import type { WorkspaceAnalysis, WorkspaceAnalysisInput } from '../engine/model';
import { intentMix, renderReviewFocus } from '../engine/signals';
import { diffReviewFindings, reviewRisk, scanReviewFiles } from '../engine/review';

const HOME = '/home/user';
const TEXT_LIMIT = 2 * 1024 * 1024;
const REF_LIMIT = 512 * 1024;
const REF_FILES_MAX = 300;
const WORKSPACE_FILES_MAX = 200;
const TEXTISH =
  /\.(txt|text|md|markdown|json|jsonc|csv|tsv|log|ini|cfg|conf|yml|yaml|toml|xml|html?|css|scss|less|js|mjs|cjs|ts|tsx|jsx|py|rb|go|rs|c|h|cc|cpp|hpp|java|kt|swift|php|sh|bash|zsh|bat|cmd|ps1|sql|xzc)$/i;

export function homeDir(vfs: Vfs): Inode | undefined {
  return vfs.tree.get(SYS_IDS.user) ?? vfs.tree.lookup(HOME);
}

export function relPath(path: string): string {
  return path.replace(/^\/home\/user\/?/, '').replace(/^\/+/, '');
}

/** Normalise a user-supplied path to a workspace-relative one; null when it escapes /home/user. */
export function resolveRel(inputPath: string): string | null {
  let p = (inputPath ?? '').trim().replace(/\\/g, '/');
  if (!p) return '';
  if (p.startsWith('/home/user/')) p = p.slice('/home/user/'.length);
  else if (p === '/home/user') return '';
  else if (p.startsWith('/')) return null;
  p = p.replace(/^\.\//, '').replace(/\/+/g, '/');
  const parts = p.split('/').filter(Boolean);
  if (parts.some((x) => x === '..' || x === '.')) return null;
  return parts.join('/');
}

interface BlobRead {
  text?: string;
  binary?: boolean;
  tooLarge?: boolean;
  missing?: boolean;
}

async function readBlobText(vfs: Vfs, blobId: string, size: number, limit = TEXT_LIMIT): Promise<BlobRead> {
  if (size > limit) return { tooLarge: true };
  let file: File;
  try {
    file = await vfs.io.open(blobId);
  } catch {
    return { missing: true };
  }
  try {
    const head = new Uint8Array(await file.slice(0, Math.min(size, 4096)).arrayBuffer());
    if (head.includes(0)) return { binary: true };
    const all = new Uint8Array(await file.slice(0, limit).arrayBuffer());
    return { text: new TextDecoder('utf-8', { fatal: false }).decode(all) };
  } catch {
    return { missing: true };
  }
}

interface ReferenceFile {
  path: string;
  text: string;
}

async function loadReferenceFiles(vfs: Vfs, exclude: Set<string>): Promise<ReferenceFile[]> {
  const home = homeDir(vfs);
  if (!home) return [];
  const out: ReferenceFile[] = [];
  for (const n of vfs.tree.descendants(home.id)) {
    if (out.length >= REF_FILES_MAX) break;
    if (n.type !== 'file' || !n.blobId) continue;
    const rel = relPath(vfs.tree.pathOf(n.id));
    if (exclude.has(rel)) continue;
    if (n.size > REF_LIMIT) continue;
    if (!TEXTISH.test(n.name)) continue;
    const t = await readBlobText(vfs, n.blobId, n.size, REF_LIMIT);
    if (t.text !== undefined) out.push({ path: rel, text: t.text });
  }
  return out;
}

function snapshotEntries(vfs: Vfs): { before: Record<string, { blobId: string; size: number; mime: string }>; after: Record<string, { blobId: string; size: number; mime: string; node: Inode }> } {
  const before: Record<string, { blobId: string; size: number; mime: string }> = {};
  const after: Record<string, { blobId: string; size: number; mime: string; node: Inode }> = {};
  const home = homeDir(vfs);
  if (home) {
    for (const n of vfs.tree.descendants(home.id)) {
      if (n.type !== 'file' || !n.blobId) continue;
      after[relPath(vfs.tree.pathOf(n.id))] = { blobId: n.blobId, size: n.size, mime: n.mime, node: n };
    }
  }
  return { before, after };
}

function snapshotBefore(snap: StoredSnapshot | undefined): Record<string, { blobId: string; size: number; mime: string }> {
  const before: Record<string, { blobId: string; size: number; mime: string }> = {};
  if (snap) {
    for (const [p, f] of Object.entries(snap.files)) before[relPath(p)] = { blobId: f.blobId, size: f.size, mime: f.mime };
  }
  return before;
}

/** True when a workspace-relative path is inside a checkpoint's partial scope (or it has none). */
function inSnapshotScope(snap: StoredSnapshot | undefined, rel: string): boolean {
  if (!snap?.scope?.length) return true;
  return snap.scope.some((p) => {
    const s = relPath(p);
    return s === '' || rel === s || rel.startsWith(s + '/');
  });
}

function filterByScope<T>(map: Record<string, T>, snap: StoredSnapshot | undefined): Record<string, T> {
  if (!snap?.scope?.length) return map;
  const out: Record<string, T> = {};
  for (const [k, v] of Object.entries(map)) if (inSnapshotScope(snap, k)) out[k] = v;
  return out;
}

function snapshotDiffMaps(
  vfs: Vfs,
  snap: StoredSnapshot | undefined,
): {
  before: Record<string, { blobId: string; size: number; mime: string }>;
  after: Record<string, { blobId: string; size: number; mime: string; node: Inode }>;
} {
  const before = snapshotBefore(snap);
  const { after } = snapshotEntries(vfs);
  if (!snap?.scope?.length) return { before, after };
  return { before: filterByScope(before, snap), after: filterByScope(after, snap) };
}

function findSnapshot(vfs: Vfs, id?: string): StoredSnapshot | undefined {
  if (!id) return vfs.snapshots.at(-1);
  const exact = vfs.snapshots.find((s) => s.id === id);
  if (exact) return exact;
  const matches = vfs.snapshots.filter((s) => s.id.startsWith(id));
  if (matches.length === 1) return matches[0];
  return vfs.snapshots.at(-1);
}

/** Find a checkpoint by full id or unique prefix (as printed in lists). */
export function resolveSnapshot(vfs: Vfs, id: string): { snap: StoredSnapshot } | { error: string } {
  const want = id.trim();
  if (!want) return { error: 'Say which checkpoint: use the 7-character id from log --commits.' };
  const exact = vfs.snapshots.find((s) => s.id === want);
  if (exact) return { snap: exact };
  const matches = vfs.snapshots.filter((s) => s.id.startsWith(want));
  if (matches.length === 1) return { snap: matches[0]! };
  if (matches.length > 1) return { error: `'${want}' matches ${matches.length} checkpoints; type more of the id.` };
  return { error: `No checkpoint matches '${want}'. Type 'log --commits' to see them.` };
}

export interface CompareResult {
  ok: boolean;
  errors: string[];
  from?: StoredSnapshot;
  to?: StoredSnapshot;
  reports: FileReport[];
  texts: Record<string, { oldText: string; newText: string }>;
  added: number;
  removed: number;
  analysis?: WorkspaceAnalysis;
}

/** Compare two checkpoints (summary <a> <b>). All text comes from blob reads; nothing is modified. */
export async function compareSnapshots(vfs: Vfs | null, aId: string, bId: string): Promise<CompareResult> {
  const empty: CompareResult = { ok: false, errors: [], reports: [], texts: {}, added: 0, removed: 0 };
  if (!vfs) return { ...empty, errors: ['XZvac storage is not open.'] };
  const a = resolveSnapshot(vfs, aId);
  const b = resolveSnapshot(vfs, bId);
  const errors: string[] = [];
  if ('error' in a) errors.push(a.error);
  if ('error' in b) errors.push(b.error);
  if (errors.length || 'error' in a || 'error' in b) return { ...empty, errors };
  const from = a.snap;
  const to = b.snap;
  const beforeMap: Record<string, { blobId: string; size: number; mime: string }> = {};
  const afterMap: Record<string, { blobId: string; size: number; mime: string }> = {};
  for (const [p, f] of Object.entries(from.files)) beforeMap[relPath(p)] = f;
  for (const [p, f] of Object.entries(to.files)) afterMap[relPath(p)] = f;
  const changes = changedFiles(blobMap(beforeMap), blobMap(afterMap)).slice(0, WORKSPACE_FILES_MAX);
  const referenceFiles = await loadReferenceFiles(vfs, new Set(changes.flatMap((c) => (c.from ? [c.path, c.from] : [c.path]))));
  const testChanged = changes.some((c) => isTestPath(c.path));
  const rulesOff = String(vfs.getSetting<string>('prompt.rules.off', ''));
  const offSet = new Set(rulesOff.split(',').map((x) => x.trim()).filter(Boolean));
  const texts: Record<string, { oldText: string; newText: string }> = {};
  const reports = [];
  let added = 0;
  let removed = 0;
  for (const c of changes) {
    const oldSpec = c.from ? beforeMap[c.from] : beforeMap[c.path];
    const newSpec = afterMap[c.path];
    let oldText = '';
    let newText = '';
    let binary = false;
    let tooLarge = false;
    if (oldSpec && c.kind !== 'added') {
      const r = await readBlobText(vfs, oldSpec.blobId, oldSpec.size);
      if (r.binary) binary = true;
      if (r.tooLarge) tooLarge = true;
      oldText = r.text ?? '';
    }
    if (newSpec && c.kind !== 'deleted') {
      const r = await readBlobText(vfs, newSpec.blobId, newSpec.size);
      if (r.binary) binary = true;
      if (r.tooLarge) tooLarge = true;
      newText = r.text ?? '';
    }
    texts[c.path] = { oldText, newText };
    const rep = computeFileReport({
      path: c.path,
      ...(c.from ? { oldPath: c.from } : {}),
      kind: c.kind,
      oldText,
      newText,
      referenceFiles,
      rulesOff: offSet,
      testChanged,
      ...(binary ? { binary: true } : {}),
      ...(tooLarge ? { tooLarge: true } : {}),
    });
    added += rep.added;
    removed += rep.removed;
    reports.push(rep);
  }
  refreshWorkspaceIssues(reports, texts, offSet, referenceFiles);
  let analysis: WorkspaceAnalysis | undefined;
  if (reports.length) {
    try {
      analysis = analyzeWorkspace({
        reports,
        texts,
        referenceFiles,
        history: vfs.snapshots.map((s) => ({ id: s.id, message: s.message, at: s.at })),
        baseId: from.id,
        testChanged,
      });
    } catch {
      analysis = undefined;
    }
  }
  return { ok: true, errors: [], from, to, reports, texts, added, removed, ...(analysis ? { analysis } : {}) };
}

export type { FileReport };

function testChangedFor(vfs: Vfs, snap: StoredSnapshot | undefined, extraRel?: string): boolean {
  if (extraRel && isTestPath(extraRel)) return true;
  const { before, after } = snapshotDiffMaps(vfs, snap);
  const changes = changedFiles(blobMap(before), blobMap(after));
  return changes.some((c) => isTestPath(c.path));
}

interface DraftEntry {
  rel: string;
  oldRel?: string;
  kind: 'added' | 'deleted' | 'modified' | 'renamed';
  oldBlobId?: string;
  oldSize?: number;
  newBlobId?: string;
  newSize?: number;
}

const DEFAULT_SUMMARY_RESULT: TabSummaryResult = {
  ok: false, text: '', draft: '', hasChanges: false, hasSnapshot: false, filesChanged: 0, added: 0, removed: 0,
  walkthrough: [], issues: [], snapshots: [], at: 0,
};

function normalizeContext(v: number | undefined): number {
  if (v === undefined) return 3;
  if (v === 0 || v === Infinity) return 0;
  if (v === 1 || v === 3 || v === 5 || v === 10) return v;
  return 3;
}

export interface PromptBundle {
  data: PromptData;
  analysis?: WorkspaceAnalysis;
}

function analysisSummary(a: WorkspaceAnalysis): PromptAnalysisSummary {
  return {
    headline: a.signals.headline,
    summary: a.signals.summary,
    riskGrade: a.signals.riskGrade,
    riskScore: a.signals.riskScore,
    confidence: a.signals.confidence,
    primaryIntent: a.signals.primaryIntent,
    breaking: a.signals.breaking,
    commitSubject: a.commit.subject,
    commitHeader: a.commit.header,
    commitConfidence: a.commit.confidence,
    commitReasons: a.commit.reasons.slice(0, 4),
    reviewFocus: a.signals.reviewFocus.slice(0, 8).map((f) => ({
      priority: f.priority,
      path: f.path,
      ...(f.line !== undefined ? { line: f.line } : {}),
      title: f.title,
      reason: f.reason,
    })),
    testCount: a.signals.testPlan.length,
    dependencyCount: a.signals.dependencyChanges.length,
    approximate: a.approximate,
  };
}

/**
 * Gather everything the drawer or `prompt` command needs: the change set against a
 * base checkpoint, per-file engine reports with symbols/issues/impact, texts and history.
 * The bundle also carries the full v3 analysis in the worker; `promptData` strips it
 * down to a compact summary before it crosses the worker boundary.
 */
export async function promptBundle(vfs: Vfs | null, input: PromptInput): Promise<PromptBundle> {
  const history = vfs ? vfs.snapshots.map((s) => ({ id: s.id, message: s.message, at: s.at })) : [];
  if (!vfs) {
    return {
      data: {
        files: [], oldText: '', newText: '', history: [], texts: {}, baseId: null, baseMessage: null, baseAt: null,
        hasCheckpoint: false, target: 'saved', path: '', rulesOff: '', contextLines: 3, testChanged: false,
      },
    };
  }
  const snap = findSnapshot(vfs, input.baseSnapshotId);
  const { before, after } = snapshotDiffMaps(vfs, snap);
  const contextLines = normalizeContext(input.contextLines);
  const rulesOff = String(vfs.getSetting<string>('prompt.rules.off', ''));
  const offSet = new Set(rulesOff.split(',').map((x) => x.trim()).filter(Boolean));
  const ctx = contextLines === 0 ? Infinity : contextLines;
  const relInput = resolveRel(input.path);
  if (relInput === null) {
    return {
      data: {
        files: [], oldText: '', newText: '', history, texts: {}, baseId: snap?.id ?? null, baseMessage: snap?.message ?? null,
        baseAt: snap?.at ?? null, hasCheckpoint: !!snap, target: 'saved', path: '', rulesOff, contextLines, testChanged: false,
      },
    };
  }

  const hasBuffer = input.buffer !== undefined;
  const untitled = relInput === '' && hasBuffer;
  const workspaceMode = relInput === '' && !hasBuffer;
  const entries: DraftEntry[] = [];
  const texts: Record<string, { oldText: string; newText: string }> = {};
  let target: PromptData['target'];
  let cursorLine: number | undefined;
  let truncated: string | undefined;

  if (workspaceMode) {
    target = 'workspace';
    const changes = changedFiles(blobMap(before), blobMap(after));
    for (const c of changes) {
      if (entries.length >= WORKSPACE_FILES_MAX) {
        truncated = `Only the first ${WORKSPACE_FILES_MAX} changed files are included (${changes.length} changed in total).`;
        break;
      }
      const of = c.from ? before[c.from] : before[c.path];
      const nf = after[c.path];
      entries.push({
        rel: c.path,
        ...(c.from ? { oldRel: c.from } : {}),
        kind: c.kind,
        ...(of ? { oldBlobId: of.blobId, oldSize: of.size } : {}),
        ...(nf ? { newBlobId: nf.blobId, newSize: nf.size } : {}),
      });
    }
  } else {
    const rel = untitled ? 'untitled.txt' : relInput;
    const useBuffer = hasBuffer && input.target !== 'saved';
    target = useBuffer ? 'buffer' : 'saved';
    cursorLine = input.cursorLine;
    const of = untitled ? undefined : before[rel];
    const nf = untitled ? undefined : after[rel];
    if (untitled) {
      entries.push({ rel, kind: 'added' });
      texts[rel] = { oldText: '', newText: input.buffer ?? '' };
    } else if (useBuffer) {
      const oldBlob = of?.blobId;
      let oldText = '';
      if (oldBlob && of) {
        const r = await readBlobText(vfs, oldBlob, of.size);
        oldText = r.text ?? '';
      }
      entries.push({ rel, kind: of ? 'modified' : 'added', ...(of ? { oldBlobId: of.blobId, oldSize: of.size } : {}) });
      texts[rel] = { oldText, newText: input.buffer ?? '' };
    } else if (nf) {
      const nRead = await readBlobText(vfs, nf.blobId, nf.size);
      const oldRead = of ? await readBlobText(vfs, of.blobId, of.size) : undefined;
      entries.push({ rel, kind: of ? 'modified' : 'added', ...(of ? { oldBlobId: of.blobId, oldSize: of.size } : {}), newBlobId: nf.blobId, newSize: nf.size });
      texts[rel] = { oldText: oldRead?.text ?? '', newText: nRead.text ?? '' };
    } else if (of) {
      const oldRead = await readBlobText(vfs, of.blobId, of.size);
      entries.push({ rel, kind: 'deleted', oldBlobId: of.blobId, oldSize: of.size });
      texts[rel] = { oldText: oldRead.text ?? '', newText: '' };
    } else {
      // The file does not exist and no buffer was given: return an empty data set.
      target = 'workspace';
    }
  }

  const exclude = new Set<string>();
  for (const e of entries) {
    exclude.add(e.rel);
    if (e.oldRel) exclude.add(e.oldRel);
  }
  const referenceFiles = await loadReferenceFiles(vfs, exclude);
  const testChanged = testChangedFor(vfs, snap, entries.map((e) => e.rel).find((p) => isTestPath(p)));

  const reports = [];
  for (const e of entries) {
    const pair = texts[e.rel] ?? { oldText: '', newText: '' };
    let oldText = pair.oldText;
    let newText = pair.newText;
    let binary = false;
    let tooLarge = false;
    let note: string | undefined;
    if (e.oldBlobId && e.oldSize !== undefined && e.kind !== 'added') {
      const r = await readBlobText(vfs, e.oldBlobId, e.oldSize);
      if (r.binary) binary = true;
      if (r.tooLarge) tooLarge = true;
      if (r.text !== undefined) oldText = r.text;
    } else if (e.kind === 'added') oldText = '';
    if (e.newBlobId && e.newSize !== undefined && e.rel !== 'untitled.txt') {
      const r = await readBlobText(vfs, e.newBlobId, e.newSize);
      if (r.binary) binary = true;
      if (r.tooLarge) tooLarge = true;
      if (r.text !== undefined) newText = r.text;
    } else if (e.kind === 'deleted') newText = '';
    if (binary) note = 'binary file (contents not compared line by line)';
    if (tooLarge) note = 'larger than 2 MB (contents not compared line by line)';
    texts[e.rel] = { oldText, newText };
    reports.push(
      computeFileReport({
        path: e.rel,
        ...(e.oldRel ? { oldPath: e.oldRel } : {}),
        kind: e.kind,
        oldText,
        newText,
        ...(ctx !== undefined ? { contextLines: ctx } : {}),
        referenceFiles,
        rulesOff: offSet,
        testChanged,
        ...(binary ? { binary: true } : {}),
        ...(tooLarge ? { tooLarge: true } : {}),
        ...(note ? { note } : {}),
      }),
    );
  }
  const textsRecord: Record<string, { oldText: string; newText: string }> = {};
  for (const r of reports) textsRecord[r.path] = texts[r.path] ?? { oldText: '', newText: '' };
  refreshWorkspaceIssues(reports, textsRecord, offSet, referenceFiles);
  const single = !workspaceMode && target !== 'workspace' && reports.length === 1 ? reports[0] : undefined;
  const data: PromptData = {
    files: reports,
    oldText: single ? (textsRecord[single.path]?.oldText ?? '') : '',
    newText: single ? (textsRecord[single.path]?.newText ?? '') : '',
    history,
    texts: textsRecord,
    baseId: snap?.id ?? null,
    baseMessage: snap?.message ?? null,
    baseAt: snap?.at ?? null,
    hasCheckpoint: !!snap,
    target,
    path: single ? single.path : untitled ? 'untitled.txt' : workspaceMode ? '' : relInput,
    ...(cursorLine !== undefined ? { cursorLine } : {}),
    rulesOff,
    contextLines,
    testChanged,
    ...(truncated ? { truncated } : {}),
  };
  if (!reports.length) return { data };

  let analysis: WorkspaceAnalysis | undefined;
  try {
    const cursorPath = single ? single.path : untitled ? 'untitled.txt' : relInput;
    const analysisInput: WorkspaceAnalysisInput = {
      reports,
      texts: textsRecord,
      referenceFiles,
      history,
      baseId: snap?.id ?? null,
      ...(cursorLine !== undefined && cursorPath ? { cursor: { path: cursorPath, line: cursorLine } } : {}),
      testChanged,
      previousSnapshots: vfs.snapshots.slice(-20).map((s) => ({
        id: s.id,
        message: s.message,
        at: s.at,
        files: Object.keys(s.files).map((p) => relPath(p)),
      })),
    };
    analysis = analyzeWorkspace(analysisInput);
  } catch {
    analysis = undefined;
  }
  if (!analysis) return { data };
  return { data: { ...data, analysis: analysisSummary(analysis) }, analysis };
}

/** Compact prompt data for the UI (no source models or full analysis cross the worker boundary). */
export async function promptData(vfs: Vfs | null, input: PromptInput): Promise<PromptData> {
  return (await promptBundle(vfs, input)).data;
}

function baseLabel(data: PromptData): string {
  if (!data.baseId) return 'no checkpoint (every file counts as new)';
  const when = data.baseAt ? `, ${relativeTime(data.baseAt)}` : '';
  return `checkpoint ${data.baseId.slice(0, 7)} "${data.baseMessage ?? ''}"${when}`;
}

function targetLabel(data: PromptData): string {
  if (data.target === 'buffer') return 'IDE buffer (unsaved text included)';
  if (data.target === 'saved') return 'saved files';
  return 'saved workspace (all changed files)';
}

/** Turn the v3 analysis into optional prompt sections (packed/redacted by buildPrompt). */
export function promptAnalysisSections(a: WorkspaceAnalysis): Section[] {
  const s = a.signals;
  const out: Section[] = [];

  const change: string[] = [];
  change.push(`Headline: ${s.headline}`);
  if (s.summary) change.push(s.summary);
  const mix = intentMix(s.intents);
  if (mix) change.push(`Intent: ${mix} (confidence ${s.confidence})`);
  if (s.breaking) change.push(`Breaking change: yes (${s.breakingItems.length} contract change${s.breakingItems.length === 1 ? '' : 's'})`);
  if (s.affectedFeatures.length) change.push(`Affected areas: ${s.affectedFeatures.slice(0, 6).join(', ')}`);
  if (a.inferences.length) {
    change.push('', 'Per-file findings:');
    for (const inf of a.inferences.slice(0, 30)) {
      change.push(`- \`${inf.path}\` [${inf.primaryIntent}, ${inf.confidence}] ${inf.summary}`);
      for (const b of inf.behavior.slice(0, 3)) change.push(`  - ${b.detail}`);
      for (const c of inf.contracts.slice(0, 3)) change.push(`  - ${c.breaking ? 'BREAKING ' : ''}${c.kind} \`${c.name}\`: ${c.detail}`);
    }
  }
  out.push({ id: 'analysis', title: 'Change analysis', body: change.join('\n'), priority: 6.5 });

  const risk: string[] = [`Risk: ${s.riskScore}/100 (${s.riskGrade})`];
  for (const f of s.riskFactors.slice(0, 8)) risk.push(`- [${f.weight}] ${f.label}: ${f.detail}`);
  if (s.reviewFocus.length) {
    risk.push('', 'Review focus:');
    for (const line of renderReviewFocus(s.reviewFocus, 10)) risk.push(`- ${line}`);
  }
  if (s.openQuestions.length) {
    risk.push('', 'Open questions:');
    for (const q of s.openQuestions.slice(0, 8)) risk.push(`- ${q}`);
  }
  out.push({ id: 'review', title: 'Review focus and risks', body: risk.join('\n'), priority: 7.3 });

  const deps: string[] = [];
  if (s.dependencyChanges.length) {
    deps.push('Dependency changes:');
    for (const d of s.dependencyChanges.slice(0, 12)) {
      const parts: string[] = [];
      if (d.added.length) parts.push(`+${d.added.join(', +')}`);
      if (d.removed.length) parts.push(`-${d.removed.join(', -')}`);
      if (d.changed.length) parts.push(`~${d.changed.join(', ~')}`);
      deps.push(`- ${d.manifest} (${d.kind}): ${parts.join(' ') || 'no version change'}`);
    }
  }
  if (s.migrationNotes.length) {
    deps.push('', 'Migration notes:');
    for (const m of s.migrationNotes.slice(0, 10)) deps.push(`- ${m}`);
  }
  if (s.architectureNotes.length) {
    deps.push('', 'Architecture notes:');
    for (const n of s.architectureNotes.slice(0, 10)) deps.push(`- ${n}`);
  }
  if (s.routeChanges.length) {
    deps.push('', 'Route changes:');
    for (const r of s.routeChanges.slice(0, 10)) deps.push(`- ${r.change === 'added' ? '+' : '-'}${r.method} ${r.route} (${r.path})`);
  }
  if (s.envChanges.length) {
    deps.push('', 'Environment variables:');
    for (const e of s.envChanges.slice(0, 10)) deps.push(`- ${e.change === 'added' ? '+' : '-'}${e.name} (${e.path})`);
  }
  if (deps.length) out.push({ id: 'deps', title: 'Dependencies and architecture', body: deps.join('\n'), priority: 7.8 });

  const pack = a.context;
  const ctx: string[] = [];
  if (pack.relatedFiles.length) {
    ctx.push('Related files:');
    for (const r of pack.relatedFiles.slice(0, 12)) ctx.push(`- \`${r.path}\` (${r.relation}${r.changed ? ', changed' : ''}): ${r.reason}`);
  }
  if (pack.callChains.length) {
    ctx.push('', 'Call chains:');
    for (const c of pack.callChains.slice(0, 8)) ctx.push(`- \`${c.symbol}\`: ${c.chain.join(' -> ')}`);
  }
  if (pack.historyMatches.length) {
    ctx.push('', 'Earlier similar checkpoints:');
    for (const h of pack.historyMatches.slice(0, 5)) ctx.push(`- ${h.id.slice(0, 7)} ${h.message} (overlap ${Math.round(h.overlap * 100)}%)`);
  }
  if (pack.readingOrder.length) {
    ctx.push('', 'Suggested reading order:');
    for (const r of pack.readingOrder.slice(0, 8)) ctx.push(`- \`${r.path}\` — ${r.why} (~${r.minutes} min)`);
  }
  if (pack.repoMap && pack.repoMap.trim()) ctx.push('', 'Repository map:', fence(pack.repoMap.trimEnd(), 'text'));
  if (ctx.length) out.push({ id: 'related', title: 'Related files and repository map', body: ctx.join('\n'), priority: 8.2 });

  if (s.testPlan.length) {
    const tests = s.testPlan.slice(0, 10).map((t) => {
      const target = t.target ? ` (target: \`${t.target}\`)` : '';
      const existing = t.existingFile ? `; extend \`${t.existingFile}\`` : '';
      return `- [${t.kind}] \`${t.path}\` ${t.title}${target}${existing}\n  - Given ${t.given}\n  - When ${t.when}\n  - Then ${t.then}`;
    });
    out.push({ id: 'tests', title: 'Suggested test cases', body: tests.join('\n'), priority: 8.4 });
  }

  const c = a.commit;
  const commitLines: string[] = [];
  commitLines.push('Suggested commit message (rules only, deterministic):');
  commitLines.push(fence(c.message.trimEnd(), 'text'));
  if (c.alternatives.length) {
    commitLines.push('', 'Alternatives:');
    for (const alt of c.alternatives.slice(0, 3)) commitLines.push(`- ${alt.subject} (${alt.why})`);
  }
  const warnings = [...c.validation.errors, ...c.validation.warnings];
  if (warnings.length) commitLines.push('', `Validation: ${warnings.join('; ')}`);
  out.push({ id: 'commit', title: 'Suggested commit message', body: commitLines.join('\n'), priority: 8.6 });

  return out;
}

/** Build the Markdown prompt in the worker (used by `prompt --out` / `--copy` and the drawer). */
export async function promptBuild(vfs: Vfs | null, input: PromptInput, options: PromptBuildOptions): Promise<PromptBuildOutput> {
  if (!vfs) throw new Error('XZvac storage is not open.');
  const { data, analysis } = await promptBundle(vfs, input);
  const preset = PRESETS.find((p) => p.id === options.preset) ?? PRESETS[0]!;
  const budget = TOKEN_BUDGETS.find((b) => b.id === options.tokens)?.tokens ?? 8000;
  const files: PromptFile[] = data.files.map((report) => {
    const t = data.texts[report.path] ?? { oldText: '', newText: '' };
    const excluded = options.excludedHunks?.[report.path];
    const include = options.files ? options.files[report.path] !== false : true;
    return {
      report,
      oldText: t.oldText,
      newText: t.newText,
      include,
      ...(excluded && excluded.length ? { excludedHunks: new Set(excluded) } : {}),
    };
  });
  let cursor: { path: string; line: number; scope?: string } | undefined;
  if (input.cursorLine !== undefined && data.files.length) {
    const first = data.files[0]!;
    const line = input.cursorLine;
    if (line > 0) {
      const owner = [...first.symbols].filter((s) => s.startLine <= line && s.endLine >= line).sort((a, b) => a.startLine - b.startLine).at(-1);
      cursor = { path: first.path, line, ...(owner ? { scope: owner.name } : {}) };
    }
  }
  const extraSections = analysis ? promptAnalysisSections(analysis) : [];
  const res = buildPrompt({
    objective: objectiveFor(preset.id, options.customObjective ?? ''),
    presetLabel: preset.label,
    files,
    history: data.history,
    baseLabel: baseLabel(data),
    targetLabel: targetLabel(data),
    hasCheckpoint: data.hasCheckpoint,
    ...(cursor ? { cursor } : {}),
    budget,
    contextLines: data.contextLines === 0 ? Infinity : data.contextLines,
    includeSymbols: options.includeSymbols,
    includeTokens: options.includeTokens,
    includeFullFile: options.includeFullFile,
    redactSecrets: options.redactSecrets !== false,
    ...(extraSections.length ? { extraSections } : {}),
  });
  return {
    markdown: res.markdown,
    tokens: res.tokens,
    chars: res.chars,
    dropped: res.dropped,
    sections: res.sections,
    secrets: res.secrets,
    redacted: res.redacted,
    trimmed: res.trimmed,
    excludedHunks: res.excludedHunks,
  };
}

// ------------------------------------------------------------------ reply patches

async function workspaceTexts(vfs: Vfs): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const home = homeDir(vfs);
  if (!home) return out;
  for (const n of vfs.tree.descendants(home.id)) {
    if (n.type !== 'file' || !n.blobId) continue;
    if (n.size > TEXT_LIMIT) continue;
    const rel = relPath(vfs.tree.pathOf(n.id));
    if (!TEXTISH.test(n.name)) continue;
    const t = await readBlobText(vfs, n.blobId, n.size, TEXT_LIMIT);
    if (t.text !== undefined) out[rel] = t.text;
  }
  return out;
}

/** Check a pasted reply against the workspace without changing anything. */
export async function replyPreview(vfs: Vfs | null, text: string): Promise<ReplyPreviewResult> {
  if (!vfs) return { ok: false, errors: ['XZvac storage is not open.'], files: [], added: 0, removed: 0 };
  const workspace = await workspaceTexts(vfs);
  const plan = planReplyPatches(text, workspace);
  const files: ReplyPreviewFile[] = [];
  for (const r of plan.files) {
    const out: ReplyPreviewFile = { path: r.path, ok: r.ok, errors: r.errors, added: r.added, removed: r.removed, isNew: r.isNew, isDelete: r.isDelete };
    if (r.ok) {
      try {
        out.preview = computeFileReport({
          path: r.path,
          kind: r.isNew ? 'added' : r.isDelete ? 'deleted' : 'modified',
          oldText: workspace[r.path] ?? '',
          newText: r.newText ?? '',
          testChanged: true,
        });
      } catch {
        /* preview is best-effort; apply still works */
      }
    }
    files.push(out);
  }
  return { ok: plan.ok, errors: plan.errors, files, added: plan.added, removed: plan.removed };
}

/** Apply a pasted reply: all hunks must fit; saves a checkpoint first. */
export async function replyApply(vfs: Vfs | null, text: string): Promise<ReplyApplyResult> {
  if (!vfs) return { ok: false, errors: ['XZvac storage is not open.'], applied: [], added: 0, removed: 0 };
  const workspace = await workspaceTexts(vfs);
  const plan = planReplyPatches(text, workspace);
  if (!plan.ok) return { ok: false, errors: plan.errors, applied: [], added: plan.added, removed: plan.removed };
  const message = `checkpoint before applying a patch (${plan.files.length} file${plan.files.length === 1 ? '' : 's'})`;
  let snap: StoredSnapshot;
  try {
    snap = await vfs.saveSnapshot(message);
  } catch (e) {
    return { ok: false, errors: [`Could not save the checkpoint first: ${(e as Error)?.message ?? String(e)}`], applied: [], added: plan.added, removed: plan.removed };
  }
  const applied: string[] = [];
  const errors: string[] = [];
  for (const f of plan.files) {
    if (!f.ok) continue;
    try {
      const abs = `${HOME}/${f.path}`;
      const node = vfs.tree.lookup(abs);
      if (f.isDelete) {
        if (!node || node.type !== 'file') throw new Error('the file is missing');
        await vfs.apply(vfs.deleteOps(node));
      } else if (node && node.type === 'file') {
        const mime = node.mime || 'text/plain';
        await vfs.replaceContent(node, new Blob([f.newText ?? ''], { type: mime }), { mime });
      } else {
        if (node) throw new Error('the path is a folder');
        const dir = abs.slice(0, abs.lastIndexOf('/')) || HOME;
        const name = abs.slice(abs.lastIndexOf('/') + 1);
        const parent = await vfs.mkdirs(dir);
        await vfs.writeNewFile({ dirId: parent.id, name, source: new Blob([f.newText ?? ''], { type: 'text/plain' }), mime: 'text/plain' });
      }
      applied.push(f.path);
    } catch (e) {
      errors.push(`${f.path}: ${(e as Error)?.message ?? String(e)}`);
    }
  }
  await vfs.flush().catch(() => undefined);
  return { ok: errors.length === 0, errors, applied, checkpoint: { id: snap.id, message: snap.message }, added: plan.added, removed: plan.removed };
}

// ------------------------------------------------------------------ single-hunk revert + undo

interface RevertUndo {
  rel: string;
  text: string;
  eol: '\n' | '\r\n';
  bom: boolean;
}

const revertUndos = new Map<string, RevertUndo>();

export async function revertPromptHunk(vfs: Vfs | null, input: PromptRevertInput): Promise<PromptRevertResult> {
  if (!vfs) return { ok: false, error: 'XZvac storage is not open.' };
  const rel = resolveRel(input?.path ?? '');
  if (!rel) return { ok: false, error: 'Type the file path of the hunk to revert.' };
  const abs = `${HOME}/${rel}`;
  const node = vfs.tree.lookup(abs);
  if (!node) return { ok: false, error: `No file called '${rel}'.` };
  if (node.type !== 'file') return { ok: false, error: `'${rel}' is a folder.` };
  const hunkIndex = Number.isInteger(input.hunkIndex) ? input.hunkIndex : -1;
  if (hunkIndex < 0) return { ok: false, error: 'Choose a hunk to revert.' };
  try {
    if (node.size > TEXT_LIMIT) return { ok: false, error: `'${rel}' is over 2 MB, so its hunks cannot be reverted here.` };
    const file = await vfs.openBlob(node);
    const dec = decodeTextBytes(new Uint8Array(await file.arrayBuffer()));
    if (dec.binary) return { ok: false, error: `'${rel}' is not a text file.` };
    const bundle = await promptBundle(vfs, {
      path: abs,
      target: 'saved',
      contextLines: normalizeContext(input.contextLines),
      ...(input.baseSnapshotId ? { baseSnapshotId: input.baseSnapshotId } : {}),
    });
    const report = bundle.data.files.find((r) => r.path === rel);
    if (!report) return { ok: false, error: `No changes to '${rel}' against that checkpoint.` };
    if (report.kind !== 'modified') return { ok: false, error: 'Only hunks in modified files can be reverted.' };
    if (report.binary || report.tooLarge) return { ok: false, error: `'${rel}' is binary or too large to diff.` };
    const expectedRaw = bundle.data.texts[rel]?.newText;
    const expected = expectedRaw?.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    if (expected !== undefined && expected !== dec.text) {
      return { ok: false, error: `'${rel}' changed while the diff was loading. Refresh and try again.` };
    }
    const hunk = report.hunks[hunkIndex];
    if (!hunk) return { ok: false, error: 'That hunk no longer exists. Refresh the diff and try again.' };
    const newText = revertHunkText(dec.text, hunk);
    if (newText === dec.text) return { ok: false, error: 'That hunk has no net change to revert.' };
    const token = crypto.randomUUID();
    if (revertUndos.size >= 20) {
      const first = revertUndos.keys().next().value;
      if (first !== undefined) revertUndos.delete(first);
    }
    revertUndos.set(token, { rel, text: dec.text, eol: dec.eol, bom: dec.bom });
    const blob = new Blob([encodeText(newText, dec.eol, dec.bom) as unknown as BlobPart], { type: node.mime || 'text/plain' });
    await vfs.replaceContent(node, blob, { mime: node.mime || 'text/plain' });
    await vfs.flush().catch(() => undefined);
    return {
      ok: true,
      path: rel,
      hunkIndex,
      undoToken: token,
      changed: hunk.ops.filter((op) => op.type !== 'equal').length,
    };
  } catch (e) {
    if (e instanceof RevertHunkError) return { ok: false, error: e.message };
    return { ok: false, error: (e as Error)?.message ?? String(e) };
  }
}

export async function undoPromptRevert(vfs: Vfs | null, token: string): Promise<PromptUndoResult> {
  if (!vfs) return { ok: false, error: 'XZvac storage is not open.' };
  const entry = revertUndos.get(token);
  if (!entry) return { ok: false, error: 'That undo is no longer available.' };
  try {
    const abs = `${HOME}/${entry.rel}`;
    const node = vfs.tree.lookup(abs);
    if (!node || node.type !== 'file') return { ok: false, error: `'${entry.rel}' no longer exists.` };
    const blob = new Blob([encodeText(entry.text, entry.eol, entry.bom) as unknown as BlobPart], { type: node.mime || 'text/plain' });
    await vfs.replaceContent(node, blob, { mime: node.mime || 'text/plain' });
    await vfs.flush().catch(() => undefined);
    revertUndos.delete(token);
    return { ok: true, path: entry.rel };
  } catch (e) {
    return { ok: false, error: (e as Error)?.message ?? String(e) };
  }
}

// ------------------------------------------------------------------ Summariser tab data

/** Summary text plus the full analysis for the terminal command (in-worker only). */
export async function tabSummaryDetailed(
  vfs: Vfs | null,
  baseSnapshotId?: string,
): Promise<{ result: TabSummaryResult; analysis?: WorkspaceAnalysis; data?: PromptData }> {
  const empty: TabSummaryResult = { ...DEFAULT_SUMMARY_RESULT, at: Date.now() };
  if (!vfs) return { result: { ...empty, text: 'XZvac storage is not open.\n' } };
  try {
    const bundle = await promptBundle(vfs, { path: '', ...(baseSnapshotId ? { baseSnapshotId } : {}) });
    const { data, analysis } = bundle;
    const snaps: TabSnapshotInfo[] = data.history
      .slice(-20)
      .reverse()
      .map((s) => {
        const snap = vfs.snapshots.find((x) => x.id === s.id);
        return {
          id: s.id,
          message: s.message,
          at: s.at,
          files: Object.keys(snap?.files ?? {}).length,
          ...(snap?.scope ? { scope: [...snap.scope] } : {}),
        };
      });
    const reports = data.files;
    const added = reports.reduce((n, r) => n + r.added, 0);
    const removed = reports.reduce((n, r) => n + r.removed, 0);
    if (!reports.length) {
      const lines: string[] = [];
      if (!data.hasCheckpoint) lines.push('No checkpoint yet. Saving one will make later summaries compare against it.', '');
      lines.push('Nothing changed since the last checkpoint. Working tree matches it.');
      return {
        result: { ...empty, ok: true, text: lines.join('\n') + '\n', hasChanges: false, hasSnapshot: data.hasCheckpoint, snapshots: snaps, at: Date.now() },
        data,
      };
    }
    const lines: string[] = [];
    if (!data.hasCheckpoint) lines.push('No checkpoint yet, so every file counts as new.', '');
    lines.push(`${reports.length} file${reports.length === 1 ? '' : 's'} changed, +${added} -${removed}`, '');
    const pad = (s: string, n: number): string => (s.length >= n ? s.slice(0, n - 1) + '~' : s.padEnd(n));
    lines.push(`  ${pad('FILE', 26)} ${pad('CHANGE', 10)} ${pad('LINES', 21)} WHAT`);
    for (const r of reports.slice(0, 200)) {
      const linesCell = r.binary
        ? '(binary)'
        : r.tooLarge
          ? '(large file)'
          : r.hunks.length
            ? `${lineRanges(r)} (${formatCounts(r)})`
            : r.invisible.length
              ? `(${r.invisible[0]})`
              : '(no change)';
      lines.push(`  ${pad(r.path, 26)} ${pad(r.kind, 10)} ${pad(linesCell, 21)} ${reportWhat(r)}`);
    }
    if (reports.length > 200) lines.push(`  ...and ${reports.length - 200} more files.`);
    const allIssues = reports.flatMap((r) => r.issues);
    lines.push('', 'Possible issues (rule-based hint; may be wrong)');
    if (allIssues.length) {
      for (const i of allIssues.slice(0, 20)) lines.push(`  ${i.path || '(workspace)'}${i.line ? `:${i.line}` : ''}  ${i.rule}  ${i.message}`);
      if (allIssues.length > 20) lines.push(`  ...and ${allIssues.length - 20} more.`);
    } else lines.push('  none found by the simple rule check');
    {
      const reviewBefore = Object.entries(data.texts)
        .filter(([, t]) => t.oldText)
        .map(([path, t]) => ({ path, text: t.oldText }));
      const reviewAfter = Object.entries(data.texts)
        .filter(([, t]) => t.newText)
        .map(([path, t]) => ({ path, text: t.newText }));
      const reviewDiff = diffReviewFindings(scanReviewFiles(reviewBefore), scanReviewFiles(reviewAfter), { emptyBaseline: !data.hasCheckpoint });
      const reviewRiskInfo = reviewRisk(reviewDiff.findings);
      lines.push('', `Review scan (deterministic rules; risk ${reviewRiskInfo.score}/100 ${reviewRiskInfo.grade})`);
      lines.push(`  ${reviewDiff.counts.new} new, ${reviewDiff.counts.fixed} fixed, ${reviewDiff.counts.still} still present, ${reviewDiff.counts.improved} improved, ${reviewDiff.counts.worsened} worsened`);
      const importantReview = reviewDiff.findings.filter((f) => f.status === 'fixed' || f.status === 'worsened' || f.status === 'new' || f.severity === 'error').slice(0, 12);
      for (const f of importantReview) {
        lines.push(`  [${(f.status ?? 'still').toUpperCase()}] ${f.path}:${f.line} ${f.rule} (${f.severity}) - ${f.message}`);
      }
      if (!importantReview.length) lines.push('  no new high-signal review findings');
      if (reviewDiff.findings.length > importantReview.length) lines.push(`  ...and ${reviewDiff.findings.length - importantReview.length} more review findings.`);
    }
    const facts = reports.map((r) => r.facts).filter((f): f is FileFacts => !!f);
    const cls = classifyFiles(facts);
    const plan = analysis?.commit;
    const confidence = plan?.confidence ?? cls.info.confidence;
    const subject = plan?.header ?? cls.subject;
    const reasons = plan && plan.reasons.length ? plan.reasons : cls.info.reasons;
    lines.push('', `Suggested checkpoint message (rules, ${confidence} confidence)`);
    lines.push(`  ${subject}`);
    if (reasons.length) lines.push(`  reasons: ${reasons.join('; ')}`);
    if (plan?.breaking || cls.breaking) lines.push('  breaking: yes — note the breaking change before saving');
    else if (plan && plan.footer.length) lines.push(`  footer: ${plan.footer.slice(0, 2).join(' | ')}`);

    if (analysis) {
      const sig = analysis.signals;
      lines.push('', 'What changed');
      for (const inf of analysis.inferences.slice(0, 20)) {
        lines.push(`  ${inf.path} (${inf.primaryIntent}, ${inf.confidence}): ${inf.summary}`);
        for (const b of inf.behavior.slice(0, 2)) lines.push(`    - ${b.detail}`);
      }
      if (analysis.inferences.length > 20) lines.push(`  ...and ${analysis.inferences.length - 20} more files.`);
      lines.push('', `Risk: ${sig.riskScore}/100 (${sig.riskGrade}) — ${sig.headline}`);
      for (const f of sig.riskFactors.slice(0, 5)) lines.push(`  - ${f.label}: ${f.detail}`);
      if (sig.reviewFocus.length) {
        lines.push('', 'Review focus');
        for (const f of sig.reviewFocus.slice(0, 8)) {
          lines.push(`  [${f.priority.toUpperCase()}] ${f.path}${f.line ? `:${f.line}` : ''} ${f.title} — ${f.reason}`);
        }
      }
      if (sig.dependencyChanges.length || sig.migrationNotes.length) {
        lines.push('', 'Dependencies and migration');
        for (const d of sig.dependencyChanges.slice(0, 8)) {
          const bits: string[] = [];
          if (d.added.length) bits.push(`+${d.added.join(', +')}`);
          if (d.removed.length) bits.push(`-${d.removed.join(', -')}`);
          if (d.changed.length) bits.push(`~${d.changed.join(', ~')}`);
          lines.push(`  ${d.manifest} (${d.kind}): ${bits.join(' ') || 'changed'}`);
        }
        for (const m of sig.migrationNotes.slice(0, 6)) lines.push(`  - ${m}`);
      }
      if (sig.testPlan.length) {
        lines.push('', 'Test plan');
        for (const t of sig.testPlan.slice(0, 8)) lines.push(`  [${t.kind}] ${t.path}: ${t.title}`);
      }
      if (sig.openQuestions.length) {
        lines.push('', 'Open questions');
        for (const q of sig.openQuestions.slice(0, 5)) lines.push(`  - ${q}`);
      }
      if (analysis.approximate || analysis.limits.length) {
        lines.push('', `Limits: ${analysis.limits.length ? analysis.limits.join('; ') : 'some large files were sampled'}`);
      }
    }

    const walkthrough = reports.map((r) => `${r.path}: ${reportWhat(r)} (+${r.added} -${r.removed})`);
    const result: TabSummaryResult = {
      ok: true,
      text: lines.join('\n') + '\n',
      draft: subject,
      hasChanges: true,
      hasSnapshot: data.hasCheckpoint,
      filesChanged: reports.length,
      added,
      removed,
      walkthrough,
      issues: allIssues.map(formatIssue),
      snapshots: snaps,
      at: Date.now(),
      ...(analysis
        ? {
            riskGrade: analysis.signals.riskGrade,
            riskScore: analysis.signals.riskScore,
            commitMessage: analysis.commit.message.trimEnd(),
            commitHeader: analysis.commit.header,
            commitConfidence: analysis.commit.confidence,
            breaking: analysis.signals.breaking,
          }
        : {}),
    };
    return analysis ? { result, analysis, data } : { result, data };
  } catch (e) {
    return { result: { ...empty, text: `The summariser could not read your files: ${(e as Error)?.message ?? String(e)}\n` } };
  }
}

export async function tabSummary(vfs: Vfs | null, baseSnapshotId?: string): Promise<TabSummaryResult> {
  return (await tabSummaryDetailed(vfs, baseSnapshotId)).result;
}
