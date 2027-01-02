import type { BiosRequest, BiosResult, CheckResult, VerifyReport } from './verify-format';
import type { FileReport } from '../engine/types';
import type { ReviewChangeInsights, ReviewCounts, ReviewFinding } from '../engine/review';

export interface ClientInfo {
  chrome: string;
  renderer: string;
  platform: string;
  appInstalled: boolean;
  reducedMotion: boolean;
  webgpu: boolean;
}

export interface ClientPerf {
  coldMs: number | undefined;
  warmMs: number | undefined;
  longTasks: number[];
  memoryMB: number | undefined;
}

export interface MainApi {
  /** Queued text; flushed at most once per animation frame. */
  write(chunk: string): void;
  /** done < 0 clears the progress bar for the job. */
  progress(jobId: number, done: number, total: number, label: string): void;
  /** y/N question; Enter alone is No. */
  confirm(question: string): Promise<boolean>;
  /** Single-line typed answer (used by reset to require the word ERASE). */
  promptLine(question: string): Promise<string>;
  pickFiles(opts: { multiple: boolean; accept?: string }): Promise<File[]>;
  pickFolder(): Promise<ImportItem[]>;
  download(name: string, blob: File | Blob): void;
  preview(req: PreviewRequest): Promise<void>;
  edit(req: EditRequest): Promise<EditResult>;
  enterScreen(kind: ScreenKind): Promise<KeyStream>;
  setTitle(title: string): void;
  setUploads(on: boolean): void;
  /** Add (or switch to) a tool tab: notepad, media player, summariser, hex analyser or toolkit. */
  openTab(kind: ToolTabKind, request?: TabOpenRequest): Promise<TabOpenResult>;
  applySetting(key: string, value: unknown): void;
  /** Open the Context Prompt Builder drawer for a Notepad buffer / file / workspace. */
  openPrompt(req: PromptOpenRequest): Promise<void>;
  /** Copy text to the clipboard (returns false when the browser refuses). */
  copyText(text: string): Promise<boolean>;
  /** Remove XZvac's own localStorage/sessionStorage keys (media prefs, drafts, prompts). */
  clearLocalData(): void;
  /** Run the full self-check (works, fetched files, filesystem data) in the independent verify worker. */
  runVerify(deep?: boolean): Promise<VerifyReport>;
  /** Run only the standard "does everything work" checks in the verify worker. */
  runChecks(): Promise<CheckResult[]>;
  /** Run the BIOS POST / setup screens inside the verify worker. */
  runBios(req: BiosRequest): Promise<BiosResult>;
  runEval(code: string, timeoutMs: number): Promise<string>;
  applyUpdate(): Promise<boolean>;
  notify(text: string): void;
  requestPersistence(): Promise<boolean>;
  clientInfo(): Promise<ClientInfo>;
  getPerf(): Promise<ClientPerf>;
  /** Measure the memory of the whole origin from the page (workers cannot always call the API). */
  measureMemory(): Promise<number | undefined>;
  shareLink(name: string, file: File): Promise<string>;
  reload(): void;
  beep(hz?: number, ms?: number): void;
  setUnsaved(on: boolean): void;
  saveDraft(name: string, text: string): void;
  getDraft(name: string): Promise<string | null>;
  clearDraft(name: string): void;
}

export type ScreenKind = 'bios' | 'pager' | 'nano';

/** The tabs that can be added next to the command line tab. */
export type ToolTabKind = 'notepad' | 'media' | 'summariser' | 'hex' | 'toolkit';

/** Extra request when a command or the IDE opens a tool tab on a specific file. */
export interface TabOpenRequest {
  path?: string;
  offset?: number;
}

export interface TabOpenResult {
  ok: boolean;
  /** True when the tab was created; false when an existing one was brought to the front. */
  opened: boolean;
  title: string;
  error?: string;
}

export interface TabTextFile {
  path: string;
  name: string;
  size: number;
  /** Kept for compatibility: Notepad tab files are always editable now. */
  readOnly: boolean;
  /** Language id detected from the file name/extension (see src/lib/languages.ts). */
  language: string;
}

