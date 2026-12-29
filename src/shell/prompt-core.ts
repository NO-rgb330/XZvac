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
  PromptBuildOptions,
  PromptBuildOutput,
  PromptData,
  PromptInput,
  ReplyApplyResult,
  ReplyPreviewFile,
  ReplyPreviewResult,
  TabSnapshotInfo,
  TabSummaryResult,
} from './protocol';
import type { FileReport } from '../engine/types';
import { buildPrompt, objectiveFor, PRESETS, TOKEN_BUDGETS, type PromptFile } from '../engine/assemble';
import { computeFileReport, lineRanges, refreshWorkspaceIssues, reportWhat } from '../engine/report';
import { classifyFiles, type FileFacts } from '../engine/classify';
import { formatIssue } from '../engine/issues';
import { planReplyPatches } from '../engine/patch';
import { isTestPath } from '../engine/symbols';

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
  return { ok: true, errors: [], from, to, reports, texts, added, removed };
}

export type { FileReport };

function testChangedFor(vfs: Vfs, snap: StoredSnapshot | undefined, extraRel?: string): boolean {
  if (extraRel && isTestPath(extraRel)) return true;
  const { before, after } = snapshotEntries(vfs);
  const b = snapshotBefore(snap);
  const changes = changedFiles(blobMap(b), blobMap(after));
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

/**
 * Gather everything the drawer or `prompt` command needs: the change set against a
 * base checkpoint, per-file engine reports with symbols/issues/impact, texts and history.
 */
export async function promptData(vfs: Vfs | null, input: PromptInput): Promise<PromptData> {
  const history = vfs ? vfs.snapshots.map((s) => ({ id: s.id, message: s.message, at: s.at })) : [];
  if (!vfs) {
    return {
      files: [], oldText: '', newText: '', history: [], texts: {}, baseId: null, baseMessage: null, baseAt: null,
      hasCheckpoint: false, target: 'saved', path: '', rulesOff: '', contextLines: 3, testChanged: false,
    };
  }
  const snap = findSnapshot(vfs, input.baseSnapshotId);
  const before = snapshotBefore(snap);
  const { after } = snapshotEntries(vfs);
  const contextLines = normalizeContext(input.contextLines);
  const rulesOff = String(vfs.getSetting<string>('prompt.rules.off', ''));
  const offSet = new Set(rulesOff.split(',').map((x) => x.trim()).filter(Boolean));
  const ctx = contextLines === 0 ? Infinity : contextLines;
  const relInput = resolveRel(input.path);
  if (relInput === null) {
    return {
      files: [], oldText: '', newText: '', history, texts: {}, baseId: snap?.id ?? null, baseMessage: snap?.message ?? null,
      baseAt: snap?.at ?? null, hasCheckpoint: !!snap, target: 'saved', path: '', rulesOff, contextLines, testChanged: false,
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
  return {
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
}

function baseLabel(data: PromptData): string {
  if (!data.baseId) return 'no checkpoint (every file counts as new)';
  const when = data.baseAt ? `, ${relativeTime(data.baseAt)}` : '';
  return `checkpoint ${data.baseId.slice(0, 7)} "${data.baseMessage ?? ''}"${when}`;
}

function targetLabel(data: PromptData): string {
  if (data.target === 'buffer') return 'Notepad buffer (unsaved text included)';
  if (data.target === 'saved') return 'saved files';
  return 'saved workspace (all changed files)';
}

/** Build the Markdown prompt in the worker (used by `prompt --out` / `--copy` and the drawer). */
export async function promptBuild(vfs: Vfs | null, input: PromptInput, options: PromptBuildOptions): Promise<PromptBuildOutput> {
  if (!vfs) throw new Error('XZvac storage is not open.');
  const data = await promptData(vfs, input);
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

// ------------------------------------------------------------------ Summariser tab data

export async function tabSummary(vfs: Vfs | null, baseSnapshotId?: string): Promise<TabSummaryResult> {
  const empty: TabSummaryResult = { ...DEFAULT_SUMMARY_RESULT, at: Date.now() };
  if (!vfs) return { ...empty, text: 'XZvac storage is not open.\n' };
  try {
    const data = await promptData(vfs, { path: '', ...(baseSnapshotId ? { baseSnapshotId } : {}) });
    const snaps: TabSnapshotInfo[] = data.history
      .slice(-20)
      .reverse()
      .map((s) => ({ id: s.id, message: s.message, at: s.at, files: Object.keys(vfs.snapshots.find((x) => x.id === s.id)?.files ?? {}).length }));
    const reports = data.files;
    const added = reports.reduce((n, r) => n + r.added, 0);
    const removed = reports.reduce((n, r) => n + r.removed, 0);
    if (!reports.length) {
      const lines: string[] = [];
      if (!data.hasCheckpoint) lines.push('No checkpoint yet. Saving one will make later summaries compare against it.', '');
      lines.push('Nothing changed since the last checkpoint. Working tree matches it.');
      return { ...empty, ok: true, text: lines.join('\n') + '\n', hasChanges: false, hasSnapshot: data.hasCheckpoint, snapshots: snaps, at: Date.now() };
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
    const facts = reports.map((r) => r.facts).filter((f): f is FileFacts => !!f);
    const cls = classifyFiles(facts);
    lines.push('', `Suggested checkpoint message (rules, ${cls.info.confidence} confidence)`);
    lines.push(`  ${cls.subject}`);
    if (cls.info.reasons.length) lines.push(`  reasons: ${cls.info.reasons.join('; ')}`);
    const walkthrough = reports.map((r) => `${r.path}: ${reportWhat(r)} (+${r.added} -${r.removed})`);
    return {
      ok: true,
      text: lines.join('\n') + '\n',
      draft: cls.subject,
      hasChanges: true,
      hasSnapshot: data.hasCheckpoint,
      filesChanged: reports.length,
      added,
      removed,
      walkthrough,
      issues: allIssues.map(formatIssue),
      snapshots: snaps,
      at: Date.now(),
    };
  } catch (e) {
    return { ...empty, text: `The summariser could not read your files: ${(e as Error)?.message ?? String(e)}\n` };
  }
}
