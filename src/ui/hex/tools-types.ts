/**
 * Shared types between the Hex tab host and its lazy tools chunk. Runtime code
 * lives in the lazy module so the main hex tab stays inside its gzip budget.
 *
 * `HexToolsHost` is the live HexTab instance passed through a narrow internal
 * bridge: tools reads and updates the tab's file state and UI references
 * directly, so all feature logic stays in the lazy chunk.
 */
import type { CoreApi } from '../../shell/protocol';
import type { ByteSource } from '../../hex/source';
import type { Finding } from '../../hex/signatures/types';
import type { HexGrid } from './grid';
import type { HexInspector } from './inspector';
import type { HexDrawer } from './drawer';
import type { HexMinimap } from './minimap';

export type ToolsTab = 'edit' | 'address' | 'bookmarks' | 'templates' | 'session' | 'info' | 'containers' | 'analyze' | 'disasm' | 'diff' | 'case';

export interface SaveFileResult {
  ok: boolean;
  path?: string;
  name?: string;
  size?: number;
  error?: string;
}

export interface OpenFileHandle {
  name: string;
  path: string | undefined;
  baseBlob: Blob;
  baseSource: ByteSource;
  source: ByteSource;
  blob: Blob;
  length: number;
  baseLength: number;
}

/** Live HexTab members the lazy tools module uses (private at runtime). */
export interface HexToolsHost {
  wrapEl: HTMLElement;
  findbar: HTMLElement;
  fileEl: HTMLElement;
  sizeEl: HTMLElement;
  editBadge: HTMLButtonElement;
  grid: HexGrid;
  core: CoreApi;
  inspector: HexInspector | undefined;
  drawer: HexDrawer | undefined;
  source: ByteSource | undefined;
  blob: Blob | undefined;
  path: string | undefined;
  fileName: string;
  fileLength: number;
  baseSource: ByteSource | undefined;
  baseBlob: Blob | undefined;
  baseLength: number;
  editMode: boolean;
  addressFormat: ((offset: number) => string) | undefined;
  findingsState: Finding[];
  fileSeq: number;
  matches: number[];
  matchLength: number;
  matchIndex: number;
  matchTruncated: boolean;
  searchModeSel: HTMLSelectElement;
  searchPattern: HTMLInputElement;
  searchEncodingSel: HTMLSelectElement;
  searchCountEl: HTMLElement;
  cancelSearch(announce: boolean): void;
  refreshInspector(): void;
  cancelHash(): void;
  cancelEntropyMap(): void;
  startHash(blob: Blob, seq: number): void;
  startEntropyMap(blob: Blob, seq: number): void;
  msg(text: string, err?: boolean): void;
  withMinimap(fn: (m: HexMinimap) => void): void;
}

export interface HexToolsController {
  open(): void;
  shutdown(): void;
  onFileOpened(): void;
  onFileClosed(): void;
  hasEdits(): boolean;
  confirmDiscard(close: boolean): boolean;
  toggleEditMode(): void;
  bookmarkSelection(): void;
  addBookmarkRange(offset: number, length: number, name?: string): void;
  writeBytes(offset: number, bytes: Uint8Array): Promise<{ ok: boolean; error?: string }>;
  saveDefault(): Promise<void>;
  goTo(raw: string): Promise<void>;
  previewReplace(): void;
  keyDown(e: KeyboardEvent, typing: boolean, onGrid: boolean): boolean;
}
