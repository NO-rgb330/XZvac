/**
 * GitHub-style multi-repository IDE backend. Everything lives in the local VFS:
 * repositories are folders under /home/user/repos (plus the default 'home'
 * repository at /home/user), and metadata (branches, commits, issues, pull
 * requests, releases, workflow runs) is stored in one VFS setting.
 */
import type { Vfs } from '../vfs/vfs';
import type { Inode, Op } from '../vfs/types';
import { key, validName } from '../vfs/names';
import { detectLanguage, languageLabel } from '../lib/languages';
import {
  BUILD_SETTING,
  SAVED_BUILDS,
  bundledVersion,
  resolveActiveVersion,
} from './builds';
import type {
  IdeBuildInfo,
  IdeCommitChange,
  IdeCommitDetail,
  IdeCommitDiff,
  IdeCommitSummary,
  IdeIssue,
  IdeIssueComment,
  IdeLanguageStat,
  IdePullRequest,
  IdeRelease,
  IdeRepoSummary,
  IdeRepoView,
  IdeRequest,
  IdeResult,
  IdeStateView,
  IdeTreeNode,
  IdeTreeView,
  IdeVisibility,
  IdeWorkflowResult,
  IdeWorkflowRun,
  IdeIssueEvidence,
  IdeReviewResult,
  IdeReviewScope,
  IdeSuppression,
  IdeReviewHistoryEntry,
} from './protocol';
import type { ReviewCounts, ReviewFinding } from '../engine/review';

const HOME = '/home/user';
const REPOS_DIR = '/home/user/repos';
const HOME_REPO_ID = 'home';
const STORE_KEY = 'ide.state.v1';
export const MAX_REPOS = 1000;
export function repoLimitReached(count: number): boolean {
  return count >= MAX_REPOS;
}
const MAX_COMMITS = 50;
const SNAPSHOT_FILE_LIMIT = 64 * 1024;
const DIFF_TEXT_LIMIT = 16000;
const MAX_STORED_DIFFS = 60;
const README_LIMIT = 256 * 1024;
const TREE_NODE_LIMIT = 50000;
const CHECK_FILE_LIMIT = 256 * 1024;
const CHECK_MAX_FILES = 200;
const ALLOWED_LABELS = ['bug', 'enhancement', 'question', 'documentation', 'good first issue'];

const TEXT_LIKE_EXT =
  /\.(txt|text|md|markdown|json|jsonc|csv|tsv|log|ini|cfg|conf|yml|yaml|toml|xml|html?|css|scss|less|js|mjs|cjs|ts|tsx|jsx|py|rb|go|rs|c|h|cc|cpp|hpp|java|kt|swift|php|sh|bash|zsh|bat|cmd|ps1|sql|svg|vue|svelte|graphql|gql|lua|pl|dart|scala|clj|ex|exs|erl|hs|ml|zig|nim|v|d|r|m|mm|cs|fs|vb|asm|s)$/i;
const TEXT_LIKE_NAME = /^(readme|license|notice|changelog|dockerfile|makefile|procfile|gemfile|rakefile|justfile)(\.|$)/i;
const TEXT_LIKE_MIME = /^(text\/|application\/(json|xml|javascript|x-sh|toml|yaml|x-yaml|sql))/i;

interface IdeFileSnap {
  size: number;
  modifiedAt: number;
  text?: string;
  truncated?: boolean;
}

interface IdeCommitRecord extends IdeCommitSummary {
  diffs: IdeCommitDiff[];
}

interface IdeBranchRecord {
  name: string;
  createdAt: number;
  head: string | null;
  snapshot: Record<string, IdeFileSnap>;
}

interface IdeRepoRecord {
  id: string;
  name: string;
  description: string;
  visibility: IdeVisibility;
  createdAt: number;
  updatedAt: number;
  currentBranch: string;
  branches: Record<string, IdeBranchRecord>;
  commits: IdeCommitRecord[];
  issues: IdeIssue[];
  prs: IdePullRequest[];
  releases: IdeRelease[];
  runs: IdeWorkflowRun[];
  nextIssue: number;
  nextPr: number;
  nextRun: number;
  nextRelease: number;
  starred: boolean;
  topics: string[];
  website: string;
  suppressions: IdeSuppression[];
  reviewHistory?: IdeReviewHistoryEntry[];
  /** Cached file/byte counts tied to a VFS revision (persisted to avoid repo walks). */
  index?: { revision: number; files: number; bytes: number };
}

interface IdeStore {
  version: 1;
  repos: Record<string, IdeRepoRecord>;
}

interface IdeUndoRecord {
  label: string;
  undo(): Promise<void>;
  redo(): Promise<void>;
}

const undoStacks = new Map<string, { undo: IdeUndoRecord[]; redo: IdeUndoRecord[] }>();
const UNDO_LIMIT = 30;

function stackFor(repoId: string): { undo: IdeUndoRecord[]; redo: IdeUndoRecord[] } {
  let st = undoStacks.get(repoId);
  if (!st) {
    st = { undo: [], redo: [] };
    undoStacks.set(repoId, st);
  }
  return st;
}

function pushUndo(repoId: string, record: IdeUndoRecord): void {
  const st = stackFor(repoId);
  st.undo.push(record);
  if (st.undo.length > UNDO_LIMIT) st.undo.shift();
  st.redo.length = 0;
}

// ------------------------------------------------------------------ helpers

function fail(message: string): never {
  throw new Error(message);
}

function now(): number {
  return Date.now();
}

function hexId(len: number): string {
  const bytes = new Uint8Array(Math.ceil(len / 2));
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out.slice(0, len);
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function evictFirst<K>(map: Map<K, unknown>): void {
  const k = map.keys().next().value;
  if (k !== undefined) map.delete(k);
}

function repoIdForName(name: string): string {
  const id = name.toLowerCase();
  return id === HOME_REPO_ID ? 'repo-home' : id;
}

function repoRoot(repo: IdeRepoRecord): string {
  return repo.id === HOME_REPO_ID ? HOME : `${REPOS_DIR}/${repo.name}`;
}

function newBranch(name: string): IdeBranchRecord {
  return { name, createdAt: now(), head: null, snapshot: {} };
}

function newRepoRecord(id: string, name: string, createdAt: number, description = '', visibility: IdeVisibility = 'private'): IdeRepoRecord {
  return {
    id,
    name,
    description,
    visibility,
    createdAt,
    updatedAt: createdAt,
    currentBranch: 'main',
    branches: { main: newBranch('main') },
    commits: [],
    issues: [],
    prs: [],
    releases: [],
    runs: [],
    nextIssue: 1,
    nextPr: 1,
    nextRun: 1,
    nextRelease: 1,
    starred: false,
    topics: [],
    website: '',
    suppressions: [],
    reviewHistory: [],
  };
}

function ensureMain(repo: IdeRepoRecord): void {
  if (!repo.branches.main) {
    repo.branches.main = newBranch('main');
    repo.currentBranch = 'main';
  }
  if (!repo.branches[repo.currentBranch]) repo.currentBranch = 'main';
}

async function loadStore(vfs: Vfs): Promise<IdeStore> {
  let store = vfs.getSetting<IdeStore | null>(STORE_KEY, null);
  if (!store || store.version !== 1 || typeof store.repos !== 'object' || store.repos === null) {
    store = { version: 1, repos: {} };
  }
  let changed = false;
  if (!store.repos[HOME_REPO_ID]) {
    const home = newRepoRecord(HOME_REPO_ID, 'home', (vfs.tree.lookup(HOME)?.createdAt ?? now()), 'Default repository for files in your home folder.');
    store.repos[HOME_REPO_ID] = home;
    changed = true;
  }
  for (const repo of Object.values(store.repos)) {
    const beforeBranch = repo.currentBranch;
    ensureMain(repo);
    if (beforeBranch !== repo.currentBranch) changed = true;
    if (!Array.isArray(repo.suppressions)) {
      repo.suppressions = [];
      changed = true;
    }
    if (!Array.isArray(repo.reviewHistory)) {
      repo.reviewHistory = [];
      changed = true;
    }
  }
  // Smart file system: folders under /home/user/repos become repositories,
  // and repositories whose folders disappeared are dropped.
  const reposDir = vfs.tree.lookup(REPOS_DIR);
  if (reposDir && reposDir.type === 'dir') {
    for (const child of vfs.tree.children(reposDir.id)) {
      if (child.type !== 'dir') continue;
      const id = repoIdForName(child.name);
      const existing = store.repos[id];
      if (existing) {
        if (existing.name !== child.name) {
          existing.name = child.name;
          changed = true;
        }
        continue;
      }
      if (repoLimitReached(Object.keys(store.repos).length)) continue;
      store.repos[id] = newRepoRecord(id, child.name, child.createdAt);
      changed = true;
    }
  }
  for (const [id, repo] of Object.entries(store.repos)) {
    if (id === HOME_REPO_ID) continue;
    const node = vfs.tree.lookup(`${REPOS_DIR}/${repo.name}`);
    if (!node || node.type !== 'dir') {
      delete store.repos[id];
      changed = true;
    }
  }
  if (changed) await vfs.setSetting(STORE_KEY, store);
  return store;
}

async function saveStore(vfs: Vfs, store: IdeStore, touched?: IdeRepoRecord): Promise<void> {
  summaryCache.clear();
  const rev = vfs.revision;
  if (touched?.index && touched.index.revision !== rev) delete touched.index;
  for (const r of Object.values(store.repos)) {
    if (r !== touched && r.index && r.index.revision !== rev) r.index = { ...r.index, revision: rev };
  }
  await vfs.setSetting(STORE_KEY, store);
}

function needRepo(store: IdeStore, id: string): IdeRepoRecord {
  const repo = store.repos[id];
  if (!repo) fail(`No repository called '${id}'.`);
  return repo;
}

function validateRepoName(raw: string): string {
  const name = (raw ?? '').trim();
  if (!name) fail('Type a repository name.');
  if (name.length > 64) fail('Keep the repository name under 64 characters.');
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) || name.endsWith('.') || name.includes('..')) {
    fail('Use letters, numbers, hyphens, underscores and dots for a repository name (start with a letter or number).');
  }
  if (name.toLowerCase() === HOME_REPO_ID) fail("The name 'home' is reserved for the default repository.");
  return name;
}

function validateNewName(raw: string, what: string): string {
  const name = (raw ?? '').trim();
  if (!name) fail(`Type a ${what} name.`);
  if (!validName(name) || name === '.' || name === '..') {
    fail(`That ${what} name can't be used. Avoid \\ / : * ? " < > | and keep it under 255 characters.`);
  }
  return name;
}

function validateBranchName(raw: string): string {
  const name = (raw ?? '').trim();
  if (!name) fail('Type a branch name.');
  if (name.length > 64 || !/^[A-Za-z0-9._/-]+$/.test(name) || name.startsWith('/') || name.endsWith('/') || name.includes('//') || name.includes('..') || name.endsWith('.') || name.startsWith('-')) {
    fail("That branch name can't be used. Use letters, numbers, dots, dashes, underscores or slashes.");
  }
  if (name === 'HEAD') fail("'HEAD' is reserved.");
  return name;
}

function cleanRel(raw: string): string {
  const rel = (raw ?? '').replace(/^\/+/, '').replace(/\/+$/, '');
  if (!rel) return '';
  if (rel.includes('\\') || rel.includes('\0')) fail('That path is not valid here.');
  const parts = rel.split('/');
  for (const p of parts) {
    if (!p || p === '.' || p === '..') fail('That path is not valid here.');
  }
  return parts.join('/');
}

function fullRepoPath(repo: IdeRepoRecord, rel: string): string {
  return rel ? `${repoRoot(repo)}/${rel}` : repoRoot(repo);
}

function assertHomeReserved(repo: IdeRepoRecord, rel: string): void {
  if (repo.id !== HOME_REPO_ID) return;
  const first = rel.split('/')[0]?.toLowerCase();
  if (first === 'repos') fail("'repos' is managed by the IDE and cannot be changed from the default repository.");
}

function textLike(node: Inode, path: string): boolean {
  if (TEXT_LIKE_EXT.test(path) || TEXT_LIKE_NAME.test(node.name) || TEXT_LIKE_MIME.test(node.mime || '')) return true;
  const lang = detectLanguage(node.name);
  return lang.id !== 'text';
}

async function readTextPrefix(vfs: Vfs, node: Inode, maxChars: number): Promise<{ text: string; truncated: boolean }> {
  if (node.size === 0 || !node.blobId) return { text: '', truncated: false };
  const file = await vfs.openBlob(node);
  const slice = node.size > maxChars ? file.slice(0, maxChars) : file;
  const buf = await slice.arrayBuffer();
  let text = new TextDecoder('utf-8', { fatal: false }).decode(buf);
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  return { text, truncated: node.size > maxChars };
}

interface RepoFile {
  node: Inode;
  rel: string;
}

function repoFiles(vfs: Vfs, repo: IdeRepoRecord): RepoFile[] {
  const root = vfs.tree.lookup(repoRoot(repo));
  if (!root || root.type !== 'dir') return [];
  const out: RepoFile[] = [];
  const visit = (dir: Inode, prefix: string): void => {
    for (const child of vfs.tree.children(dir.id)) {
      if (repo.id === HOME_REPO_ID && !prefix && child.name.toLowerCase() === 'repos') continue;
      const rel = prefix ? `${prefix}/${child.name}` : child.name;
      if (child.type === 'dir') visit(child, rel);
      else out.push({ node: child, rel });
    }
  };
  visit(root, '');
  return out;
}

