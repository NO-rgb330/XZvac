import type { ToolTabKind } from '../shell/protocol';

/** A tool view hosted in one of the workspace tabs (Notepad, Media player, Summariser). */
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
