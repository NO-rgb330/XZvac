/** Command history held by the line editor (persisted copy lives in core settings). */
export const HISTORY_MAX = 1000;

export class History {
  private lines: string[] = [];

  set(lines: string[]): void {
    this.lines = lines.slice(-HISTORY_MAX);
  }

  all(): string[] {
    return this.lines;
  }

  get length(): number {
    return this.lines.length;
  }

  get(index: number): string | undefined {
    return this.lines[index];
  }

  /** Returns true when the line was kept. Leading-space lines and consecutive duplicates are not. */
  add(line: string): boolean {
    if (!line.trim() || line.startsWith(' ')) return false;
    if (this.lines.at(-1) === line) return false;
    this.lines.push(line);
    if (this.lines.length > HISTORY_MAX) this.lines.splice(0, this.lines.length - HISTORY_MAX);
    return true;
  }

  clear(): void {
    this.lines = [];
  }
}