function splitTextLines(text: string): string[] {
  if (!text) return [];
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

function lineDiffStats(a: string, b: string): { added: number; removed: number } {
  if (a === b) return { added: 0, removed: 0 };
  const A = splitTextLines(a);
  const B = splitTextLines(b);
  if (A.length === 0) return { added: B.length, removed: 0 };
  if (B.length === 0) return { added: 0, removed: A.length };
  if (A.length * B.length <= 4_000_000) {
    let prev = new Int32Array(B.length + 1);
    let cur = new Int32Array(B.length + 1);
    for (let i = 1; i <= A.length; i++) {
      const ai = A[i - 1];
      cur[0] = 0;
      for (let j = 1; j <= B.length; j++) {
        cur[j] = ai === B[j - 1] ? prev[j - 1]! + 1 : Math.max(prev[j]!, cur[j - 1]!);
      }
      const tmp = prev;
      prev = cur;
      cur = tmp;
    }
    const lcs = prev[B.length]!;
    return { added: B.length - lcs, removed: A.length - lcs };
  }
  const counts = new Map<string, number>();
  for (const line of A) counts.set(line, (counts.get(line) ?? 0) + 1);
  let common = 0;
  for (const line of B) {
    const c = counts.get(line);
    if (c) {
      common++;
      counts.set(line, c - 1);
    }
  }
  return { added: B.length - common, removed: A.length - common };
}

function clipDiff(text: string | undefined): string | undefined {
  if (text === undefined) return undefined;
  return text.length > DIFF_TEXT_LIMIT ? text.slice(0, DIFF_TEXT_LIMIT) : text;
}

async function captureSnapshot(vfs: Vfs, repo: IdeRepoRecord): Promise<Record<string, IdeFileSnap>> {
  const snapshot: Record<string, IdeFileSnap> = {};
  for (const { node, rel } of repoFiles(vfs, repo)) {
    const base = { size: node.size, modifiedAt: node.modifiedAt };
    if (node.size <= SNAPSHOT_FILE_LIMIT && textLike(node, rel)) {
      try {
        const { text } = await readTextPrefix(vfs, node, SNAPSHOT_FILE_LIMIT);
        snapshot[rel] = { ...base, text };
      } catch {
        snapshot[rel] = { ...base, truncated: true };
      }
    } else {
      snapshot[rel] = { ...base, truncated: true };
    }
  }
  return snapshot;
}

function diffSnapshots(
  before: Record<string, IdeFileSnap>,
  after: Record<string, IdeFileSnap>,
): { changes: IdeCommitChange[]; diffs: IdeCommitDiff[]; added: number; removed: number; files: number } {
  const paths = Array.from(new Set([...Object.keys(before), ...Object.keys(after)])).sort();
  const changes: IdeCommitChange[] = [];
  const diffs: IdeCommitDiff[] = [];
  let added = 0;
  let removed = 0;
  for (const path of paths) {
    const b = before[path];
    const a = after[path];
    if (!b && a) {
      const lines = a.text !== undefined ? splitTextLines(a.text).length : 0;
      const trunc = a.truncated === true || a.text === undefined || (a.text?.length ?? 0) > DIFF_TEXT_LIMIT;
      const change: IdeCommitChange = { path, status: 'added', added: lines, removed: 0 };
      if (trunc) change.truncated = true;
      changes.push(change);
      added += lines;
      const diff: IdeCommitDiff = { path, status: 'added', added: lines, removed: 0 };
      const afterText = clipDiff(a.text);
      if (afterText !== undefined) diff.after = afterText;
      if (trunc || (a.text?.length ?? 0) > DIFF_TEXT_LIMIT) diff.truncated = true;
      diffs.push(diff);
    } else if (b && !a) {
      const lines = b.text !== undefined ? splitTextLines(b.text).length : 0;
      const trunc = b.truncated === true || b.text === undefined || (b.text?.length ?? 0) > DIFF_TEXT_LIMIT;
      const change: IdeCommitChange = { path, status: 'deleted', added: 0, removed: lines };
      if (trunc) change.truncated = true;
      changes.push(change);
      removed += lines;
      const diff: IdeCommitDiff = { path, status: 'deleted', added: 0, removed: lines };
      const beforeText = clipDiff(b.text);
      if (beforeText !== undefined) diff.before = beforeText;
      if (trunc || (b.text?.length ?? 0) > DIFF_TEXT_LIMIT) diff.truncated = true;
      diffs.push(diff);
    } else if (b && a) {
      const bothText = b.text !== undefined && a.text !== undefined;
      const changed = bothText ? b.text !== a.text : b.size !== a.size || b.modifiedAt !== a.modifiedAt;
      if (!changed) continue;
      const stats = bothText ? lineDiffStats(b.text!, a.text!) : { added: 0, removed: 0 };
      const trunc = b.truncated === true || a.truncated === true || !bothText || (b.text?.length ?? 0) > DIFF_TEXT_LIMIT || (a.text?.length ?? 0) > DIFF_TEXT_LIMIT;
      const change: IdeCommitChange = { path, status: 'modified', added: stats.added, removed: stats.removed };
      if (trunc) change.truncated = true;
      changes.push(change);
      added += stats.added;
      removed += stats.removed;
      const diff: IdeCommitDiff = { path, status: 'modified', added: stats.added, removed: stats.removed };
      const beforeText = clipDiff(b.text);
      const afterText = clipDiff(a.text);
      if (beforeText !== undefined) diff.before = beforeText;
      if (afterText !== undefined) diff.after = afterText;
      if (trunc) diff.truncated = true;
      diffs.push(diff);
    }
  }
  return { changes, diffs, added, removed, files: changes.length };
}

function nextCommitId(repo: IdeRepoRecord): string {
  for (let i = 0; i < 20; i++) {
    const id = hexId(7);
    if (!repo.commits.some((c) => c.id === id)) return id;
  }
  return hexId(12);
}

function stripCommit(record: IdeCommitRecord): IdeCommitSummary {
  return {
    id: record.id,
    branch: record.branch,
    message: record.message,
    at: record.at,
    author: record.author,
    parent: record.parent,
    files: record.files,
    added: record.added,
    removed: record.removed,
    changes: record.changes,
  };
}

function addCommit(
  repo: IdeRepoRecord,
  branchName: string,
  message: string,
  parent: string | null,
  diff: { changes: IdeCommitChange[]; diffs: IdeCommitDiff[]; added: number; removed: number; files: number },
  snapshot: Record<string, IdeFileSnap>,
): IdeCommitRecord {
  const branch = repo.branches[branchName]!;
  const at = now();
  const commit: IdeCommitRecord = {
    id: nextCommitId(repo),
    branch: branchName,
    message,
    at,
    author: 'user',
    parent,
    files: diff.files,
    added: diff.added,
    removed: diff.removed,
    changes: diff.changes,
    diffs: diff.diffs.slice(0, MAX_STORED_DIFFS),
  };
  repo.commits.push(commit);
  if (repo.commits.length > MAX_COMMITS) repo.commits.splice(0, repo.commits.length - MAX_COMMITS);
  branch.head = commit.id;
  branch.snapshot = snapshot;
  repo.updatedAt = at;
  return commit;
}

const summaryCache = new Map<string, { treeVersion: number; revision: number; updatedAt: number; summary: IdeRepoSummary }>();
const treeCache = new Map<string, { revision: number; treeVersion: number; branch: string; view: IdeTreeView }>();
let indexDirty = false;

function repoSummary(vfs: Vfs, repo: IdeRepoRecord): IdeRepoSummary {
  const cached = summaryCache.get(repo.id);
  if (
    cached &&
    cached.treeVersion === vfs.tree.version &&
    cached.revision === vfs.revision &&
    cached.updatedAt === repo.updatedAt
  ) {
    return cached.summary;
  }
  const rev = vfs.revision;
  let files: number;
  let bytes: number;
  if (repo.index && repo.index.revision === rev) {
    files = repo.index.files;
    bytes = repo.index.bytes;
  } else {
    const list = repoFiles(vfs, repo);
    files = list.length;
    bytes = 0;
    for (const f of list) bytes += f.node.size;
    repo.index = { revision: rev, files, bytes };
    indexDirty = true;
  }
  const summary: IdeRepoSummary = {
    id: repo.id,
    name: repo.name,
    description: repo.description,
    visibility: repo.visibility,
    isDefault: repo.id === HOME_REPO_ID,
    starred: repo.starred,
    topics: [...repo.topics],
    website: repo.website,
    branch: repo.currentBranch,
    branchCount: Object.keys(repo.branches).length,
    fileCount: files,
    bytes,
    commitCount: repo.commits.length,
    openIssues: repo.issues.filter((i) => i.state === 'open').length,
    openPrs: repo.prs.filter((p) => p.state === 'open').length,
    runCount: repo.runs.length,
    releaseCount: repo.releases.length,
    createdAt: repo.createdAt,
    updatedAt: repo.updatedAt,
  };
  summaryCache.set(repo.id, { treeVersion: vfs.tree.version, revision: rev, updatedAt: repo.updatedAt, summary });
  return summary;
}

function stateView(vfs: Vfs, store: IdeStore): IdeStateView {
  const repos = Object.values(store.repos)
    .map((r) => repoSummary(vfs, r))
    .sort(
      (a, b) =>
        Number(b.isDefault) - Number(a.isDefault) ||
        Number(b.starred) - Number(a.starred) ||
        a.name.localeCompare(b.name),
    );
  const activeVersion = resolveActiveVersion(vfs.getSetting<string>(BUILD_SETTING, ''));
  const bundled = bundledVersion();
  const builds: IdeBuildInfo[] = SAVED_BUILDS.map((b) => {
    const info: IdeBuildInfo = {
      version: b.version,
      label: b.label,
      date: b.date,
      notes: b.notes,
      active: b.version === activeVersion,
      bundled: b.version === bundled,
    };
    if (b.commit) info.commit = b.commit;
    return info;
  });
  return { repos, activeVersion, bundledVersion: bundled, limit: MAX_REPOS, builds };
}

function treeView(vfs: Vfs, repo: IdeRepoRecord): IdeTreeView {
  const root = vfs.tree.lookup(repoRoot(repo));
  const nodes: IdeTreeNode[] = [];
  let totalFiles = 0;
  let totalBytes = 0;
  let truncated = false;
  const langs = new Map<string, IdeLanguageStat>();
  if (!root || root.type !== 'dir') {
    return { repoId: repo.id, branch: repo.currentBranch, nodes, totalFiles, totalBytes, languages: [], truncated };
  }
  const visit = (dir: Inode, prefix: string, depth: number): void => {
    for (const child of vfs.tree.children(dir.id)) {
      if (repo.id === HOME_REPO_ID && !prefix && child.name.toLowerCase() === 'repos') continue;
      const rel = prefix ? `${prefix}/${child.name}` : child.name;
      if (child.type === 'dir') {
        if (nodes.length < TREE_NODE_LIMIT) nodes.push({ path: rel, name: child.name, type: 'dir', depth, size: 0, modifiedAt: child.modifiedAt });
        else truncated = true;
        visit(child, rel, depth + 1);
      } else {
        totalFiles++;
        totalBytes += child.size;
        const langId = detectLanguage(child.name).id;
        const stat = langs.get(langId) ?? { id: langId, label: languageLabel(langId), files: 0, bytes: 0 };
        stat.files++;
        stat.bytes += child.size;
        langs.set(langId, stat);
        if (nodes.length < TREE_NODE_LIMIT) {
          nodes.push({
            path: rel,
            name: child.name,
            type: 'file',
            depth,
            size: child.size,
            modifiedAt: child.modifiedAt,
            language: langId,
            languageLabel: languageLabel(langId),
          });
        } else truncated = true;
      }
    }
  };
  visit(root, '', 0);
  return {
    repoId: repo.id,
    branch: repo.currentBranch,
    nodes,
    totalFiles,
    totalBytes,
    languages: Array.from(langs.values()).sort((a, b) => b.bytes - a.bytes),
    truncated,
  };
}

async function treeViewWithReadme(vfs: Vfs, repo: IdeRepoRecord): Promise<IdeTreeView> {
  const cacheKey = `${repo.id}:${repo.currentBranch}:${vfs.revision}:${vfs.tree.version}`;
  const hit = treeCache.get(cacheKey);
  if (hit) return hit.view;
  const view = treeView(vfs, repo);
  const root = vfs.tree.lookup(repoRoot(repo));
  if (root && root.type === 'dir') {
    const readme = vfs.tree.children(root.id).find((n) => n.type === 'file' && /^readme(\.(md|txt|markdown))?$/i.test(n.name));
    if (readme) {
      try {
        const read = await readTextPrefix(vfs, readme, README_LIMIT);
        view.readme = { path: readme.name, text: read.text, truncated: read.truncated || readme.size > README_LIMIT };
      } catch {
        /* unreadable README; leave it out */
      }
    }
  }
  treeCache.set(cacheKey, { revision: vfs.revision, treeVersion: vfs.tree.version, branch: repo.currentBranch, view });
  if (treeCache.size > 12) evictFirst(treeCache);
  return view;
}

function repoView(vfs: Vfs, repo: IdeRepoRecord): IdeRepoView {
  const root = vfs.tree.lookup(repoRoot(repo));
  let readmePath: string | undefined;
  if (root && root.type === 'dir') {
    const readme = vfs.tree.children(root.id).find((n) => n.type === 'file' && /^readme(\.(md|txt|markdown))?$/i.test(n.name));
    if (readme) readmePath = readme.name;
  }
  const hist = undoStacks.get(repo.id);
  const view: IdeRepoView = {
    repo: repoSummary(vfs, repo),
    currentBranch: repo.currentBranch,
    branches: Object.values(repo.branches)
      .map((b) => ({ name: b.name, head: b.head, createdAt: b.createdAt }))
      .sort((a, b) => Number(b.name === 'main') - Number(a.name === 'main') || a.name.localeCompare(b.name)),
    recentCommits: repo.commits.slice(-5).reverse().map(stripCommit),
    canUndo: !!hist && hist.undo.length > 0,
    canRedo: !!hist && hist.redo.length > 0,
  };
  if (readmePath) view.readmePath = readmePath;
  if (hist && hist.undo.length) view.undoLabel = hist.undo[hist.undo.length - 1]!.label;
  if (hist && hist.redo.length) view.redoLabel = hist.redo[hist.redo.length - 1]!.label;
  return view;
}

async function resultFor(vfs: Vfs, store: IdeStore, repoId?: string, notice?: string): Promise<IdeResult> {
  const result: IdeResult = { ok: true, state: stateView(vfs, store) };
  if (notice !== undefined) result.notice = notice;
  const repo = repoId ? store.repos[repoId] : undefined;
  if (repo) {
    result.repo = repoView(vfs, repo);
    result.tree = await treeViewWithReadme(vfs, repo);
  }
  return result;
}

type MetaSection = 'issues' | 'prs' | 'commits' | 'actions' | 'releases';

function attachMeta(res: IdeResult, repo: IdeRepoRecord, section: MetaSection): IdeResult {
  switch (section) {
    case 'issues':
      res.issues = [...repo.issues].reverse();
      break;
    case 'prs':
      res.prs = [...repo.prs].reverse();
      break;
    case 'commits':
      res.commits = [...repo.commits].reverse().map(stripCommit);
      break;
    case 'actions':
      res.runs = [...repo.runs].reverse();
      break;
    case 'releases':
      res.releases = [...repo.releases].reverse();
      break;
  }
  return res;
}

// ------------------------------------------------------------------ review scanner (v1.0.8)

const REVIEW_TEXT_LIMIT = 256 * 1024;
const REVIEW_MAX_FILES = 400;
const REVIEW_MAX_TOTAL = 4_000_000;
const REVIEW_COMMIT_DIFF_LIMIT = 60;

interface ReviewFileSet {
  files: Array<{ path: string; text: string }>;
  limits: string[];
  scanned: number;
}

const workingScanCache = new Map<string, { findings: ReviewFinding[]; limits: string[]; scanned: number }>();
const workingFilesCache = new Map<string, Array<{ path: string; text: string }>>();
const commitFixedCache = new Map<string, ReviewFinding[]>();
const fileFindingsCache = new Map<string, ReviewFinding[]>();
const FILE_FINDINGS_CACHE_MAX = 2500;

function reviewTextKey(path: string, text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return `${path}:${text.length}:${(h >>> 0).toString(36)}`;
}

async function scanFilesCachedWithReview(files: Array<{ path: string; text: string }>): Promise<ReviewFinding[]> {
  const rv = await import('../engine/review');
  const out: ReviewFinding[] = [];
  for (const f of files) {
    const key = reviewTextKey(f.path, f.text);
    let found = fileFindingsCache.get(key);
    if (!found) {
      found = rv.scanReviewFile(f.path, f.text);
      fileFindingsCache.set(key, found);
      if (fileFindingsCache.size > FILE_FINDINGS_CACHE_MAX) evictFirst(fileFindingsCache);
    }
    out.push(...found);
  }
  out.push(...rv.scanImportIssues(files));
  out.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line || a.rule.localeCompare(b.rule));
  return out;
}

