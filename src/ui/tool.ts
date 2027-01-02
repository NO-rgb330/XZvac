import type { ToolTabKind } from '../shell/protocol';

/** A tool view hosted in one of the workspace tabs (IDE, Media player, Summariser, Hex Analyser, Toolkit). */
export interface ToolController {
  readonly kind: ToolTabKind;
  readonly title: string;
  onShow(): void;
  onHide(): void;
  /** Clean up and return false when the user cancels closing. */
  requestClose(): boolean;
  focus(): void;
  shutdown(): void;
}

/** The open Notepad buffer as seen by the Context Prompt Builder. */
export interface PromptBufferState {
  path: string;
  text: string;
  cursorLine: number;
}

export interface NotepadController extends ToolController {
  /** Current buffer; null when nothing is open. */
  promptState(): PromptBufferState | null;
  /** Replace the open buffer's text (used by the Prompt Builder hunk revert); false when the buffer/path is unavailable. */
  applyBufferText(path: string, text: string): boolean;
}

/** Hex Analyser tab loaded lazily by the workspace. */
export interface HexController extends ToolController {
  /** Open a virtual file path, optionally at an offset, and show it in the grid. */
  openPath(path: string, offset?: number): Promise<void>;
}

/** Reverse-engineering Toolkit tab loaded lazily by the workspace. */
export interface ToolkitController extends ToolController {
  /** Open a virtual file path in the Toolkit, optionally at an offset. */
  openPath(path: string, offset?: number): Promise<void>;
}
