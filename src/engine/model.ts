/** Rich intermediate representation for the v3 deterministic analysis pipeline. */
import type { FileReport, SymbolInfo } from './types';

export type ChangeIntent =
  | 'feature'
  | 'bugfix'
  | 'hardening'
  | 'performance'
  | 'refactor'
  | 'documentation'
  | 'testing'
  | 'styling'
  | 'dependency'
  | 'configuration'
  | 'build'
  | 'security'
  | 'data'
  | 'cleanup'
  | 'other';

export type LayerKind =
  | 'ui'
  | 'view'
  | 'api'
  | 'route'
  | 'service'
  | 'core'
  | 'engine'
  | 'model'
  | 'data'
  | 'storage'
  | 'worker'
  | 'util'
  | 'cli'
  | 'config'
  | 'test'
  | 'docs'
  | 'asset'
  | 'style'
  | 'unknown';

export interface ImportBinding {
  imported: string;
  local: string;
  kind: 'named' | 'default' | 'namespace' | 'side-effect' | 'type' | 'module';
  typeOnly: boolean;
}

export interface ImportSpec {
  source: string;
  specifiers: ImportBinding[];
  line: number;
  dynamic: boolean;
  require: boolean;
  typeOnly: boolean;
  sideEffect: boolean;
  raw: string;
}

export interface ExportSpec {
  name: string;
  local: string;
  kind: 'value' | 'type' | 'default' | 'namespace' | 're-export';
  line: number;
  typeOnly: boolean;
  from?: string;
  signature?: string;
}

export interface CallSite {
  name: string;
  receiver?: string;
  line: number;
  column: number;
  args: number;
  awaited: boolean;
  chained: boolean;
  assignedTo?: string;
  inSymbol?: string;
}

export interface StringLiteral {
  value: string;
  line: number;
  quote: string;
  template: boolean;
  assignedTo?: string;
}

export interface CommentFact {
  kind: 'line' | 'block' | 'doc';
  text: string;
  line: number;
  marker?: 'TODO' | 'FIXME' | 'HACK' | 'XXX' | 'NOTE' | 'SAFETY';
}

export interface RouteFact {
  method: string;
  path: string;
  line: number;
  framework?: string;
  handler?: string;
}

export interface EnvFact {
  name: string;
  line: number;
  access: 'read' | 'write' | 'config';
  defaultValue?: string;
}

export interface FeatureFlagFact {
  name: string;
  line: number;
  enabled: boolean;
}

export interface ComplexityFact {
  decisions: number;
  loops: number;
  returns: number;
  awaits: number;
  throws: number;
  matches: number;
  lines: number;
  score: number;
  grade: 'low' | 'moderate' | 'high' | 'very-high';
}

export interface SourceModel {
  path: string;
  language: string;
  text: string;
  lines: string[];
  maskedLines: string[];
  symbols: SymbolInfo[];
  imports: ImportSpec[];
  exports: ExportSpec[];
  calls: CallSite[];
  strings: StringLiteral[];
  comments: CommentFact[];
  routes: RouteFact[];
  env: EnvFact[];
  flags: FeatureFlagFact[];
  declared: string[];
  assigned: string[];
  returns: string[];
  throws: string[];
  classes: string[];
  functions: string[];
  hooks: string[];
  jsxTags: string[];
  complexity: ComplexityFact;
  unterminated: boolean;
  features: SourceFeature[];
}

export interface SourceFeature {
  kind:
    | 'async'
    | 'generator'
    | 'class'
    | 'hook'
    | 'route'
    | 'export'
    | 'import'
    | 'dynamic-import'
    | 'worker'
    | 'webgl'
    | 'canvas'
    | 'storage'
    | 'crypto'
    | 'fetch'
    | 'websocket'
    | 'regex'
    | 'eval'
    | 'mutation'
    | 'test'
    | 'i18n'
    | 'accessibility'
    | 'animation'
    | 'wasm';
  line: number;
  detail: string;
}

export interface ResolvedImport {
  source: string;
  kind: 'internal' | 'external' | 'builtin' | 'alias' | 'unresolved';
  target?: string;
  names: string[];
  line: number;
  typeOnly: boolean;
  dynamic: boolean;
}

export interface ResolvedExport {
  name: string;
  kind: ExportSpec['kind'];
  line: number;
  typeOnly: boolean;
  signature?: string;
}