function clearReviewCaches(repoId?: string): void {
  for (const m of [workingScanCache, workingFilesCache, commitFixedCache] as Map<string, unknown>[]) {
    for (const k of [...m.keys()]) if (!repoId || k.startsWith(`${repoId}:`)) m.delete(k);
  }
}

function isReviewTestPath(path: string): boolean {
  return /(^|\/)(tests?|__tests__|spec)\//i.test(path) || /\.(?:test|spec)\.[a-z0-9]+$/i.test(path);
}

async function readTextFilesForReview(vfs: Vfs, repo: IdeRepoRecord): Promise<ReviewFileSet> {
  const limits: string[] = [];
  const files: Array<{ path: string; text: string }> = [];
  const all = repoFiles(vfs, repo).sort((a, b) => a.rel.localeCompare(b.rel));
  let scanned = 0;
  let total = 0;
  let skipped = 0;
  for (const { node, rel } of all) {
    if (files.length >= REVIEW_MAX_FILES) {
      if (!limits.includes(`only the first ${REVIEW_MAX_FILES} files were scanned`)) limits.push(`only the first ${REVIEW_MAX_FILES} files were scanned`);
      skipped++;
      break;
    }
    if (node.size > REVIEW_TEXT_LIMIT || !textLike(node, rel)) {
      skipped++;
      continue;
    }
    if (total + node.size > REVIEW_MAX_TOTAL) {
      if (!limits.includes(`scan stopped after ${REVIEW_MAX_TOTAL} characters`)) limits.push(`scan stopped after ${REVIEW_MAX_TOTAL} characters`);
      skipped++;
      continue;
    }
    try {
      const { text } = await readTextPrefix(vfs, node, REVIEW_TEXT_LIMIT);
      total += text.length;
      scanned++;
      files.push({ path: rel, text });
    } catch {
      skipped++;
    }
  }
  if (skipped && !limits.length) limits.push(`${skipped} file${skipped === 1 ? '' : 's'} skipped (large or binary)`);
  return { files, limits, scanned };
}

function readSnapshotFilesForReview(snapshot: Record<string, IdeFileSnap>): ReviewFileSet {
  const limits: string[] = [];
  const files: Array<{ path: string; text: string }> = [];
  const paths = Object.keys(snapshot).sort();
  let total = 0;
  let skipped = 0;
  for (const path of paths) {
    if (files.length >= REVIEW_MAX_FILES) {
      if (!limits.includes(`only the first ${REVIEW_MAX_FILES} snapshot files were scanned`)) limits.push(`only the first ${REVIEW_MAX_FILES} snapshot files were scanned`);
      skipped++;
      continue;
    }
    const snap = snapshot[path];
    if (!snap || snap.text === undefined || snap.truncated) {
      skipped++;
      continue;
    }
    if (total + snap.text.length > REVIEW_MAX_TOTAL) {
      if (!limits.includes(`snapshot scan stopped after ${REVIEW_MAX_TOTAL} characters`)) limits.push(`snapshot scan stopped after ${REVIEW_MAX_TOTAL} characters`);
      skipped++;
      continue;
    }
    total += snap.text.length;
    files.push({ path, text: snap.text });
  }
  if (skipped && !limits.length) limits.push(`${skipped} snapshot file${skipped === 1 ? '' : 's'} not archived (large or binary)`);
  return { files, limits, scanned: files.length };
}

function readCommitDiffFilesForReview(record: IdeCommitRecord): {
  before: Array<{ path: string; text: string }>;
  after: Array<{ path: string; text: string }>;
  limits: string[];
  scanned: number;
} {
  const limits: string[] = [];
  const before: Array<{ path: string; text: string }> = [];
  const after: Array<{ path: string; text: string }> = [];
  const diffs = record.diffs.slice(0, REVIEW_COMMIT_DIFF_LIMIT);
  if (record.diffs.length > diffs.length) limits.push(`only the first ${REVIEW_COMMIT_DIFF_LIMIT} changed files were scanned`);
  let skipped = 0;
  for (const d of diffs) {
    if (d.truncated) {
      skipped++;
      if (!limits.includes('some diff previews were truncated')) limits.push('some diff previews were truncated');
    }
    if (d.status !== 'added' && d.before !== undefined) before.push({ path: d.path, text: d.before });
    if (d.status !== 'deleted' && d.after !== undefined) after.push({ path: d.path, text: d.after });
  }
  if (skipped === 0 && limits.length === 0 && record.files > diffs.length) limits.push(`${record.files - diffs.length} changed file(s) had no archived diff preview`);
  return { before, after, limits, scanned: diffs.length };
}

async function scanFilesWithReview(files: Array<{ path: string; text: string }>): Promise<ReviewFinding[]> {
  const rv = await import('../engine/review');
  return rv.scanReviewFiles(files);
}

async function scanWorkingRepo(
  vfs: Vfs,
  repo: IdeRepoRecord,
  keepFiles = false,
): Promise<{ findings: ReviewFinding[]; limits: string[]; scanned: number; files: Array<{ path: string; text: string }> }> {
  const key = `${repo.id}:${vfs.revision}:${repo.name}`;
  const hit = workingScanCache.get(key);
  let files = keepFiles ? workingFilesCache.get(key) : undefined;
  if (!hit || (keepFiles && !files)) {
    const read = await readTextFilesForReview(vfs, repo);
    if (keepFiles) {
      files = read.files;
      workingFilesCache.set(key, files);
      if (workingFilesCache.size > 2) evictFirst(workingFilesCache);
    }
    if (!hit) {
      workingScanCache.set(key, { findings: await scanFilesCachedWithReview(read.files), limits: read.limits, scanned: read.scanned });
      if (workingScanCache.size > 10) evictFirst(workingScanCache);
    }
  }
  return { ...workingScanCache.get(key)!, files: files ?? [] };
}

async function commitFixedFindings(repo: IdeRepoRecord, record: IdeCommitRecord): Promise<ReviewFinding[]> {
  const key = `${repo.id}:${repo.name}:${record.id}`;
  const hit = commitFixedCache.get(key);
  if (hit) return hit;
  const rv = await import('../engine/review');
  const packed = readCommitDiffFilesForReview(record);
  const beforeFindings = await scanFilesCachedWithReview(packed.before);
  const afterFindings = await scanFilesCachedWithReview(packed.after);
  const diff = rv.diffReviewFindings(beforeFindings, afterFindings);
  const fixed = diff.findings.filter((f) => f.status === 'fixed');
  commitFixedCache.set(key, fixed);
  if (commitFixedCache.size > 80) evictFirst(commitFixedCache);
  return fixed;
}

interface EvidenceCtx {
  w(): Promise<Set<string>>;
  c(c: IdeCommitRecord): [number[], number[]];
  p(p: IdePullRequest): number[];
}

type IssueBoard = (issue: IdeIssue) => Promise<IdeIssueEvidence>;

async function computeIssueEvidence(repo: IdeRepoRecord, issue: IdeIssue, ctx: EvidenceCtx): Promise<IdeIssueEvidence> {
  const mentionCommits = repo.commits.filter((c) => ctx.c(c)[0].includes(issue.number));
  const fixCommits = repo.commits.filter((c) => ctx.c(c)[1].includes(issue.number));
  const linkedPrs = repo.prs.filter((p) => ctx.p(p).includes(issue.number));
  const workingFp = await ctx.w();
  const origin = issue.origin;
  const originPresent = origin ? workingFp.has(origin.fingerprint) : false;
  let fixedFindings: string[] = [];
  let originFixedInCommit = false;
  for (const c of fixCommits) {
    const fixed = await commitFixedFindings(repo, c);
    fixedFindings.push(...fixed.map((f) => `${f.rule} at ${f.path}:${f.line} - ${f.message}`));
    if (origin && fixed.some((f) => f.fingerprint === origin.fingerprint)) originFixedInCommit = true;
  }
  fixedFindings = [...new Set(fixedFindings)].slice(0, 8);
  const testsChanged = fixCommits.some((c) => c.changes.some((ch) => isReviewTestPath(ch.path)));
  const checksPassed = repo.runs.some((r) => r.conclusion === 'success' && r.at >= (fixCommits[0]?.at ?? issue.createdAt));
  const linkedCommits = [...new Set([...fixCommits, ...mentionCommits])].sort((a, b) => a.at - b.at).map((c) => c.id);
  const prs = [...new Set(linkedPrs.map((p) => p.number))].sort((a, b) => a - b);
  const mergedPr = linkedPrs.some((p) => p.state === 'merged');
  let status: IdeIssueEvidence['status'];
  let summary: string;
  if (issue.state === 'open') {
    if (origin && originFixedInCommit) {
      status = 'open';
      summary = `Open, but linked commit ${fixCommits[0]?.id ?? ''} removed the ${origin.rule} finding at ${origin.path}. Close the issue when ready.`;
    } else if (fixCommits.length) {
      status = 'open';
      summary = `Open; linked fix commit ${fixCommits[0]!.id} is present.`;
    } else {
      status = 'open';
      summary = origin && !originPresent ? `Open; the ${origin.rule} finding is currently absent from the working tree.` : 'Open; no fix evidence linked yet.';
    }
  } else if (origin && originPresent) {
    if (originFixedInCommit) {
      status = 'regressed';
      summary = `Regressed: ${origin.rule} finding is present again at ${origin.path} after being fixed in ${fixCommits[0]?.id ?? 'a linked commit'}.`;
    } else {
      status = 'unverified';
      summary = `Closed, but the ${origin.rule} finding is still present at ${origin.path}:${origin.line}.`;
    }
  } else {
    const originResolved = !!origin && !originPresent;
    const strong = origin
      ? originResolved || originFixedInCommit
      : fixCommits.length > 0 || mergedPr || testsChanged;
    if (strong) {
      const verifiedBy = testsChanged || checksPassed;
      if (verifiedBy) {
        status = 'verified';
        const proof = [testsChanged ? 'tests changed' : '', checksPassed ? 'Checks passed' : ''].filter(Boolean).join(', ');
        summary = origin
          ? `Verified fix: ${origin.rule} at ${origin.path} is gone${originFixedInCommit ? ` (removed in ${fixCommits[0]?.id})` : ''}; ${proof}.`
          : `Verified fix: ${fixCommits.length ? `linked commit ${fixCommits[0]!.id}` : mergedPr ? `merged PR #${linkedPrs.find((p) => p.state === 'merged')!.number}` : 'linked references'}; ${proof}.`;
      } else if (origin ? originFixedInCommit || fixCommits.length > 0 : fixCommits.length > 0 || mergedPr || fixedFindings.length > 0) {
        status = 'strong';
        summary = origin
          ? `Strong fix: ${origin.rule} at ${origin.path} is gone${originFixedInCommit ? ` (removed in ${fixCommits[0]?.id})` : ''}; add a test or run Checks to verify.`
          : `Strong fix: ${fixCommits.length ? `linked commit ${fixCommits[0]!.id}` : mergedPr ? `merged PR #${linkedPrs.find((p) => p.state === 'merged')!.number}` : 'linked references detected'}; no test/check proof recorded yet.`;
      } else {
        status = 'likely';
        summary = origin
          ? `Likely fixed: ${origin.rule} at ${origin.path} is no longer present in the working tree; add a test or link a fix commit to verify.`
          : 'Likely fixed: linked test changes found without a linked fix commit; no test/check proof recorded yet.';
      }
    } else {
      status = 'unverified';
      summary = 'Closed without code/scan/test evidence linking the fix.';
    }
  }
  return { status, summary, commits: linkedCommits, prs, fixedFindings, testsChanged, checksPassed };
}

