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
  applySetting(key: string, value: unknown): void;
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
  importFiles(items: Array<File | ImportItem>, targetDir?: string): Promise<ImportReport>;
  resize(cols: number, rows: number): void;
  getHistory(): Promise<string[]>;
  releaseIdle(): Promise<void>;
  screenDone(): Promise<void>;
  runQuiet(line: string): Promise<number>;
}
