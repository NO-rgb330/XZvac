import type { Vfs } from '../vfs/vfs';
import type { Args } from './parser';
import type { MainApi } from './protocol';

export interface SessionState {
  unknownHintShown: boolean;
  debug: boolean;
  evalConfirmed: boolean;
  optimizeNoticeShown: boolean;
  uploadsOn: boolean;
  replayDepth: number;
  /** Set by commands like `history -c` so the exec wrapper does not re-add the line. */
  suppressHistory: boolean;
  privacyNoteShown: boolean;
  /** Previous folder for `cd -`. */
  prevCwd?: string;
  /** Settings changed during this session (used by the BIOS to warn about unsaved changes). */
  notes?: string[];
}

export interface Ctx {
  name: string;
  args: Args;
  rawTokens: string[];
  /** The original text after the command word, with quotes and spacing kept. */
  rawLine: string;
  cwd: string;
  setCwd(path: string): void;
  out(text: string): void;
  err(text: string): void;
  vfs: Vfs;
  ui: MainApi;
  signal: AbortSignal;
  cols: number;
  rows: number;
  history: string[];
  state: SessionState;
  /** Persist the history array to settings (after `history -c`). */
  persistHistory(): Promise<void>;
  /** Run another shell line through the same executor (used by replay and `!n`). */
  run(line: string, opts?: { replay?: boolean }): Promise<number>;
}