async function issueBoard(vfs: Vfs, repo: IdeRepoRecord): Promise<IssueBoard> {
  const rv = await import('../engine/review');
  let workingFp: Promise<Set<string>> | undefined;
  const links = new Map<string, [number[], number[]]>();
  const prs = new Map<number, number[]>();
  const memo = new Map<number, Promise<IdeIssueEvidence>>();
  const ctx: EvidenceCtx = {
    w: () => (workingFp ??= scanWorkingRepo(vfs, repo).then((w) => new Set(w.findings.map((f) => f.fingerprint)))),
    c: (c) => {
      let v = links.get(c.id);
      if (!v) links.set(c.id, (v = [rv.parseMentionLinks(c.message), rv.parseFixLinks(c.message)]));
      return v;
    },
    p: (p) => {
      let v = prs.get(p.number);
      if (!v) prs.set(p.number, (v = rv.parseMentionLinks(`${p.title}\n${p.body}`)));
      return v;
    },
  };
  return (issue) => {
    let p = memo.get(issue.number);
    if (!p) memo.set(issue.number, (p = computeIssueEvidence(repo, issue, ctx)));
    return p;
  };
}

async function issuesWithEvidence(vfs: Vfs, store: IdeStore, repo: IdeRepoRecord): Promise<IdeIssue[]> {
  void store;
  const board = await issueBoard(vfs, repo);
  const out: IdeIssue[] = [];
  for (const issue of [...repo.issues].reverse()) out.push({ ...issue, evidence: await board(issue) });
  return out;
}

function recountReview(findings: ReviewFinding[]): ReviewCounts {
  const counts: ReviewCounts = { new: 0, fixed: 0, still: 0, improved: 0, worsened: 0, current: 0, errors: 0, warnings: 0, notes: 0, suppressed: 0, total: findings.length };
  for (const f of findings) {
    if (f.suppressed) {
      counts.suppressed++;
      continue;
    }
    switch (f.status) {
      case 'new':
        counts.new++;
        break;
      case 'fixed':
        counts.fixed++;
        break;
      case 'still':
        counts.still++;
        break;
      case 'improved':
        counts.improved++;
        break;
      case 'worsened':
        counts.worsened++;
        break;
      case 'current':
        counts.current++;
        break;
      default:
        break;
    }
    if (f.status !== 'fixed') {
      if (f.severity === 'error') counts.errors++;
      else if (f.severity === 'warn') counts.warnings++;
      else counts.notes++;
    }
  }
  return counts;
}

function branchContainingCommit(repo: IdeRepoRecord, commitId: string): { branch: IdeBranchRecord; chain: IdeCommitRecord[] } | null {
  for (const branch of Object.values(repo.branches)) {
    if (!branch.head) continue;
    const chain: IdeCommitRecord[] = [];
    let cur: string | null = branch.head;
    let guard = 0;
    while (cur && guard++ <= MAX_COMMITS + 2) {
      const rec = repo.commits.find((c) => c.id === cur);
      if (!rec) break;
      chain.push(rec);
      if (rec.id === commitId) return { branch, chain };
      cur = rec.parent;
    }
  }
  return null;
}

function snapshotAtCommitFiles(repo: IdeRepoRecord, commitId: string, limits: string[]): Array<{ path: string; text: string }> {
  const found = branchContainingCommit(repo, commitId);
  if (!found) fail(`Commit ${commitId} is not in a branch history.`);
  const snap: Record<string, string> = {};
  let skipped = 0;
  for (const [path, s] of Object.entries(found.branch.snapshot ?? {})) {
    if (s.text !== undefined && !s.truncated) snap[path] = s.text;
    else skipped++;
  }
  if (skipped) limits.push(`${skipped} snapshot file${skipped === 1 ? '' : 's'} not archived (large or binary)`);
  for (const rec of found.chain) {
    if (rec.id === commitId) break;
    for (const d of rec.diffs) {
      if (d.status === 'added') delete snap[d.path];
      else if (d.before !== undefined && !d.truncated) snap[d.path] = d.before;
      else limits.push(`diff preview for ${d.path} at ${rec.id} was truncated`);
    }
  }
  const files: Array<{ path: string; text: string }> = [];
  let total = 0;
  for (const path of Object.keys(snap).sort()) {
    if (files.length >= REVIEW_MAX_FILES) {
      if (!limits.includes(`only the first ${REVIEW_MAX_FILES} snapshot files were scanned`)) limits.push(`only the first ${REVIEW_MAX_FILES} snapshot files were scanned`);
      break;
    }
    const text = snap[path]!;
    if (total + text.length > REVIEW_MAX_TOTAL) {
      if (!limits.includes(`snapshot scan stopped after ${REVIEW_MAX_TOTAL} characters`)) limits.push(`snapshot scan stopped after ${REVIEW_MAX_TOTAL} characters`);
      break;
    }
    total += text.length;
    files.push({ path, text });
  }
  return files;
}

async function buildReviewResult(
  vfs: Vfs,
  store: IdeStore,
  repo: IdeRepoRecord,
  scope: IdeReviewScope,
  opts: { path?: string; commitId?: string; prNumber?: number; from?: string; to?: string; evidence?: IssueBoard } = {},
): Promise<IdeReviewResult> {
  const rv = await import('../engine/review');
  ensureMain(repo);
  const limits: string[] = [];
  let label = 'Working tree';
  let baselineLabel = '';
  let emptyBaseline = false;
  let scannedFiles = 0;
  let beforeFiles: Array<{ path: string; text: string }> = [];
  let afterFiles: Array<{ path: string; text: string }> = [];
  let precomputedAfter: ReviewFinding[] | null = null;
  let commitFilter: string | null = null;
  let prFilter: number | null = null;
  if (scope === 'working') {
    label = 'Working tree';
    const branch = repo.branches[repo.currentBranch]!;
    if (!branch.head) {
      emptyBaseline = true;
      baselineLabel = 'No commits yet';
    } else {
      baselineLabel = `Last commit ${branch.head}`;
      const snap = readSnapshotFilesForReview(branch.snapshot ?? {});
      beforeFiles = snap.files;
      limits.push(...snap.limits);
    }
    const working = await scanWorkingRepo(vfs, repo, true);
    precomputedAfter = working.findings;
    afterFiles = working.files;
    limits.push(...working.limits);
    scannedFiles = working.scanned;
  } else if (scope === 'branch') {
    const main = repo.branches.main;
    const cur = repo.branches[repo.currentBranch];
    if (!cur) fail(`No branch called '${repo.currentBranch}'.`);
    if (!main) fail("This repository has no 'main' branch to compare with.");
    if (repo.currentBranch === 'main') fail("You're on 'main'. Switch to a feature branch to compare it with main.");
    label = `Branch ${cur.name} vs main`;
    baselineLabel = 'main';
    const base = readSnapshotFilesForReview(main.snapshot ?? {});
    const head = readSnapshotFilesForReview(cur.snapshot ?? {});
    beforeFiles = base.files;
    afterFiles = head.files;
    limits.push(...base.limits, ...head.limits);
    scannedFiles = head.scanned;
  } else if (scope === 'file') {
    const rel = cleanRel(opts.path ?? '');
    if (!rel) fail('Select a file in the tree first (or open it), then scan the file.');
    assertHomeReserved(repo, rel);
    label = `File ${rel}`;
    const branch = repo.branches[repo.currentBranch]!;
    const snap = branch.snapshot?.[rel];
    if (snap && snap.text !== undefined && !snap.truncated) beforeFiles = [{ path: rel, text: snap.text }];
    if (!branch.head) {
      emptyBaseline = true;
      baselineLabel = 'No commits yet';
    } else baselineLabel = `Last commit ${branch.head}`;
    const node = vfs.tree.lookup(fullRepoPath(repo, rel));
    if (node && node.type === 'file' && node.size <= REVIEW_TEXT_LIMIT) {
      try {
        const read = await readTextPrefix(vfs, node, REVIEW_TEXT_LIMIT);
        afterFiles = [{ path: rel, text: read.text }];
        scannedFiles = 1;
      } catch {
        /* leave empty */
      }
    } else if (!node && !snap) {
      fail(`No file called '${rel}'.`);
    }
  } else if (scope === 'commit') {
    const wantedCommit = opts.commitId || repo.branches[repo.currentBranch]?.head || '';
    if (!wantedCommit) fail('No commits yet. Create a commit first.');
    const record = repo.commits.find((c) => c.id === wantedCommit);
    if (!record) fail(`No commit called '${wantedCommit}'.`);
    commitFilter = record.id;
    label = `Commit ${record.id}`;
    baselineLabel = `Parent of ${record.id}`;
    const packed = readCommitDiffFilesForReview(record);
    beforeFiles = packed.before;
    afterFiles = packed.after;
    limits.push(...packed.limits);
    scannedFiles = packed.scanned;
  } else if (scope === 'range') {
    const toId = opts.to || repo.branches[repo.currentBranch]?.head || '';
    if (!toId) fail('No commits yet. Create a commit first.');
    const toRec = repo.commits.find((c) => c.id === toId);
    if (!toRec) fail(`No commit called '${toId}'.`);
    const fromId = opts.from || toRec.parent || '';
    if (!fromId) {
      emptyBaseline = true;
      baselineLabel = 'empty';
    } else {
      if (!repo.commits.some((c) => c.id === fromId)) fail(`No commit called '${fromId}'.`);
      beforeFiles = snapshotAtCommitFiles(repo, fromId, limits);
      baselineLabel = `commit ${fromId}`;
    }
    afterFiles = snapshotAtCommitFiles(repo, toId, limits);
    label = `Range ${fromId ? fromId.slice(0, 7) : 'empty'}..${toId.slice(0, 7)}`;
    scannedFiles = afterFiles.length;
  } else {
    const wantedPr = opts.prNumber ?? repo.prs[repo.prs.length - 1]?.number;
    if (wantedPr === undefined) fail('No pull requests in this repository yet.');
    const pr = repo.prs.find((x) => x.number === wantedPr);
    if (!pr) fail(`No pull request #${wantedPr}.`);
    prFilter = pr.number;
    const base = repo.branches[pr.base];
    const head = repo.branches[pr.head];
    if (!base) fail(`The base branch '${pr.base}' no longer exists.`);
    if (!head) fail(`The head branch '${pr.head}' no longer exists.`);
    label = `Pull request #${pr.number}`;
    baselineLabel = `Base ${pr.base}`;
    const b = readSnapshotFilesForReview(base.snapshot ?? {});
    const h = readSnapshotFilesForReview(head.snapshot ?? {});
    beforeFiles = b.files;
    afterFiles = h.files;
    limits.push(...b.limits, ...h.limits);
    scannedFiles = h.scanned;
  }
  const beforeFindings = await scanFilesCachedWithReview(beforeFiles);
  const afterFindings = precomputedAfter ?? (await scanFilesCachedWithReview(afterFiles));
  const diff = rv.diffReviewFindings(beforeFindings, afterFindings, { emptyBaseline });
  const insights = rv.analyzeReviewChange(beforeFiles, afterFiles);
  const suppressions = repo.suppressions ?? [];
  const supMap = new Map(suppressions.map((x) => [x.fingerprint, x]));
  const findings: ReviewFinding[] = diff.findings.map((f) => (supMap.has(f.fingerprint) ? { ...f, suppressed: true } : f));
  const counts = recountReview(findings);
  const risk = rv.reviewRisk(findings);
  const issueFixes: IdeReviewResult['issueFixes'] = [];
  const board = opts.evidence ?? (await issueBoard(vfs, repo));
  for (const issue of [...repo.issues].reverse()) {
    const evidence = await board(issue);
    if (commitFilter) {
      if (!evidence.commits.includes(commitFilter)) continue;
    } else if (prFilter !== null) {
      if (!evidence.prs.includes(prFilter)) continue;
    } else if (evidence.status === 'open' && evidence.commits.length === 0 && evidence.prs.length === 0) {
      continue;
    }
    issueFixes.push({ issue: issue.number, title: issue.title, state: issue.state, evidence });
  }
  return {
    repoId: repo.id,
    scope,
    label,
    baselineLabel,
    approximate: limits.length > 0,
    limits: [...new Set(limits)],
    findings,
    counts,
    risk,
    suppressions,
    issueFixes,
    scannedFiles,
    insights,
    history: [...(repo.reviewHistory ?? [])],
  };
}

