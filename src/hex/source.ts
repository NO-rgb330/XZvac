/** Random-access byte sources for the Hex Analyser. Pure logic (no DOM). */

export interface ByteSource {
  readonly length: number;
  /** Copy of bytes in [start, end). The range is clamped to the source. */
  read(start: number, end: number): Promise<Uint8Array>;
}

export class BlobSource implements ByteSource {
  constructor(private readonly blob: Blob) {}

  get length(): number {
    return this.blob.size;
  }

  async read(start: number, end: number): Promise<Uint8Array> {
    const a = Math.max(0, Math.min(start, this.length));
    const b = Math.max(a, Math.min(end, this.length));
    if (b <= a) return new Uint8Array(0);
    return new Uint8Array(await this.blob.slice(a, b).arrayBuffer());
  }
}