export interface SymbolReference {
  path: string;
  line: number;
  symbol: string;
  context: string;
  kind: 'call' | 'import' | 'export' | 'mention' | 'type' | 'test';
}

export interface FileGraphNode {
  path: string;
  language: string;
  layer: LayerKind;
  moduleName: string;
  imports: ResolvedImport[];
  importedBy: string[];
  reExports: string[];
  exports: ResolvedExport[];
  calls: CallSite[];
  symbols: SymbolInfo[];
  tests: string[];
  testedBy: string[];
  loc: number;
  bytes: number;
  complexity: number;
  isTest: boolean;
  isDocs: boolean;
  isConfig: boolean;
  isEntry: boolean;
  isGenerated: boolean;
  packageName?: string;
}

export interface WorkspaceGraph {
  nodes: Record<string, FileGraphNode>;
  order: string[];
  packages: Record<string, { manifest: string; dependencies: string[]; devDependencies: string[]; scripts: string[] }>;
  frameworks: FrameworkHit[];
  entryPoints: string[];
  cycles: string[][];
  layerCounts: Record<string, number>;
  symbolIndex: Record<string, SymbolReference[]>;
  externalDeps: Record<string, string[]>;
  orphanExports: string[];
  stats: GraphStats;
}

export interface FrameworkHit {
  name: string;
  kind: 'frontend' | 'backend' | 'test' | 'build' | 'language';
  evidence: string;
  confidence: 'low' | 'medium' | 'high';
}

export interface GraphStats {
  files: number;
  edges: number;
  internalEdges: number;
  externalEdges: number;
  unresolvedEdges: number;
  cycles: number;
  layers: number;
  languages: Record<string, number>;
  avgComplexity: number;
  maxComplexity: number;
  maxComplexityFile: string;
  isolated: number;
  tests: number;
}

export interface ApiContract {
  path: string;
  name: string;
  kind: 'added' | 'removed' | 'signature' | 'return' | 'default' | 'type' | 'visibility';
  before?: string;
  after?: string;
  detail: string;
  breaking: boolean;
  line?: number;
}

export interface BehaviorDelta {
  path: string;
  category:
    | 'control-flow'
    | 'error-handling'
    | 'async'
    | 'validation'
    | 'caching'
    | 'logging'
    | 'state'
    | 'io'
    | 'styling'
    | 'accessibility'
    | 'security'
    | 'api'
    | 'data-shape'
    | 'performance';
  detail: string;
  lines: number[];
  direction: 'added' | 'removed' | 'changed';
}

export interface RiskFactor {
  id: string;
  weight: number;
  label: string;
  detail: string;
  path?: string;
  line?: number;
}

export interface ReviewFocus {
  priority: 'p0' | 'p1' | 'p2' | 'p3';
  path: string;
  line?: number;
  title: string;
  reason: string;
  question: string;
  symbol?: string;
}

export interface TestSuggestion {
  path: string;
  kind: 'unit' | 'integration' | 'regression' | 'edge' | 'manual';
  title: string;
  given: string;
  when: string;
  then: string;
  target?: string;
  existingFile?: string;
}

export interface FileInference {
  path: string;
  intents: Array<{ intent: ChangeIntent; score: number; reasons: string[] }>;
  primaryIntent: ChangeIntent;
  confidence: 'low' | 'medium' | 'high';
  summary: string;
  behavior: BehaviorDelta[];
  contracts: ApiContract[];
  risks: RiskFactor[];
  focus: ReviewFocus[];
  tests: TestSuggestion[];
  narrative: string;
  layer: LayerKind;
  moduleName: string;
  blastRadius: number;
  directDependents: string[];
  indirectDependents: string[];
  relatedFiles: Array<{ path: string; relation: string; score: number }>;
  newImports: string[];
  removedImports: string[];
  newExports: string[];
  removedExports: string[];
  newRoutes: RouteFact[];
  removedRoutes: RouteFact[];
  newEnv: string[];
  removedEnv: string[];
  newCalls: Array<{ name: string; count: number }>;
  removedCalls: Array<{ name: string; count: number }>;
}