function mergeGateFor(review: IdeReviewResult): { ready: boolean; blockers: string[]; notes: string[] } {
  const blockers: string[] = [];
  const notes: string[] = [];
  const newErrors = review.findings.filter((f) => !f.suppressed && (f.status === 'new' || f.status === 'worsened') && f.severity === 'error');
  for (const f of newErrors.slice(0, 6)) blockers.push(`${f.status === 'worsened' ? 'Worsened' : 'New'} error ${f.rule} at ${f.path}:${f.line}`);
  if (newErrors.length > 6) blockers.push(`...and ${newErrors.length - 6} more new errors`);
  const regressed = review.issueFixes.filter((i) => i.evidence.status === 'regressed');
  for (const r of regressed.slice(0, 4)) blockers.push(`Issue #${r.issue} regressed: ${r.title}`);
  const newWarnings = review.findings.filter((f) => !f.suppressed && (f.status === 'new' || f.status === 'worsened') && f.severity === 'warn').length;
  if (newWarnings) notes.push(`${newWarnings} new warning${newWarnings === 1 ? '' : 's'}`);
  for (const n of review.insights.manifestNotes) notes.push(n);
  if (review.insights.testsChanged.length === 0 && review.counts.new + review.counts.fixed > 0) notes.push('no test files changed');
  return { ready: blockers.length === 0, blockers: blockers.slice(0, 10), notes: notes.slice(0, 8) };
}

async function prsWithReview(vfs: Vfs, store: IdeStore, repo: IdeRepoRecord): Promise<IdePullRequest[]> {
  const rv = await import('../engine/review');
  const board = await issueBoard(vfs, repo);
  const out: IdePullRequest[] = [];
  for (const pr of [...repo.prs].reverse()) {
    const copy: IdePullRequest = { ...pr };
    const linked = [...new Set([...rv.parseMentionLinks(`${pr.title}\n${pr.body}`)])].sort((a, b) => a - b);
    if (linked.length) copy.linkedIssues = linked;
    if (repo.branches[pr.base] && repo.branches[pr.head]) {
      try {
        copy.review = await buildReviewResult(vfs, store, repo, 'pr', { prNumber: pr.number, evidence: board });
        copy.mergeGate = mergeGateFor(copy.review);
      } catch {
        /* keep the PR usable if its branches disappeared */
      }
    }
    out.push(copy);
  }
  return out;
}

async function attachIssuesMeta(vfs: Vfs, store: IdeStore, res: IdeResult, repo: IdeRepoRecord): Promise<IdeResult> {
  res.issues = await issuesWithEvidence(vfs, store, repo);
  return res;
}

async function attachPrsMeta(vfs: Vfs, store: IdeStore, res: IdeResult, repo: IdeRepoRecord): Promise<IdeResult> {
  res.prs = await prsWithReview(vfs, store, repo);
  return res;
}

async function handleReview(vfs: Vfs, store: IdeStore, req: Extract<IdeRequest, { type: 'review' }>): Promise<IdeResult> {
  const repo = needRepo(store, req.repoId);
  const review = await buildReviewResult(vfs, store, repo, req.scope, req);
  const hist = repo.reviewHistory ?? (repo.reviewHistory = []);
  hist.push({
    at: now(),
    scope: req.scope,
    label: review.label,
    new: review.counts.new,
    fixed: review.counts.fixed,
    still: review.counts.still,
    errors: review.counts.errors,
    warnings: review.counts.warnings,
    worsened: review.counts.worsened,
    riskScore: review.risk.score,
    grade: review.risk.grade,
  });
  if (hist.length > 30) hist.splice(0, hist.length - 30);
  repo.updatedAt = now();
  await saveStore(vfs, store, repo);
  review.history = [...hist];
  return { ok: true, review };
}

async function handleSuppress(vfs: Vfs, store: IdeStore, req: Extract<IdeRequest, { type: 'suppressFinding' }>): Promise<IdeResult> {
  const repo = needRepo(store, req.repoId);
  const reason = (req.reason ?? '').trim().slice(0, 200) || 'Suppressed in the IDE';
  if (!repo.suppressions.some((x) => x.fingerprint === req.fingerprint)) {
    repo.suppressions.push({ fingerprint: req.fingerprint, rule: req.rule, path: req.path, reason, at: now() });
  }
  repo.updatedAt = now();
  await saveStore(vfs, store, repo);
  return resultFor(vfs, store, repo.id, `Suppressed ${req.rule} in ${req.path}.`);
}

async function handleUnsuppress(vfs: Vfs, store: IdeStore, req: Extract<IdeRequest, { type: 'unsuppressFinding' }>): Promise<IdeResult> {
  const repo = needRepo(store, req.repoId);
  const before = repo.suppressions.length;
  repo.suppressions = repo.suppressions.filter((x) => x.fingerprint !== req.fingerprint);
  if (repo.suppressions.length === before) fail('That suppression was not found.');
  repo.updatedAt = now();
  await saveStore(vfs, store, repo);
  return resultFor(vfs, store, repo.id, 'Finding unsuppressed.');
}

// ------------------------------------------------------------------ checks

async function runRepoChecks(vfs: Vfs, repo: IdeRepoRecord): Promise<{ conclusion: IdeWorkflowRun['conclusion']; results: IdeWorkflowResult[] }> {
  const files = repoFiles(vfs, repo);
  const results: IdeWorkflowResult[] = [];
  const rootReadme = files.find((f) => !f.rel.includes('/') && /^readme(\.(md|txt|markdown))?$/i.test(f.node.name));
  results.push(
    rootReadme
      ? { name: 'README present', status: 'pass', detail: rootReadme.rel }
      : { name: 'README present', status: 'warn', detail: 'No README file at the repository root.' },
  );
  let mergeHits = 0;
  let secretHits = 0;
  let todos = 0;
  let large = 0;
  let scanned = 0;
  const secretRe = /(password|passwd|pwd|secret|api[_-]?key|token)\s*[:=]\s*["'][^"'\s]{6,}["']/i;
  for (const f of files) {
    if (f.node.size > 5 * 1024 * 1024) {
      large++;
      continue;
    }
    if (scanned >= CHECK_MAX_FILES || f.node.size > CHECK_FILE_LIMIT || !textLike(f.node, f.rel)) continue;
    let text: string;
    try {
      text = (await readTextPrefix(vfs, f.node, CHECK_FILE_LIMIT)).text;
    } catch {
      continue;
    }
    scanned++;
    for (const line of splitTextLines(text)) {
      if (/^(<{7}|={7}|>{7})(\s|$)/.test(line)) mergeHits++;
      if (secretRe.test(line)) secretHits++;
      if (/\b(TODO|FIXME|HACK)\b/.test(line)) todos++;
    }
  }
  results.push(
    mergeHits
      ? { name: 'No merge conflict markers', status: 'fail', detail: `${mergeHits} marker line${mergeHits === 1 ? '' : 's'} found.` }
      : { name: 'No merge conflict markers', status: 'pass', detail: 'None found.' },
  );
  results.push(
    secretHits
      ? { name: 'No obvious secrets', status: 'fail', detail: `${secretHits} possible secret line${secretHits === 1 ? '' : 's'} found.` }
      : { name: 'No obvious secrets', status: 'pass', detail: 'No password/key assignments found.' },
  );
  results.push({
    name: 'TODO markers',
    status: todos > 0 ? 'warn' : 'pass',
    detail: todos > 0 ? `${todos} TODO/FIXME/HACK marker${todos === 1 ? '' : 's'}.` : 'None found.',
  });
  results.push({
    name: 'Large files',
    status: large > 0 ? 'warn' : 'pass',
    detail: large > 0 ? `${large} file${large === 1 ? '' : 's'} over 5 MB.` : 'No files over 5 MB.',
  });
  results.push({ name: 'Files scanned', status: 'pass', detail: `${scanned} text file${scanned === 1 ? '' : 's'} checked.` });
  const conclusion: IdeWorkflowRun['conclusion'] = results.some((r) => r.status === 'fail') ? 'failure' : results.some((r) => r.status === 'warn') ? 'warning' : 'success';
  return { conclusion, results };
}

function relInRepo(vfs: Vfs, repo: IdeRepoRecord, id: string): string {
  const full = vfs.tree.pathOf(id);
  const root = repoRoot(repo);
  return full === root ? '' : full.startsWith(`${root}/`) ? full.slice(root.length + 1) : full;
}

function uniquePlannedName(
  vfs: Vfs,
  parentId: string,
  wanted: string,
  isDir: boolean,
  planned: Map<string, Set<string>>,
): string {
  let set = planned.get(parentId);
  if (!set) {
    set = new Set<string>();
    planned.set(parentId, set);
  }
  const taken = (n: string): boolean => !!vfs.tree.childByName(parentId, n) || set.has(key(n));
  let name = wanted;
  if (taken(name)) {
    const dot = isDir ? -1 : wanted.lastIndexOf('.');
    const base = dot > 0 ? wanted.slice(0, dot) : wanted;
    const ext = dot > 0 ? wanted.slice(dot) : '';
    let found = false;
    for (let n = 1; n < 100000; n++) {
      const candidate = n === 1 ? `${base} copy${ext}` : `${base} copy ${n}${ext}`;
      if (!taken(candidate)) {
        name = candidate;
        found = true;
        break;
      }
    }
    if (!found) fail(`Could not find a free name for '${wanted}'.`);
  }
  set.add(key(name));
  return name;
}

function planCopyTree(
  vfs: Vfs,
  source: Inode,
  targetParentId: string,
  targetName: string | null,
  ops: Op[],
  planned: Map<string, Set<string>>,
  ts: number,
): { id: string; name: string } {
  const isDir = source.type === 'dir';
  const name = targetName === null ? uniquePlannedName(vfs, targetParentId, source.name, isDir, planned) : targetName;
  const id = vfs.newId();
  if (!isDir) {
    const node: Inode = {
      id,
      parentId: targetParentId,
      name,
      type: 'file',
      size: source.size,
      mime: source.mime,
      createdAt: ts,
      modifiedAt: ts,
      compressed: source.compressed,
    };
    if (source.blobId !== undefined) node.blobId = source.blobId;
    ops.push({ op: 'put', node });
    return { id, name };
  }
  ops.push({
    op: 'put',
    node: { id, parentId: targetParentId, name, type: 'dir', size: 0, mime: '', createdAt: ts, modifiedAt: ts, compressed: false },
  });
  const names = new Set<string>();
  planned.set(id, names);
  for (const child of vfs.tree.children(source.id)) names.add(key(child.name));
  for (const child of vfs.tree.children(source.id)) planCopyTree(vfs, child, id, child.name, ops, planned, ts);
  return { id, name };
}

async function copyRelPaths(
  vfs: Vfs,
  store: IdeStore,
  repo: IdeRepoRecord,
  sourceRepo: IdeRepoRecord,
  relsRaw: string[],
  toDirRaw: string,
): Promise<IdeResult> {
  const toDir = cleanRel(toDirRaw);
  assertHomeReserved(repo, toDir);
  const targetParent = vfs.tree.lookup(fullRepoPath(repo, toDir));
  if (!targetParent) fail(`No folder called '${toDir || '/'}'.`);
  if (targetParent.type !== 'dir') fail(`'${toDir}' is a file, not a folder.`);
  const seen = new Set<string>();
  const roots: Array<{ source: Inode; rel: string }> = [];
  for (const raw of relsRaw) {
    const rel = cleanRel(raw);
    if (!rel) fail('The repository root cannot be copied here.');
    if (seen.has(rel)) continue;
    seen.add(rel);
    assertHomeReserved(sourceRepo, rel);
    const source = vfs.tree.lookup(fullRepoPath(sourceRepo, rel));
    if (!source) fail(`No file or folder called '${rel}'.`);
    if (source.type === 'dir' && sourceRepo.id === repo.id && (toDir === rel || toDir.startsWith(`${rel}/`))) {
      fail("A folder can't be copied into itself.");
    }
    roots.push({ source, rel });
  }
  if (!roots.length) fail('Choose something to copy.');
  const ts = now();
  const ops: Op[] = [];
  const planned = new Map<string, Set<string>>();
  const plans = roots.map(({ source, rel }) => {
    const r = planCopyTree(vfs, source, targetParent.id, null, ops, planned, ts);
    return { sourceId: source.id, targetParentId: targetParent.id, rel, id: r.id };
  });
  await vfs.apply(ops);
  let createdIds = plans.map((pl) => pl.id);
  const relsNew = plans.map((pl) => relInRepo(vfs, repo, pl.id));
  const targets = plans.map((pl) => ({ sourceId: pl.sourceId, targetParentId: pl.targetParentId }));
  pushUndo(repo.id, {
    label: plans.length === 1 ? `Copy '${plans[0]!.rel}'` : `Copy ${plans.length} items`,
    undo: async () => {
      const rootsNow = createdIds.map((id) => vfs.tree.get(id)).filter((n): n is Inode => !!n);
      if (rootsNow.length) await vfs.apply(rootsNow.flatMap((r) => vfs.deleteOps(r)));
    },
    redo: async () => {
      const ts2 = now();
      const ops2: Op[] = [];
      const planned2 = new Map<string, Set<string>>();
      const ids: string[] = [];
      for (const t of targets) {
        const src = vfs.tree.get(t.sourceId);
        if (!src) fail('The copied source no longer exists.');
        const dest = vfs.tree.get(t.targetParentId);
        if (!dest || dest.type !== 'dir') fail('The destination folder no longer exists.');
        const r = planCopyTree(vfs, src, dest.id, null, ops2, planned2, ts2);
        ids.push(r.id);
      }
      await vfs.apply(ops2);
      createdIds = ids;
    },
  });
  repo.updatedAt = ts;
  await saveStore(vfs, store, repo);
  await vfs.flush().catch(() => undefined);
  let notice: string;
  if (plans.length === 1) {
    const p0 = plans[0]!;
    const dest = relsNew[0]!;
    notice =
      sourceRepo.id === repo.id
        ? `Copied '${p0.rel}' to '${dest}'.`
        : `Copied '${sourceRepo.name}/${p0.rel}' to '${repo.name}/${dest}'.`;
  } else {
    notice = `Copied ${plans.length} items to '${toDir || '/'}'.`;
  }
  const res = await resultFor(vfs, store, repo.id, notice);
  if (relsNew[0] !== undefined) res.path = relsNew[0];
  res.paths = relsNew;
  return res;
}

