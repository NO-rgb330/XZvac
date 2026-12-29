/** Shared types for the deterministic diff / prompt engine. No DOM, no network. */

export type OpType = 'equal' | 'insert' | 'delete';

export interface Span {
  text: string;
  changed: boolean;
}

export interface Op {
  type: OpType;
  /** 1-based line number in the old file. */
  oldLine?: number;
  /** 1-based line number in the new file. */
  newLine?: number;
  text: string;
  /** Intra-line detail on paired delete/insert lines. */
  spans?: Span[];
}

export interface Hunk {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  ops: Op[];
  scopes: string[];
}

export interface EngineOptions {
  /** Context lines around each change; Infinity for the full file. */
  contextLines: number;
  intraLineThreshold: number;
  maxMyersD: number;
  patience: boolean;
}

export const DEFAULT_ENGINE_OPTIONS: EngineOptions = {
  contextLines: 3,
  intraLineThreshold: 0.55,
  maxMyersD: 4000,
  patience: true,
};

export interface SymbolInfo {
  name: string;
  kind: string;
  startLine: number;
  endLine: number;
  /** "Class > method" for nested symbols. */
  chain: string;
  signature: string;
  exported: boolean;
  /** Whole-file text matches (not call sites). */
  refs: number;
}

export interface ImpactedCaller {
  symbol: string;
  path: string;
  line: number;
  note: string;
}

export type Severity = 'error' | 'warn' | 'note';

export interface Issue {
  path: string;
  line: number;
  rule: string;
  severity: Severity;
  message: string;
}

export interface SymbolChange {
  name: string;
  kind: 'added' | 'removed' | 'renamed' | 'signature' | 'body';
  from?: string;
  detail: string;
  removedStillUsed?: number;
}

export interface CommitInfo {
  type: string;
  scope?: string;
  confidence: 'low' | 'medium' | 'high';
  reasons: string[];
}

export interface Ends {
  oldFinalNewline: boolean;
  newFinalNewline: boolean;
  oldLines: number;
  newLines: number;
}

/** Mechanical facts about one changed file, gathered from its report. */
export interface FileFacts {
  path: string;
  oldPath?: string;
  kind: 'added' | 'deleted' | 'modified' | 'renamed';
  language: string;
  added: number;
  removed: number;
  isTest: boolean;
  isDocs: boolean;
  isConfig: boolean;
  commentsOnly: boolean;
  formattingOnly: boolean;
  importsOnly: boolean;
  dependencyChanged: boolean;
  newExport: boolean;
  removedExport: boolean;
  signatureChanged: boolean;
  symbolAdded: boolean;
  symbolRemoved: boolean;
  symbolRenamed: boolean;
  symbolMoved: boolean;
  guardAdded: boolean;
  removedStillUsed: number;
  names: Array<{ name: string; change: 'added' | 'removed' | 'renamed' | 'signature' | 'body'; from?: string }>;
}

export interface MovedBlock {
  oldLine: number;
  newLine: number;
  length: number;
}

/** Result of comparing one file between two checkpoints (or buffer). */
export interface FileReport {
  path: string;
  oldPath?: string;
  kind: 'added' | 'deleted' | 'modified' | 'renamed';
  language: string;
  hunks: Hunk[];
  added: number;
  removed: number;
  unchanged: number;
  churnPercent: number;
  /** Line endings, BOM and final-newline differences a line diff cannot show. */
  invisible: string[];
  moved: MovedBlock[];
  symbols: SymbolInfo[];
  impacted: ImpactedCaller[];
  commit: CommitInfo;
  issues: Issue[];
  approximate: boolean;
  timings: Record<string, number>;
  // Extensions used by the drawer, prompt builder and summaries.
  oldLines: number;
  newLines: number;
  ends: Ends;
  /** All line operations (used to re-coalesce with another context size). */
  ops: Op[];
  symbolChanges: SymbolChange[];
  unterminated: boolean;
  risk: number;
  binary?: boolean;
  tooLarge?: boolean;
  note?: string;
  /** Facts behind `commit` (reused for workspace-level classification). */
  facts?: FileFacts;
}

export interface HistoryEntry {
  id: string;
  message: string;
  at: number;
}