export interface WorkspaceSignals {
  intents: Array<{ intent: ChangeIntent; score: number; reasons: string[] }>;
  primaryIntent: ChangeIntent;
  secondaryIntents: ChangeIntent[];
  confidence: 'low' | 'medium' | 'high';
  breaking: boolean;
  breakingItems: ApiContract[];
  migrationNotes: string[];
  dependencyChanges: Array<{ manifest: string; added: string[]; removed: string[]; changed: string[]; kind: 'runtime' | 'dev' | 'unknown' }>;
  routeChanges: Array<{ path: string; method: string; route: string; change: 'added' | 'removed' }>;
  envChanges: Array<{ path: string; name: string; change: 'added' | 'removed' }>;
  missingTests: string[];
  missingDocs: boolean;
  danglingImports: Array<{ from: string; source: string; line: number }>;
  newCycles: string[][];
  riskScore: number;
  riskGrade: 'low' | 'medium' | 'high' | 'critical';
  riskFactors: RiskFactor[];
  reviewFocus: ReviewFocus[];
  testPlan: TestSuggestion[];
  architectureNotes: string[];
  openQuestions: string[];
  readingOrder: Array<{ path: string; why: string; minutes: number }>;
  summary: string;
  headline: string;
  keywords: string[];
  affectedFeatures: string[];
  confidenceNotes: string[];
}

export interface ContextSection {
  id: string;
  title: string;
  body: string;
  priority: number;
  items: number;
}

export interface ContextPack {
  sections: ContextSection[];
  relatedFiles: Array<{ path: string; relation: string; score: number; reason: string; changed: boolean }>;
  callChains: Array<{ symbol: string; chain: string[]; depth: number }>;
  historyMatches: Array<{ id: string; message: string; at: number; overlap: number; files: string[] }>;
  repoMap: string;
  readingOrder: Array<{ path: string; why: string; minutes: number }>;
  focus: ReviewFocus[];
  testPlan: TestSuggestion[];
  tokenEstimate: number;
}

export interface CommitSignal {
  type: string;
  scope?: string;
  target: string;
  verb: string;
  summary: string;
  bodyBullets: string[];
  breaking: boolean;
  breakingNotes: string[];
  migration: string[];
  reasons: string[];
  confidence: 'low' | 'medium' | 'high';
  score: number;
}

export interface CommitValidation {
  ok: boolean;
  errors: string[];
  warnings: string[];
  headerLength: number;
  subjectLength: number;
  hasBody: boolean;
  hasFooter: boolean;
}

export interface CommitPlan {
  type: string;
  scope?: string;
  breaking: boolean;
  subject: string;
  header: string;
  body: string[];
  footer: string[];
  message: string;
  confidence: 'low' | 'medium' | 'high';
  reasons: string[];
  alternatives: Array<{ subject: string; why: string; score: number }>;
  stats: { files: number; added: number; removed: number; tests: number; docs: number };
  changelog: string[];
  prTitle: string;
  prBody: string;
  branchName: string;
  releaseNote: string;
  validation: CommitValidation;
  intents: ChangeIntent[];
}

export interface WordChange {
  kind: 'equal' | 'insert' | 'delete';
  text: string;
  oldStart: number;
  oldEnd: number;
  newStart: number;
  newEnd: number;
}

export interface TokenEditStats {
  oldWords: number;
  newWords: number;
  inserted: number;
  deleted: number;
  ratio: number;
  similarity: number;
  reordered: boolean;
}

export interface WorkspaceAnalysisInput {
  reports: FileReport[];
  texts: Record<string, { oldText: string; newText: string }>;
  referenceFiles?: Array<{ path: string; text: string }>;
  history?: Array<{ id: string; message: string; at: number }>;
  baseId?: string | null;
  cursor?: { path: string; line: number; scope?: string };
  testChanged?: boolean;
  previousSnapshots?: Array<{ id: string; message: string; at: number; files: string[] }>;
  includeReference?: boolean;
}

export interface WorkspaceAnalysis {
  input: WorkspaceAnalysisInput;
  files: Record<string, SourceModel>;
  oldFiles: Record<string, SourceModel>;
  referenceFiles: Record<string, SourceModel>;
  graph: WorkspaceGraph;
  inferences: FileInference[];
  signals: WorkspaceSignals;
  commit: CommitPlan;
  context: ContextPack;
  timings: Record<string, number>;
  fileCount: number;
  referenceCount: number;
  approximate: boolean;
  limits: string[];
}

export interface SourceModelSummary {
  path: string;
  language: string;
  loc: number;
  exports: number;
  imports: number;
  calls: number;
  complexity: number;
  intent?: ChangeIntent;
}