async function handleCopyPath(vfs: Vfs, store: IdeStore, req: Extract<IdeRequest, { type: 'copyPath' }>): Promise<IdeResult> {
  const repo = needRepo(store, req.repoId);
  const sourceRepo = req.fromRepoId ? needRepo(store, req.fromRepoId) : repo;
  return copyRelPaths(vfs, store, repo, sourceRepo, [req.path], req.toDir);
}

async function handleCopyItems(vfs: Vfs, store: IdeStore, req: Extract<IdeRequest, { type: 'copyItems' }>): Promise<IdeResult> {
  const repo = needRepo(store, req.repoId);
  const sourceRepo = req.fromRepoId ? needRepo(store, req.fromRepoId) : repo;
  return copyRelPaths(vfs, store, repo, sourceRepo, req.paths, req.toDir);
}

async function moveRelPaths(
  vfs: Vfs,
  store: IdeStore,
  repo: IdeRepoRecord,
  relsRaw: string[],
  toDirRaw: string,
): Promise<IdeResult> {
  const toDir = cleanRel(toDirRaw);
  assertHomeReserved(repo, toDir);
  const targetParent = vfs.tree.lookup(fullRepoPath(repo, toDir));
  if (!targetParent) fail(`No folder called '${toDir || '/'}'.`);
  if (targetParent.type !== 'dir') fail(`'${toDir}' is a file, not a folder.`);
  const seen = new Set<string>();
  const moved: Array<{ node: Inode; rel: string; parentId: string; name: string }> = [];
  const skipped: string[] = [];
  const targetNames = new Set<string>();
  for (const raw of relsRaw) {
    const rel = cleanRel(raw);
    if (!rel) fail('The repository root cannot be moved.');
    if (seen.has(rel)) continue;
    seen.add(rel);
    assertHomeReserved(repo, rel);
    const node = vfs.tree.lookup(fullRepoPath(repo, rel));
    if (!node) fail(`No file or folder called '${rel}'.`);
    if (node.type === 'dir' && (toDir === rel || toDir.startsWith(`${rel}/`))) {
      fail("A folder can't be moved into itself.");
    }
    if (node.parentId === targetParent.id) {
      skipped.push(rel);
      continue;
    }
    const existing = vfs.tree.childByName(targetParent.id, node.name);
    if (existing && existing.id !== node.id) {
      fail(`A file or folder called '${node.name}' already exists in '${toDir || '/'}'.`);
    }
    if (targetNames.has(key(node.name))) fail(`Two items called '${node.name}' would collide in '${toDir || '/'}'.`);
    targetNames.add(key(node.name));
    moved.push({ node, rel, parentId: node.parentId!, name: node.name });
  }
  if (!moved.length) {
    const first = cleanRel(relsRaw[0] ?? '');
    const msg = seen.size === 1 ? `'${first}' is already in '${toDir || '/'}'.` : 'Nothing to move: those items are already there.';
    const res = await resultFor(vfs, store, repo.id, msg);
    res.path = first;
    res.paths = [first];
    return res;
  }
  const ts = now();
  await vfs.apply(moved.map((m) => ({ op: 'put' as const, node: { ...m.node, parentId: targetParent.id, modifiedAt: ts } })));
  const newRels = moved.map((m) => (toDir ? `${toDir}/${m.name}` : m.name));
  const targetParentId = targetParent.id;
  pushUndo(repo.id, {
    label: moved.length === 1 ? `Move '${moved[0]!.rel}'` : `Move ${moved.length} items`,
    undo: async () => {
      const ops: Op[] = [];
      for (const m of moved) {
        const cur = vfs.tree.get(m.node.id);
        if (!cur) fail('A moved item no longer exists.');
        const parent = vfs.tree.get(m.parentId);
        if (!parent || parent.type !== 'dir') fail('The original folder no longer exists.');
        const existing = vfs.tree.childByName(parent.id, m.name);
        if (existing && existing.id !== cur.id) fail(`'${m.name}' already exists in the original folder.`);
        ops.push({ op: 'put', node: { ...cur, parentId: m.parentId, name: m.name, modifiedAt: now() } });
      }
      await vfs.apply(ops);
    },
    redo: async () => {
      const dest = vfs.tree.get(targetParentId);
      if (!dest || dest.type !== 'dir') fail('The destination folder no longer exists.');
      const ops: Op[] = [];
      for (const m of moved) {
        const cur = vfs.tree.get(m.node.id);
        if (!cur) fail('A moved item no longer exists.');
        const existing = vfs.tree.childByName(dest.id, cur.name);
        if (existing && existing.id !== cur.id) fail(`'${cur.name}' already exists in the destination folder.`);
        ops.push({ op: 'put', node: { ...cur, parentId: dest.id, modifiedAt: now() } });
      }
      await vfs.apply(ops);
    },
  });
  repo.updatedAt = ts;
  await saveStore(vfs, store, repo);
  await vfs.flush().catch(() => undefined);
  const notice = moved.length === 1 ? `Moved '${moved[0]!.rel}' to '${newRels[0]!}'.` : `Moved ${moved.length} items to '${toDir || '/'}'.`;
  const res = await resultFor(vfs, store, repo.id, notice);
  if (newRels[0] !== undefined) res.path = newRels[0];
  res.paths = [...newRels, ...skipped];
  return res;
}

async function handleMovePath(vfs: Vfs, store: IdeStore, req: Extract<IdeRequest, { type: 'movePath' }>): Promise<IdeResult> {
  const repo = needRepo(store, req.repoId);
  return moveRelPaths(vfs, store, repo, [req.path], req.toDir);
}

async function handleMoveItems(vfs: Vfs, store: IdeStore, req: Extract<IdeRequest, { type: 'moveItems' }>): Promise<IdeResult> {
  const repo = needRepo(store, req.repoId);
  return moveRelPaths(vfs, store, repo, req.paths, req.toDir);
}

async function ensureUndoTrash(vfs: Vfs): Promise<Inode> {
  const existing = vfs.tree.lookup('/system/tmp/ide-undo');
  if (existing && existing.type === 'dir') return existing;
  return vfs.mkdirs('/system/tmp/ide-undo');
}

function uniqueTrashName(vfs: Vfs, parentId: string, planned: Set<string>): string {
  for (let i = 0; i < 100; i++) {
    const name = `d-${hexId(12)}`;
    if (!vfs.tree.childByName(parentId, name) && !planned.has(key(name))) return name;
  }
  fail('Could not allocate a temporary undo slot.');
}

async function deleteRelPaths(vfs: Vfs, store: IdeStore, repo: IdeRepoRecord, relsRaw: string[]): Promise<IdeResult> {
  const seen = new Set<string>();
  const nodes: Array<{ node: Inode; rel: string }> = [];
  for (const raw of relsRaw) {
    const rel = cleanRel(raw);
    if (!rel) fail('The repository root cannot be deleted here.');
    if (seen.has(rel)) continue;
    seen.add(rel);
    assertHomeReserved(repo, rel);
    const node = vfs.tree.lookup(fullRepoPath(repo, rel));
    if (!node) fail(`No file or folder called '${rel}'.`);
    nodes.push({ node, rel });
  }
  if (!nodes.length) fail('Choose something to delete.');
  const ts = now();
  const trash = await ensureUndoTrash(vfs);
  const originals = nodes.map(({ node }) => ({ id: node.id, parentId: node.parentId!, name: node.name }));
  const planned = new Set<string>();
  const ops: Op[] = [];
  for (const { node } of nodes) {
    const tname = uniqueTrashName(vfs, trash.id, planned);
    planned.add(key(tname));
    ops.push({ op: 'put', node: { ...node, parentId: trash.id, name: tname, modifiedAt: ts } });
  }
  await vfs.apply(ops);
  pushUndo(repo.id, {
    label: nodes.length === 1 ? `Delete '${nodes[0]!.rel}'` : `Delete ${nodes.length} items`,
    undo: async () => {
      const ops2: Op[] = [];
      for (const o of originals) {
        const cur = vfs.tree.get(o.id);
        if (!cur) fail('A deleted item no longer exists.');
        const parent = vfs.tree.get(o.parentId);
        if (!parent || parent.type !== 'dir') fail('The original folder no longer exists.');
        const existing = vfs.tree.childByName(parent.id, o.name);
        if (existing && existing.id !== cur.id) fail(`'${o.name}' already exists in the original folder.`);
        ops2.push({ op: 'put', node: { ...cur, parentId: o.parentId, name: o.name, modifiedAt: now() } });
      }
      await vfs.apply(ops2);
    },
    redo: async () => {
      const t = await ensureUndoTrash(vfs);
      const planned2 = new Set<string>();
      const ops2: Op[] = [];
      for (const o of originals) {
        const cur = vfs.tree.get(o.id);
        if (!cur) fail('A deleted item no longer exists.');
        const tname = uniqueTrashName(vfs, t.id, planned2);
        planned2.add(key(tname));
        ops2.push({ op: 'put', node: { ...cur, parentId: t.id, name: tname, modifiedAt: now() } });
      }
      await vfs.apply(ops2);
    },
  });
  repo.updatedAt = ts;
  await saveStore(vfs, store, repo);
  await vfs.flush().catch(() => undefined);
  const notice = nodes.length === 1 ? `Deleted '${nodes[0]!.rel}'.` : `Deleted ${nodes.length} items.`;
  return resultFor(vfs, store, repo.id, notice);
}

async function handleDeleteItems(vfs: Vfs, store: IdeStore, req: Extract<IdeRequest, { type: 'deleteItems' }>): Promise<IdeResult> {
  const repo = needRepo(store, req.repoId);
  return deleteRelPaths(vfs, store, repo, req.paths);
}

async function handleUndoRedo(vfs: Vfs, store: IdeStore, repoId: string, direction: 'undo' | 'redo'): Promise<IdeResult> {
  const repo = needRepo(store, repoId);
  const st = stackFor(repoId);
  const from = direction === 'undo' ? st.undo : st.redo;
  const to = direction === 'undo' ? st.redo : st.undo;
  const rec = from.pop();
  if (!rec) fail(`Nothing to ${direction}.`);
  try {
    if (direction === 'undo') await rec.undo();
    else await rec.redo();
  } catch (e) {
    from.push(rec);
    throw e;
  }
  to.push(rec);
  repo.updatedAt = now();
  await saveStore(vfs, store, repo);
  await vfs.flush().catch(() => undefined);
  return resultFor(vfs, store, repo.id, `${direction === 'undo' ? 'Undid' : 'Redid'}: ${rec.label}.`);
}

// ------------------------------------------------------------------ handlers

function cleanMessage(raw: string, what = 'commit message', max = 200): string {
  const msg = (raw ?? '').replace(/\s+/g, ' ').trim();
  if (!msg) fail(`Type a ${what}.`);
  if (msg.length > max) fail(`Keep the ${what} under ${max} characters.`);
  return msg;
}

function addComment(list: IdeIssueComment[], body: string): IdeIssueComment {
  const text = (body ?? '').trim();
  if (!text) fail('Type a comment first.');
  if (text.length > 2000) fail('Keep the comment under 2000 characters.');
  const comment: IdeIssueComment = { id: `c-${hexId(10)}`, author: 'user', body: text, at: now() };
  list.push(comment);
  return comment;
}