export type TabReadText =
  | { ok: true; path: string; name: string; text: string; eol: '\n' | '\r\n'; bom: boolean; readOnly: boolean; size: number; language: string }
  | { ok: false; error: string };

export type TabWriteText =
  | { ok: true; path: string; name: string; size: number }
  | { ok: false; error: string };

// ---------------------------------------------------------------- GitHub-style IDE

export type IdeVisibility = 'public' | 'private';

export interface IdeRepoSummary {
  id: string;
  name: string;
  description: string;
  visibility: IdeVisibility;
  isDefault: boolean;
  starred: boolean;
  topics: string[];
  website: string;
  branch: string;
  branchCount: number;
  fileCount: number;
  bytes: number;
  commitCount: number;
  openIssues: number;
  openPrs: number;
  runCount: number;
  releaseCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface IdeTreeNode {
  path: string;
  name: string;
  type: 'dir' | 'file';
  depth: number;
  size: number;
  modifiedAt: number;
  language?: string;
  languageLabel?: string;
}

export interface IdeLanguageStat {
  id: string;
  label: string;
  files: number;
  bytes: number;
}

export interface IdeTreeView {
  repoId: string;
  branch: string;
  nodes: IdeTreeNode[];
  totalFiles: number;
  totalBytes: number;
  languages: IdeLanguageStat[];
  readme?: { path: string; text: string; truncated: boolean };
  truncated: boolean;
}

export interface IdeCommitChange {
  path: string;
  status: 'added' | 'modified' | 'deleted';
  added: number;
  removed: number;
  truncated?: boolean;
}

export interface IdeCommitSummary {
  id: string;
  branch: string;
  message: string;
  at: number;
  author: string;
  parent: string | null;
  files: number;
  added: number;
  removed: number;
  changes: IdeCommitChange[];
}

export interface IdeCommitDiff {
  path: string;
  status: 'added' | 'modified' | 'deleted';
  added: number;
  removed: number;
  before?: string;
  after?: string;
  truncated?: boolean;
}

export interface IdeCommitDetail {
  commit: IdeCommitSummary;
  diffs: IdeCommitDiff[];
}

export interface IdeIssueComment {
  id: string;
  author: string;
  body: string;
  at: number;
}

export interface IdeIssue {
  number: number;
  title: string;
  body: string;
  state: 'open' | 'closed';
  labels: string[];
  author: string;
  createdAt: number;
  updatedAt: number;
  comments: IdeIssueComment[];
  origin?: { fingerprint: string; rule: string; path: string; line: number };
  evidence?: IdeIssueEvidence;
}

export interface IdePullRequest {
  number: number;
  title: string;
  body: string;
  state: 'open' | 'merged' | 'closed';
  head: string;
  base: string;
  author: string;
  createdAt: number;
  updatedAt: number;
  mergedAt?: number;
  comments: IdeIssueComment[];
  files: number;
  added: number;
  removed: number;
  changes: IdeCommitChange[];
  linkedIssues?: number[];
  review?: IdeReviewResult;
  mergeGate?: { ready: boolean; blockers: string[]; notes: string[] };
}

export interface IdeRelease {
  id: string;
  tag: string;
  title: string;
  body: string;
  at: number;
  author: string;
  commitId: string | null;
}

export interface IdeWorkflowResult {
  name: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
}

export interface IdeWorkflowRun {
  id: string;
  number: number;
  title: string;
  at: number;
  conclusion: 'success' | 'failure' | 'warning';
  results: IdeWorkflowResult[];
}

export interface IdeRepoView {
  repo: IdeRepoSummary;
  currentBranch: string;
  branches: Array<{ name: string; head: string | null; createdAt: number }>;
  recentCommits: IdeCommitSummary[];
  readmePath?: string;
  canUndo: boolean;
  canRedo: boolean;
  undoLabel?: string;
  redoLabel?: string;
}

export type IdeReviewScope = 'working' | 'branch' | 'file' | 'commit' | 'pr' | 'range';

export interface IdeSuppression {
  fingerprint: string;
  rule: string;
  path: string;
  reason: string;
  at: number;
}

export interface IdeIssueEvidence {
  status: 'open' | 'verified' | 'strong' | 'likely' | 'unverified' | 'regressed';
  summary: string;
  commits: string[];
  prs: number[];
  fixedFindings: string[];
  testsChanged: boolean;
  checksPassed: boolean;
}

export interface IdeReviewHistoryEntry {
  at: number;
  scope: IdeReviewScope;
  label: string;
  new: number;
  fixed: number;
  still: number;
  errors: number;
  warnings: number;
  worsened: number;
  riskScore: number;
  grade: 'low' | 'medium' | 'high' | 'critical';
}

export interface IdeReviewResult {
  repoId: string;
  scope: IdeReviewScope;
  label: string;
  baselineLabel: string;
  approximate: boolean;
  limits: string[];
  findings: ReviewFinding[];
  counts: ReviewCounts;
  risk: { score: number; grade: 'low' | 'medium' | 'high' | 'critical'; factors: string[] };
  suppressions: IdeSuppression[];
  issueFixes: Array<{ issue: number; title: string; state: 'open' | 'closed'; evidence: IdeIssueEvidence }>;
  scannedFiles: number;
  insights: ReviewChangeInsights;
  history: IdeReviewHistoryEntry[];
}

export interface IdeBuildInfo {
  version: string;
  label: string;
  date: string;
  notes: string;
  commit?: string;
  active: boolean;
  bundled: boolean;
}

export interface IdeStateView {
  repos: IdeRepoSummary[];
  activeVersion: string;
  bundledVersion: string;
  limit: number;
  builds: IdeBuildInfo[];
}

export type IdeRequest =
  | { type: 'state' }
  | { type: 'tree'; repoId: string }
  | { type: 'repoView'; repoId: string }
  | { type: 'createRepo'; input: { name: string; description?: string; visibility?: IdeVisibility; initReadme?: boolean; topics?: string[] } }
  | { type: 'updateRepo'; repoId: string; patch: { name?: string; description?: string; visibility?: IdeVisibility; topics?: string[]; website?: string; starred?: boolean } }
  | { type: 'deleteRepo'; repoId: string }
  | { type: 'duplicateRepo'; repoId: string; name: string }
  | { type: 'mkdir'; repoId: string; dir: string; name: string }
  | { type: 'renamePath'; repoId: string; path: string; newName: string }
  | { type: 'deletePath'; repoId: string; path: string }
  | { type: 'deleteItems'; repoId: string; paths: string[] }
  | { type: 'copyPath'; repoId: string; path: string; toDir: string; fromRepoId?: string }
  | { type: 'copyItems'; repoId: string; paths: string[]; toDir: string; fromRepoId?: string }
  | { type: 'movePath'; repoId: string; path: string; toDir: string }
  | { type: 'moveItems'; repoId: string; paths: string[]; toDir: string }
  | { type: 'undo'; repoId: string }
  | { type: 'redo'; repoId: string }
  | { type: 'meta'; repoId: string; section: 'issues' | 'prs' | 'commits' | 'actions' | 'releases' }
  | { type: 'commit'; repoId: string; message: string }
  | { type: 'commitDetail'; repoId: string; commitId: string }
  | { type: 'branchCreate'; repoId: string; name: string }
  | { type: 'branchSwitch'; repoId: string; name: string }
  | { type: 'issueCreate'; repoId: string; title: string; body: string; labels: string[]; origin?: { fingerprint: string; rule: string; path: string; line: number } }
  | { type: 'issueComment'; repoId: string; number: number; body: string }
  | { type: 'issueState'; repoId: string; number: number; state: 'open' | 'closed' }
  | { type: 'prCreate'; repoId: string; title: string; body: string; head: string; base: string }
  | { type: 'prComment'; repoId: string; number: number; body: string }
  | { type: 'prAction'; repoId: string; number: number; action: 'merge' | 'close' | 'reopen' }
  | { type: 'releaseCreate'; repoId: string; tag: string; title: string; body: string; commitId?: string }
  | { type: 'runChecks'; repoId: string }
  | { type: 'review'; repoId: string; scope: IdeReviewScope; path?: string; commitId?: string; prNumber?: number; from?: string; to?: string }
  | { type: 'suppressFinding'; repoId: string; fingerprint: string; rule: string; path: string; reason: string }
  | { type: 'unsuppressFinding'; repoId: string; fingerprint: string };

export interface IdeResult {
  ok: boolean;
  error?: string;
  notice?: string;
  /** New relative path for copy/move results. */
  path?: string;
  /** All new relative paths for multi-item copy/move results. */
  paths?: string[];
  issues?: IdeIssue[];
  prs?: IdePullRequest[];
  commits?: IdeCommitSummary[];
  releases?: IdeRelease[];
  runs?: IdeWorkflowRun[];
  state?: IdeStateView;
  tree?: IdeTreeView;
  repo?: IdeRepoView;
  commitDetail?: IdeCommitDetail;
  review?: IdeReviewResult;
}

export interface TabMediaFile {
  path: string;
  name: string;
  size: number;
  mime: string;
  kind: 'audio' | 'video' | 'image';
}

export type TabOpenMedia =
  | { ok: true; name: string; mime: string; kind: 'audio' | 'video' | 'image'; blob: Blob }
  | { ok: false; error: string };

export interface TabFileEntry {
  path: string;
  name: string;
  size: number;
  mime: string;
}

export type TabOpenBinary =
  | { ok: true; path: string; name: string; size: number; mime: string; blob: Blob }
  | { ok: false; error: string };

export type TabSaveBinary =
  | { ok: true; path: string; name: string; size: number }
  | { ok: false; error: string };

export type TabSaveBatch =
  | { ok: true; path: string; saved: number; skipped: number; errors: string[] }
  | { ok: false; error: string };

export interface TabSnapshotInfo {
  id: string;
  message: string;
  at: number;
  files: number;
  /** Absolute /home/user paths captured by a partial checkpoint. */
  scope?: string[];
}

export interface PromptAnalysisSummary {
  headline: string;
  summary: string;
  riskGrade: 'low' | 'medium' | 'high' | 'critical';
  riskScore: number;
  confidence: 'low' | 'medium' | 'high';
  primaryIntent: string;
  breaking: boolean;
  commitSubject: string;
  commitHeader: string;
  commitConfidence: 'low' | 'medium' | 'high';
  commitReasons: string[];
  reviewFocus: Array<{ priority: 'p0' | 'p1' | 'p2' | 'p3'; path: string; line?: number; title: string; reason: string }>;
  testCount: number;
  dependencyCount: number;
  approximate: boolean;
}

export interface TabSummaryResult {
  ok: boolean;
  text: string;
  draft: string;
  hasChanges: boolean;
  hasSnapshot: boolean;
  filesChanged: number;
  added: number;
  removed: number;
  walkthrough: string[];
  issues: string[];
  snapshots: TabSnapshotInfo[];
  at: number;
  /** Risk grade from the deterministic analysis (when there is something to analyse). */
  riskGrade?: 'low' | 'medium' | 'high' | 'critical';
  riskScore?: number;
  /** Full generated commit message (header + body + footer). */
  commitMessage?: string;
  commitHeader?: string;
  commitConfidence?: 'low' | 'medium' | 'high';
  breaking?: boolean;
}

export type TabCommitResult =
  | { ok: true; id: string; message: string; files: number; kept: number; scope?: string[] }
  | { ok: false; error: string };

export type TabRestoreResult =
  | { ok: true; snapshotId: string; restored: number; deleted: number; unchanged: number; scopes: string[] }
  | { ok: false; error: string };

export interface PromptRevertInput {
  /** Workspace-relative or absolute file path under /home/user. */
  path: string;
  baseSnapshotId?: string;
  hunkIndex: number;
  contextLines?: number;
}

export type PromptRevertResult =
  | { ok: true; path: string; hunkIndex: number; undoToken: string; changed: number }
  | { ok: false; error: string };

export type PromptUndoResult = { ok: true; path: string } | { ok: false; error: string };

export interface PreviewSibling {
  name: string;
  file: File;
  mime: string;
}

interface PreviewNav {
  siblings?: PreviewSibling[];
  index?: number;
}

export type PreviewRequest = PreviewNav &
  (
    | { kind: 'image'; name: string; file: File }
    | { kind: 'video'; name: string; file: File }
    | { kind: 'audio'; name: string; file: File }
    | { kind: 'text'; name: string; text: string; truncated: boolean }
  );

export interface EditRequest {
  name: string;
  text: string;
  readOnly: boolean;
  eol: '\n' | '\r\n';
  bom: boolean;
  /** True when the buffer is an untitled document; the overlay asks for a file name on save. */
  untitled?: boolean;
}

export type EditResult = { saved: false } | { saved: true; text: string; name?: string };

export interface KeyStream {
  next(): Promise<string>;
  /** Whether the screen fits the 80x25 minimum after any font adjustment. */
  fits(): Promise<boolean>;
  close(): void;
}

export interface BootReport {
  version: string;
  recovered: number;
  warnings: string[];
  /** Whether the decorative splash minimum should be shown (settings splash on). */
  splash: boolean;
  /** Whether the one-shot background self-check runs after the prompt (setting verify.auto). */
  verifyAuto: boolean;
}

export interface ImportReport {
  ok: number;
  failed: Array<[string, string]>;
  bytes: number;
  ms: number;
}

export interface ImportItem {
  file: File;
  /** Relative path inside a dropped/picked folder, e.g. "trip/day1/a.jpg". */
  path?: string;
}

export interface CoreApi {
  boot(main: MainApi): Promise<BootReport>;
  exec(line: string): Promise<{ code: number; cwd: string }>;
  cancel(): void;
  complete(line: string, cursor: number): Promise<string[]>;
  importFiles(items: Array<File | ImportItem>, targetDir?: string, allowWhenUploadsOff?: boolean): Promise<ImportReport>;
  resize(cols: number, rows: number): void;
  getHistory(): Promise<string[]>;
  releaseIdle(): Promise<void>;
  screenDone(): Promise<void>;
  runQuiet(line: string): Promise<number>;
  /** Persist one setting (used by the BIOS, which runs in the verify worker). */
  setSetting(key: string, value: unknown): Promise<void>;
  // Tool tab helpers (IDE, Media player, Summariser, Hex Analyser). Paths are virtual paths under /home/user.
  tabListText(): Promise<TabTextFile[]>;
  tabReadText(path: string): Promise<TabReadText>;
  tabWriteText(path: string | null, name: string, text: string, eol: '\n' | '\r\n', bom: boolean, dirPath?: string): Promise<TabWriteText>;
  /** GitHub-style multi-repository IDE operations (repos, folders, commits, issues, PRs, releases, checks). */
  tabIde(req: IdeRequest): Promise<IdeResult>;
  tabListMedia(): Promise<TabMediaFile[]>;
  tabOpenMedia(path: string): Promise<TabOpenMedia>;
  /** All files under /home/user for the Hex Analyser file picker. */
  tabListFiles(): Promise<TabFileEntry[]>;
  /** Read any file into a Blob for the Hex Analyser (no whole-file copy in memory here). */
  tabOpenBinary(path: string): Promise<TabOpenBinary>;
  /** Save a replacement Blob over an existing file through guarded replaceContent. */
  tabSaveBinary(path: string, blob: Blob): Promise<TabSaveBinary>;
  /** Save a Blob as a new file in the home folder (or dirPath) without touching the original. */
  tabSaveBinaryAs(dirPath: string | undefined, name: string, blob: Blob): Promise<TabSaveBinary>;
  /** Save several extracted files into a new (or unique) folder under /home/user. */
  tabSaveBinaryBatch(folderName: string, files: Array<{ name: string; blob: Blob }>): Promise<TabSaveBatch>;
  tabSummary(baseSnapshotId?: string): Promise<TabSummaryResult>;
  tabCommit(message: string, scope?: string): Promise<TabCommitResult>;
  tabRestore(snapshotId: string, target?: string): Promise<TabRestoreResult>;
  // Deterministic diff / prompt engine (Summariser v2). Runs in the core worker, lazily.
  promptData(input: PromptInput): Promise<PromptData>;
  promptBuild(input: PromptInput, options: PromptBuildOptions): Promise<PromptBuildOutput>;
  replyPreview(text: string): Promise<ReplyPreviewResult>;
  replyApply(text: string): Promise<ReplyApplyResult>;
  revertPromptHunk(input: PromptRevertInput): Promise<PromptRevertResult>;
  undoPromptRevert(token: string): Promise<PromptUndoResult>;
  /** Read one setting (defaults live in the core worker). */
  getSetting(key: string): Promise<unknown>;
  /** Delete all filesystem data and start a fresh slate (used by BIOS). */
  wipeAll(): Promise<void>;
}

export type PromptTarget = 'buffer' | 'saved';

export interface PromptInput {
  /** '' for an untitled buffer or (without a buffer) the whole workspace. */
  path: string;
  /** Unsaved Notepad text; when present the comparison target is the buffer. */
  buffer?: string;
  cursorLine?: number;
  /** Default: latest checkpoint. */
  baseSnapshotId?: string;
  /** 'buffer' or 'saved'. Default: buffer when one is supplied, otherwise saved. */
  target?: PromptTarget;
  /** 0 means the full file. Default 3. */
  contextLines?: number;
}

export interface PromptData {
  files: FileReport[];
  oldText: string;
  newText: string;
  history: Array<{ id: string; message: string; at: number }>;
  texts: Record<string, { oldText: string; newText: string }>;
  baseId: string | null;
  baseMessage: string | null;
  baseAt: number | null;
  hasCheckpoint: boolean;
  target: PromptTarget | 'workspace';
  path: string;
  cursorLine?: number;
  rulesOff: string;
  contextLines: number;
  testChanged: boolean;
  truncated?: string;
  /** Compact deterministic analysis summary (risk, intent, commit plan, review focus). */
  analysis?: PromptAnalysisSummary;
}

export interface PromptBuildOptions {
  preset: string;
  customObjective?: string;
  tokens: string;
  includeSymbols: boolean;
  includeTokens: boolean;
  includeFullFile: boolean;
  /** Path → include (default true). */
  files?: Record<string, boolean>;
  /** Path → hunk indexes left out. */
  excludedHunks?: Record<string, number[]>;
  redactSecrets?: boolean;
}

export interface PromptBuildOutput {
  markdown: string;
  tokens: number;
  chars: number;
  dropped: string[];
  sections: Array<{ id: string; title: string; kept: boolean }>;
  secrets: Array<{ kind: string; section: string; line: number }>;
  redacted: boolean;
  trimmed: boolean;
  excludedHunks: string[];
}

export interface PromptOpenRequest {
  input: PromptInput;
  preset?: string;
  tokens?: string;
  view?: 'split' | 'diff' | 'prompt';
}

export interface ReplyPreviewFile {
  path: string;
  ok: boolean;
  errors: string[];
  added: number;
  removed: number;
  isNew: boolean;
  isDelete: boolean;
  preview?: FileReport;
}

export interface ReplyPreviewResult {
  ok: boolean;
  errors: string[];
  files: ReplyPreviewFile[];
  added: number;
  removed: number;
}

export interface ReplyApplyResult {
  ok: boolean;
  errors: string[];
  applied: string[];
  checkpoint?: { id: string; message: string };
  added: number;
  removed: number;
}