async function handleCreateRepo(vfs: Vfs, store: IdeStore, req: Extract<IdeRequest, { type: 'createRepo' }>): Promise<IdeResult> {
  const name = validateRepoName(req.input.name);
  if (repoLimitReached(Object.keys(store.repos).length)) {
    fail(`Repository limit reached (${MAX_REPOS} repositories). Delete a repository before creating another.`);
  }
  const id = repoIdForName(name);
  if (store.repos[id] || vfs.tree.lookup(`${REPOS_DIR}/${name}`)) {
    fail(`A repository called '${name}' already exists.`);
  }
  const desc = (req.input.description ?? '').trim().slice(0, 300);
  const visibility: IdeVisibility = req.input.visibility === 'public' ? 'public' : 'private';
  await vfs.mkdirs(`${REPOS_DIR}/${name}`);
  const createdAt = now();
  const repo = newRepoRecord(id, name, createdAt, desc, visibility);
  if (Array.isArray(req.input.topics)) {
    repo.topics = req.input.topics.map((t) => t.trim().toLowerCase()).filter((t) => /^[a-z0-9][a-z0-9-]{0,23}$/.test(t)).slice(0, 10);
  }
  store.repos[id] = repo;
  if (req.input.initReadme) {
    const dir = vfs.tree.lookup(`${REPOS_DIR}/${name}`);
    if (dir && dir.type === 'dir') {
      const body = `# ${name}\n\n${desc || 'A repository in XZvac.'}\n`;
      const blob = new Blob([body], { type: 'text/plain' });
      await vfs.writeNewFile({ dirId: dir.id, name: 'README.md', source: blob, mime: 'text/plain' });
      const after = await captureSnapshot(vfs, repo);
      const diff = diffSnapshots({}, after);
      addCommit(repo, 'main', 'Initial commit', null, diff, after);
    }
  }
  await saveStore(vfs, store, repo);
  await vfs.flush().catch(() => undefined);
  return resultFor(vfs, store, id, `Created repository '${name}'.`);
}

async function handleUpdateRepo(vfs: Vfs, store: IdeStore, req: Extract<IdeRequest, { type: 'updateRepo' }>): Promise<IdeResult> {
  const repo = needRepo(store, req.repoId);
  let targetId = repo.id;
  const patch = req.patch;
  if (typeof patch.name === 'string') {
    const newName = validateRepoName(patch.name);
    if (newName !== repo.name) {
      if (repo.id === HOME_REPO_ID) fail("The default 'home' repository cannot be renamed.");
      const newId = repoIdForName(newName);
      if (store.repos[newId] && newId !== repo.id) fail(`A repository called '${newName}' already exists.`);
      if (vfs.tree.lookup(`${REPOS_DIR}/${newName}`)) fail(`A folder called 'repos/${newName}' already exists.`);
      const rootNode = vfs.tree.lookup(repoRoot(repo));
      if (!rootNode) fail(`The folder for '${repo.name}' is missing.`);
      await vfs.apply([{ op: 'put', node: { ...rootNode, name: newName, modifiedAt: now() } }]);
      if (newId !== repo.id) {
        delete store.repos[repo.id];
        repo.id = newId;
        store.repos[newId] = repo;
      }
      repo.name = newName;
      targetId = newId;
    }
  }
  if (typeof patch.description === 'string') repo.description = patch.description.trim().slice(0, 300);
  if (patch.visibility === 'public' || patch.visibility === 'private') repo.visibility = patch.visibility;
  if (Array.isArray(patch.topics)) {
    repo.topics = patch.topics.map((t) => t.trim().toLowerCase()).filter((t) => /^[a-z0-9][a-z0-9-]{0,23}$/.test(t)).slice(0, 10);
  }
  if (typeof patch.website === 'string') repo.website = patch.website.trim().slice(0, 200);
  if (typeof patch.starred === 'boolean') repo.starred = patch.starred;
  repo.updatedAt = now();
  await saveStore(vfs, store, repo);
  return resultFor(vfs, store, targetId, 'Repository settings updated.');
}

async function handleDeleteRepo(vfs: Vfs, store: IdeStore, req: Extract<IdeRequest, { type: 'deleteRepo' }>): Promise<IdeResult> {
  const repo = needRepo(store, req.repoId);
  if (repo.id === HOME_REPO_ID) fail("The default 'home' repository cannot be deleted. Delete its files instead.");
  const node = vfs.tree.lookup(repoRoot(repo));
  if (node) await vfs.apply(vfs.deleteOps(node));
  delete store.repos[repo.id];
  undoStacks.delete(repo.id);
  clearReviewCaches(repo.id);
  await saveStore(vfs, store, repo);
  await vfs.flush().catch(() => undefined);
  return resultFor(vfs, store, undefined, `Deleted repository '${repo.name}'.`);
}

async function handleDuplicateRepo(vfs: Vfs, store: IdeStore, req: Extract<IdeRequest, { type: 'duplicateRepo' }>): Promise<IdeResult> {
  const source = needRepo(store, req.repoId);
  const name = validateRepoName(req.name);
  if (repoLimitReached(Object.keys(store.repos).length)) {
    fail(`Repository limit reached (${MAX_REPOS} repositories). Delete a repository before creating another.`);
  }
  const id = repoIdForName(name);
  if (store.repos[id] || vfs.tree.lookup(`${REPOS_DIR}/${name}`)) fail(`A repository called '${name}' already exists.`);
  await vfs.mkdirs(`${REPOS_DIR}/${name}`);
  const dirs = new Map<string, string>(); // rel -> inode id
  const targetRoot = vfs.tree.lookup(`${REPOS_DIR}/${name}`)!;
  for (const { node, rel } of repoFiles(vfs, source)) {
    const parts = rel.split('/');
    const file = parts.pop()!;
    let parentId = targetRoot.id;
    let prefix = '';
    for (const part of parts) {
      prefix = prefix ? `${prefix}/${part}` : part;
      let dirId = dirs.get(prefix);
      if (!dirId) {
        const created = await vfs.mkdirs(`${REPOS_DIR}/${name}/${prefix}`);
        dirId = created.id;
        dirs.set(prefix, dirId);
      }
      parentId = dirId;
    }
    const blob = new Blob([(await vfs.readBytes(node)) as unknown as BlobPart], { type: node.mime || 'application/octet-stream' });
    await vfs.writeNewFile({ dirId: parentId, name: file, source: blob, mime: node.mime || 'application/octet-stream' });
  }
  const copy = cloneJson(source);
  copy.id = id;
  copy.name = name;
  copy.createdAt = now();
  copy.updatedAt = copy.createdAt;
  copy.starred = false;
  delete copy.index;
  store.repos[id] = copy;
  await saveStore(vfs, store, copy);
  await vfs.flush().catch(() => undefined);
  return resultFor(vfs, store, id, `Duplicated '${source.name}' as '${name}'.`);
}

async function handleMkdir(vfs: Vfs, store: IdeStore, req: Extract<IdeRequest, { type: 'mkdir' }>): Promise<IdeResult> {
  const repo = needRepo(store, req.repoId);
  const dir = cleanRel(req.dir);
  assertHomeReserved(repo, dir);
  const name = validateNewName(req.name, 'folder');
  if (!dir && repo.id === HOME_REPO_ID && name.toLowerCase() === 'repos') fail("The name 'repos' is managed by the IDE.");
  const parentPath = fullRepoPath(repo, dir);
  const parent = vfs.tree.lookup(parentPath);
  if (!parent) fail(`No folder called '${dir || '/'}'.`);
  if (parent.type !== 'dir') fail(`'${dir}' is a file, not a folder.`);
  if (vfs.tree.childByName(parent.id, name)) fail(`A file or folder called '${name}' already exists here.`);
  const ts = now();
  const id = vfs.newId();
  await vfs.apply([
    { op: 'put', node: { id, parentId: parent.id, name, type: 'dir', size: 0, mime: '', createdAt: ts, modifiedAt: ts, compressed: false } },
  ]);
  const parentId = parent.id;
  let createdId = id;
  pushUndo(repo.id, {
    label: `Create folder '${dir ? `${dir}/` : ''}${name}'`,
    undo: async () => {
      const cur = vfs.tree.get(createdId);
      if (cur) await vfs.apply(vfs.deleteOps(cur));
    },
    redo: async () => {
      const pnode = vfs.tree.get(parentId);
      if (!pnode || pnode.type !== 'dir') fail('The parent folder no longer exists.');
      if (vfs.tree.childByName(parentId, name)) fail(`A file or folder called '${name}' already exists here.`);
      const nid = vfs.newId();
      const t = now();
      await vfs.apply([
        { op: 'put', node: { id: nid, parentId, name, type: 'dir', size: 0, mime: '', createdAt: t, modifiedAt: t, compressed: false } },
      ]);
      createdId = nid;
    },
  });
  repo.updatedAt = ts;
  await saveStore(vfs, store, repo);
  return resultFor(vfs, store, repo.id, `Created folder '${dir ? `${dir}/` : ''}${name}'.`);
}

async function handleRenamePath(vfs: Vfs, store: IdeStore, req: Extract<IdeRequest, { type: 'renamePath' }>): Promise<IdeResult> {
  const repo = needRepo(store, req.repoId);
  const rel = cleanRel(req.path);
  if (!rel) fail('The repository root cannot be renamed here.');
  assertHomeReserved(repo, rel);
  const node = vfs.tree.lookup(fullRepoPath(repo, rel));
  if (!node) fail(`No file or folder called '${rel}'.`);
  const newName = validateNewName(req.newName, node.type === 'dir' ? 'folder' : 'file');
  const parentPath = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
  if (!parentPath && repo.id === HOME_REPO_ID && newName.toLowerCase() === 'repos') fail("The name 'repos' is managed by the IDE.");
  if (newName === node.name) return resultFor(vfs, store, repo.id, 'Nothing to rename.');
  const parent = vfs.tree.lookup(fullRepoPath(repo, parentPath));
  if (parent && vfs.tree.childByName(parent.id, newName)) fail(`A file or folder called '${newName}' already exists here.`);
  const oldName = node.name;
  const nodeId = node.id;
  const ts = now();
  await vfs.apply([{ op: 'put', node: { ...node, name: newName, modifiedAt: ts } }]);
  const renameTo = async (name: string): Promise<void> => {
    const cur = vfs.tree.get(nodeId);
    if (!cur) fail(`No file or folder called '${rel}'.`);
    const p = cur.parentId ? vfs.tree.get(cur.parentId) : undefined;
    if (p) {
      const existing = vfs.tree.childByName(p.id, name);
      if (existing && existing.id !== cur.id) fail(`A file or folder called '${name}' already exists here.`);
    }
    await vfs.apply([{ op: 'put', node: { ...cur, name, modifiedAt: now() } }]);
  };
  pushUndo(repo.id, {
    label: `Rename '${rel}'`,
    undo: async () => renameTo(oldName),
    redo: async () => renameTo(newName),
  });
  repo.updatedAt = ts;
  await saveStore(vfs, store, repo);
  const newRel = parentPath ? `${parentPath}/${newName}` : newName;
  return resultFor(vfs, store, repo.id, `Renamed '${rel}' to '${newRel}'.`);
}

async function handleDeletePath(vfs: Vfs, store: IdeStore, req: Extract<IdeRequest, { type: 'deletePath' }>): Promise<IdeResult> {
  const repo = needRepo(store, req.repoId);
  return deleteRelPaths(vfs, store, repo, [req.path]);
}

async function handleMeta(vfs: Vfs, store: IdeStore, req: Extract<IdeRequest, { type: 'meta' }>): Promise<IdeResult> {
  const repo = needRepo(store, req.repoId);
  const res: IdeResult = { ok: true };
  if (req.section === 'issues') return await attachIssuesMeta(vfs, store, res, repo);
  if (req.section === 'prs') return await attachPrsMeta(vfs, store, res, repo);
  return attachMeta(res, repo, req.section);
}

async function handleCommit(vfs: Vfs, store: IdeStore, req: Extract<IdeRequest, { type: 'commit' }>): Promise<IdeResult> {
  const repo = needRepo(store, req.repoId);
  const message = cleanMessage(req.message);
  ensureMain(repo);
  const branch = repo.branches[repo.currentBranch]!;
  const before = branch.snapshot ?? {};
  const after = await captureSnapshot(vfs, repo);
  const diff = diffSnapshots(before, after);
  if (!diff.changes.length) fail('Nothing to commit: the working tree is clean.');
  const commit = addCommit(repo, branch.name, message, branch.head, diff, after);
  await saveStore(vfs, store, repo);
  return attachMeta(await resultFor(vfs, store, repo.id, `Committed ${commit.id} to ${branch.name}: ${message} (${diff.files} file${diff.files === 1 ? '' : 's'}, +${diff.added} -${diff.removed}).`), repo, 'commits');
}

async function handleCommitDetail(vfs: Vfs, store: IdeStore, req: Extract<IdeRequest, { type: 'commitDetail' }>): Promise<IdeResult> {
  const repo = needRepo(store, req.repoId);
  const record = repo.commits.find((c) => c.id === req.commitId);
  if (!record) fail(`No commit called '${req.commitId}'.`);
  const detail: IdeCommitDetail = { commit: stripCommit(record), diffs: record.diffs };
  const result = await resultFor(vfs, store, repo.id);
  result.commitDetail = detail;
  result.review = await buildReviewResult(vfs, store, repo, 'commit', { commitId: record.id });
  return result;
}

async function handleBranchCreate(vfs: Vfs, store: IdeStore, req: Extract<IdeRequest, { type: 'branchCreate' }>): Promise<IdeResult> {
  const repo = needRepo(store, req.repoId);
  const name = validateBranchName(req.name);
  if (repo.branches[name]) fail(`A branch called '${name}' already exists.`);
  const current = repo.branches[repo.currentBranch]!;
  repo.branches[name] = { name, createdAt: now(), head: current.head, snapshot: cloneJson(current.snapshot ?? {}) };
  repo.currentBranch = name;
  repo.updatedAt = now();
  await saveStore(vfs, store, repo);
  return resultFor(vfs, store, repo.id, `Created branch '${name}' from '${current.name}' and switched to it.`);
}

async function handleBranchSwitch(vfs: Vfs, store: IdeStore, req: Extract<IdeRequest, { type: 'branchSwitch' }>): Promise<IdeResult> {
  const repo = needRepo(store, req.repoId);
  if (!repo.branches[req.name]) fail(`No branch called '${req.name}'.`);
  if (repo.currentBranch === req.name) return resultFor(vfs, store, repo.id, `Already on branch '${req.name}'.`);
  repo.currentBranch = req.name;
  repo.updatedAt = now();
  await saveStore(vfs, store, repo);
  return resultFor(vfs, store, repo.id, `Switched to branch '${req.name}'. Working files are shared between branches in this local IDE.`);
}

async function handleIssueCreate(vfs: Vfs, store: IdeStore, req: Extract<IdeRequest, { type: 'issueCreate' }>): Promise<IdeResult> {
  const repo = needRepo(store, req.repoId);
  const title = cleanMessage(req.title, 'issue title', 160);
  const labels = (req.labels ?? []).filter((l) => ALLOWED_LABELS.includes(l)).slice(0, ALLOWED_LABELS.length);
  const t = now();
  const issue: IdeIssue = {
    number: repo.nextIssue++,
    title,
    body: (req.body ?? '').trim().slice(0, 5000),
    state: 'open',
    labels,
    author: 'user',
    createdAt: t,
    updatedAt: t,
    comments: [],
  };
  if (req.origin) {
    issue.origin = {
      fingerprint: String(req.origin.fingerprint).slice(0, 80),
      rule: String(req.origin.rule).slice(0, 60),
      path: String(req.origin.path).slice(0, 300),
      line: Math.max(1, Number(req.origin.line) || 1),
    };
  }
  repo.issues.push(issue);
  repo.updatedAt = t;
  await saveStore(vfs, store, repo);
  return await attachIssuesMeta(vfs, store, await resultFor(vfs, store, repo.id, `Opened issue #${issue.number}: ${title}`), repo);
}

async function handleIssueComment(vfs: Vfs, store: IdeStore, req: Extract<IdeRequest, { type: 'issueComment' }>): Promise<IdeResult> {
  const repo = needRepo(store, req.repoId);
  const issue = repo.issues.find((i) => i.number === req.number);
  if (!issue) fail(`No issue #${req.number}.`);
  addComment(issue.comments, req.body);
  issue.updatedAt = now();
  repo.updatedAt = issue.updatedAt;
  await saveStore(vfs, store, repo);
  return await attachIssuesMeta(vfs, store, await resultFor(vfs, store, repo.id, `Commented on issue #${issue.number}.`), repo);
}

async function handleIssueState(vfs: Vfs, store: IdeStore, req: Extract<IdeRequest, { type: 'issueState' }>): Promise<IdeResult> {
  const repo = needRepo(store, req.repoId);
  const issue = repo.issues.find((i) => i.number === req.number);
  if (!issue) fail(`No issue #${req.number}.`);
  issue.state = req.state;
  issue.updatedAt = now();
  repo.updatedAt = issue.updatedAt;
  await saveStore(vfs, store, repo);
  return await attachIssuesMeta(vfs, store, await resultFor(vfs, store, repo.id, `${req.state === 'closed' ? 'Closed' : 'Reopened'} issue #${issue.number}.`), repo);
}

async function handlePrCreate(vfs: Vfs, store: IdeStore, req: Extract<IdeRequest, { type: 'prCreate' }>): Promise<IdeResult> {
  const repo = needRepo(store, req.repoId);
  const title = cleanMessage(req.title, 'pull request title', 160);
  const base = repo.branches[req.base];
  const head = repo.branches[req.head];
  if (!base) fail(`No branch called '${req.base}'.`);
  if (!head) fail(`No branch called '${req.head}'.`);
  if (req.base === req.head) fail('Choose two different branches for a pull request.');
  if (head.head === base.head) fail(`No commits between '${base.name}' and '${head.name}'. Commit to '${head.name}' first.`);
  const diff = diffSnapshots(base.snapshot ?? {}, head.snapshot ?? {});
  if (!diff.changes.length) fail(`No changes to compare between '${base.name}' and '${head.name}'.`);
  const t = now();
  const pr: IdePullRequest = {
    number: repo.nextPr++,
    title,
    body: (req.body ?? '').trim().slice(0, 5000),
    state: 'open',
    head: head.name,
    base: base.name,
    author: 'user',
    createdAt: t,
    updatedAt: t,
    comments: [],
    files: diff.files,
    added: diff.added,
    removed: diff.removed,
    changes: diff.changes,
  };
  repo.prs.push(pr);
  repo.updatedAt = t;
  await saveStore(vfs, store, repo);
  return await attachPrsMeta(vfs, store, await resultFor(vfs, store, repo.id, `Opened pull request #${pr.number}: ${title}`), repo);
}

async function handlePrComment(vfs: Vfs, store: IdeStore, req: Extract<IdeRequest, { type: 'prComment' }>): Promise<IdeResult> {
  const repo = needRepo(store, req.repoId);
  const pr = repo.prs.find((p) => p.number === req.number);
  if (!pr) fail(`No pull request #${req.number}.`);
  addComment(pr.comments, req.body);
  pr.updatedAt = now();
  repo.updatedAt = pr.updatedAt;
  await saveStore(vfs, store, repo);
  return await attachPrsMeta(vfs, store, await resultFor(vfs, store, repo.id, `Commented on pull request #${pr.number}.`), repo);
}

async function handlePrAction(vfs: Vfs, store: IdeStore, req: Extract<IdeRequest, { type: 'prAction' }>): Promise<IdeResult> {
  const repo = needRepo(store, req.repoId);
  const pr = repo.prs.find((p) => p.number === req.number);
  if (!pr) fail(`No pull request #${req.number}.`);
  const t = now();
  if (req.action === 'merge') {
    if (pr.state !== 'open') fail(`Pull request #${pr.number} is not open.`);
    const base = repo.branches[pr.base];
    const head = repo.branches[pr.head];
    if (!base) fail(`The base branch '${pr.base}' no longer exists.`);
    if (!head) fail(`The head branch '${pr.head}' no longer exists.`);
    const mergeReview = await buildReviewResult(vfs, store, repo, 'pr', { prNumber: pr.number });
    const gate = mergeGateFor(mergeReview);
    if (!gate.ready) fail(`Pull request #${pr.number} cannot be merged: ${gate.blockers.join('; ')}.`);
    const diff = diffSnapshots(base.snapshot ?? {}, head.snapshot ?? {});
    const message = `Merge pull request #${pr.number} from ${pr.head} into ${pr.base}`;
    addCommit(repo, base.name, message, base.head, diff, cloneJson(head.snapshot ?? {}));
    pr.state = 'merged';
    pr.mergedAt = t;
    pr.updatedAt = t;
    pr.files = diff.files;
    pr.added = diff.added;
    pr.removed = diff.removed;
    pr.changes = diff.changes;
    repo.updatedAt = t;
    await saveStore(vfs, store, repo);
    return await attachPrsMeta(vfs, store, await resultFor(vfs, store, repo.id, `Merged pull request #${pr.number} into '${pr.base}'.`), repo);
  }
  if (req.action === 'close') {
    if (pr.state !== 'open') fail(`Pull request #${pr.number} is not open.`);
    pr.state = 'closed';
    pr.updatedAt = t;
    repo.updatedAt = t;
    await saveStore(vfs, store, repo);
    return await attachPrsMeta(vfs, store, await resultFor(vfs, store, repo.id, `Closed pull request #${pr.number}.`), repo);
  }
  if (pr.state !== 'closed') fail(`Pull request #${pr.number} is not closed.`);
  pr.state = 'open';
  pr.updatedAt = t;
  repo.updatedAt = t;
  await saveStore(vfs, store, repo);
  return await attachPrsMeta(vfs, store, await resultFor(vfs, store, repo.id, `Reopened pull request #${pr.number}.`), repo);
}

async function handleReleaseCreate(vfs: Vfs, store: IdeStore, req: Extract<IdeRequest, { type: 'releaseCreate' }>): Promise<IdeResult> {
  const repo = needRepo(store, req.repoId);
  const tag = (req.tag ?? '').trim();
  if (!tag) fail('Type a tag for the release.');
  if (tag.length > 40 || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(tag)) fail("That tag can't be used. Use letters, numbers, dots, dashes or underscores.");
  if (repo.releases.some((r) => r.tag.toLowerCase() === tag.toLowerCase())) fail(`A release for tag '${tag}' already exists.`);
  const commitId = req.commitId || repo.branches[repo.currentBranch]?.head || null;
  if (commitId && !repo.commits.some((c) => c.id === commitId)) fail(`No commit called '${commitId}'.`);
  const release: IdeRelease = {
    id: `rel-${hexId(10)}`,
    tag,
    title: (req.title ?? '').trim().slice(0, 160) || tag,
    body: (req.body ?? '').trim().slice(0, 5000),
    at: now(),
    author: 'user',
    commitId,
  };
  repo.releases.push(release);
  repo.updatedAt = release.at;
  await saveStore(vfs, store, repo);
  return attachMeta(await resultFor(vfs, store, repo.id, `Published release ${tag}.`), repo, 'releases');
}

async function handleRunChecks(vfs: Vfs, store: IdeStore, req: Extract<IdeRequest, { type: 'runChecks' }>): Promise<IdeResult> {
  const repo = needRepo(store, req.repoId);
  const checks = await runRepoChecks(vfs, repo);
  const run: IdeWorkflowRun = {
    id: `run-${hexId(10)}`,
    number: repo.nextRun++,
    title: 'Checks',
    at: now(),
    conclusion: checks.conclusion,
    results: checks.results,
  };
  repo.runs.push(run);
  repo.updatedAt = run.at;
  await saveStore(vfs, store, repo);
  return attachMeta(await resultFor(vfs, store, repo.id, `Checks #${run.number} completed: ${run.conclusion}.`), repo, 'actions');
}

export async function ideAction(vfs: Vfs | null, req: IdeRequest): Promise<IdeResult> {
  if (!vfs) return { ok: false, error: 'XZvac storage is not open.' };
  try {
    const store = await loadStore(vfs);
    const dispatch = async (): Promise<IdeResult> => {
      switch (req.type) {
        case 'state':
          return { ok: true, state: stateView(vfs, store) };
        case 'tree': {
          const repo = needRepo(store, req.repoId);
          return { ok: true, tree: await treeViewWithReadme(vfs, repo), repo: repoView(vfs, repo), state: stateView(vfs, store) };
        }
        case 'repoView': {
          const repo = needRepo(store, req.repoId);
          return { ok: true, repo: repoView(vfs, store.repos[repo.id]!), state: stateView(vfs, store) };
        }
        case 'meta':
          return await handleMeta(vfs, store, req);
        case 'createRepo':
          return await handleCreateRepo(vfs, store, req);
        case 'updateRepo':
          return await handleUpdateRepo(vfs, store, req);
        case 'deleteRepo':
          return await handleDeleteRepo(vfs, store, req);
        case 'duplicateRepo':
          return await handleDuplicateRepo(vfs, store, req);
        case 'mkdir':
          return await handleMkdir(vfs, store, req);
        case 'renamePath':
          return await handleRenamePath(vfs, store, req);
        case 'deletePath':
          return await handleDeletePath(vfs, store, req);
        case 'deleteItems':
          return await handleDeleteItems(vfs, store, req);
        case 'copyPath':
          return await handleCopyPath(vfs, store, req);
        case 'copyItems':
          return await handleCopyItems(vfs, store, req);
        case 'movePath':
          return await handleMovePath(vfs, store, req);
        case 'moveItems':
          return await handleMoveItems(vfs, store, req);
        case 'undo':
          return await handleUndoRedo(vfs, store, req.repoId, 'undo');
        case 'redo':
          return await handleUndoRedo(vfs, store, req.repoId, 'redo');
        case 'commit':
          return await handleCommit(vfs, store, req);
        case 'commitDetail':
          return await handleCommitDetail(vfs, store, req);
        case 'branchCreate':
          return await handleBranchCreate(vfs, store, req);
        case 'branchSwitch':
          return await handleBranchSwitch(vfs, store, req);
        case 'issueCreate':
          return await handleIssueCreate(vfs, store, req);
        case 'issueComment':
          return await handleIssueComment(vfs, store, req);
        case 'issueState':
          return await handleIssueState(vfs, store, req);
        case 'prCreate':
          return await handlePrCreate(vfs, store, req);
        case 'prComment':
          return await handlePrComment(vfs, store, req);
        case 'prAction':
          return await handlePrAction(vfs, store, req);
        case 'releaseCreate':
          return await handleReleaseCreate(vfs, store, req);
        case 'runChecks':
          return await handleRunChecks(vfs, store, req);
        case 'review':
          return await handleReview(vfs, store, req);
        case 'suppressFinding':
          return await handleSuppress(vfs, store, req);
        case 'unsuppressFinding':
          return await handleUnsuppress(vfs, store, req);
        default:
          return { ok: false, error: 'Unknown IDE request.' };
      }
    };
    const res = await dispatch();
    if (indexDirty) {
      indexDirty = false;
      try {
        await vfs.setSetting(STORE_KEY, store);
      } catch {
        /* the cached index is only an optimisation */
      }
    }
    return res;
  } catch (e) {
    indexDirty = false;
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

// Keep helper exported for tests and future UI use.
export { validateRepoName, validateBranchName, lineDiffStats, diffSnapshots };
