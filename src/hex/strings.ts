/**
 * Streaming strings scanner (ASCII, UTF-8, UTF-16 LE/BE), category
 * classifier and text/CSV exporters. Pure logic, unit-testable in Node.
 *
 * State is kept across chunks, so strings crossing chunk boundaries are
 * emitted once and whole; a string is capped at 4096 characters and marked
 * as cut (the rest of a longer run is consumed without extra records).
 */
import type { ByteSource } from './source';

export type StringEncoding = 'ascii' | 'utf8' | 'utf16le' | 'utf16be';
export type StringCategory = 'url' | 'path' | 'config' | 'crypto' | 'boot' | 'version' | 'secret' | 'other';

export interface HexString {
  offset: number;
  /** Byte length of the run (may exceed the capped text). */
  length: number;
  encoding: StringEncoding;
  category: StringCategory;
  text: string;
  /** True when the original run was longer than 4096 characters. */
  truncated: boolean;
}

export type StringCategoryFilter = 'all' | StringCategory;

export const STRING_CATEGORIES: ReadonlyArray<{ id: StringCategoryFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'url', label: 'URLs and IPs' },
  { id: 'path', label: 'Paths' },
  { id: 'config', label: 'Config keys' },
  { id: 'crypto', label: 'Crypto and certificates' },
  { id: 'boot', label: 'Boot logs' },
  { id: 'version', label: 'Version strings' },
  { id: 'secret', label: 'Possible secrets' },
  { id: 'other', label: 'Other' },
];

export const STRING_ENCODINGS: ReadonlyArray<{ id: 'all' | StringEncoding; label: string }> = [
  { id: 'all', label: 'All encodings' },
  { id: 'ascii', label: 'ASCII' },
  { id: 'utf8', label: 'UTF-8' },
  { id: 'utf16le', label: 'UTF-16 LE' },
  { id: 'utf16be', label: 'UTF-16 BE' },
];

export const STRING_TEXT_CAP = 4096;
export const STRING_RESULT_CAP = 100_000;
const MIN_WINDOW_CHARS = 1;

export interface StringScanOptions {
  minLength?: number;
  maxStrings?: number;
  chunkSize?: number;
  onProgress?: (done: number, total: number, count: number) => void;
  cancelled?: () => boolean;
}

export interface StringScanOutcome {
  strings: HexString[];
  /** True when the result cap was reached or the scan was cancelled early. */
  truncated: boolean;
  cancelled: boolean;
  scanned: number;
  total: number;
  minLength: number;
}

const SECRET_RE =
  /(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key)\s*["']?\s*[:=]\s*["']?\S|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|\bsk-[A-Za-z0-9_-]{20,}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}|\bBearer\s+[A-Za-z0-9._~+/-]{12,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/i;
const CRYPTO_RE =
  /-----BEGIN [A-Z0-9 ]+-----|-----END [A-Z0-9 ]+-----|-----BEGIN PGP|\bssh-(?:rsa|dss|ed25519)\s+[A-Za-z0-9+/=]{16,}|\bMII[A-Za-z0-9+/]{24,}/;
const URL_RE =
  /(?:https?|ftp|file|wss?):\/\/\S+|\bwww\.[a-z0-9-]+(?:\.[a-z0-9-]+)+\b|\b(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}(?::\d{1,5})?\b/i;
const PATH_RE = /^(?:[A-Za-z]:[\\/]|\\\\|\/|\.{1,2}[\\/])[^\s]*$|^(?:usr|etc|var|home|bin|sbin|lib|opt|tmp|proc|sys|dev|mnt|srv)\/[^\s]*$/;
const BOOT_RE =
  /^\s*\[\s*\d+\.\d+\]|^(?:U-Boot|Linux version\b|Booting\b|Bootloader\b|BIOS\b|POST\b|init:|systemd(?:\[\d+\])?:|kernel:|dmesg\b|Starting\s|Started\s|Stopping\s|Failed to\s)/i;
const CONFIG_RE = /^\s*[A-Za-z_][\w.-]{0,63}\s*[:=]\s*\S/;
const VERSION_RE = /\b(?:version|ver)\s*[:=]?\s*v?\d+(?:\.\d+)+|\bv?\d+\.\d+(?:\.\d+)+(?:[-+._][A-Za-z0-9]+)*\b/i;

export function categorizeString(text: string): StringCategory {
  if (SECRET_RE.test(text)) return 'secret';
  if (CRYPTO_RE.test(text)) return 'crypto';
  if (URL_RE.test(text)) return 'url';
  if (PATH_RE.test(text)) return 'path';
  if (BOOT_RE.test(text)) return 'boot';
  if (CONFIG_RE.test(text)) return 'config';
  if (VERSION_RE.test(text)) return 'version';
  return 'other';
}

function isPrintableCodePoint(cp: number): boolean {
  if (!Number.isFinite(cp) || cp < 0x20) return false;
  if (cp === 0x7f || (cp >= 0x80 && cp <= 0x9f)) return false;
  if (cp >= 0xd800 && cp <= 0xdfff) return false;
  if (cp === 0xfffe || cp === 0xffff || cp > 0x10ffff) return false;
  return true;
}

function decodeUtf8(bytes: number[]): number | undefined {
  if (bytes.length === 2) return ((bytes[0]! & 0x1f) << 6) | (bytes[1]! & 0x3f);
  if (bytes.length === 3) return ((bytes[0]! & 0x0f) << 12) | ((bytes[1]! & 0x3f) << 6) | (bytes[2]! & 0x3f);
  if (bytes.length === 4) {
    return ((bytes[0]! & 0x07) << 18) | ((bytes[1]! & 0x3f) << 12) | ((bytes[2]! & 0x3f) << 6) | (bytes[3]! & 0x3f);
  }
  return undefined;
}

function utf8Expected(lead: number): number {
  if (lead <= 0xdf) return 2;
  if (lead <= 0xef) return 3;
  return 4;
}

interface RawString {
  offset: number;
  length: number;
  encoding: StringEncoding;
  text: string;
  truncated: boolean;
}

class StringScanner {
  private stopped = false;

  // ASCII / UTF-8 run state.
  private aStart = -1;
  private aEnd = 0;
  private aChars: string[] = [];
  private aCount = 0;
  private aCut = false;
  private aMulti = false;
  private pending: number[] = [];
  private pendingStart = 0;
  private pendingExpected = 0;

  // UTF-16 state (wide-char ASCII heuristic: one zero byte per code unit).
  private prevByte = -1;
  private prevOffset = -1;
  private uEnc: 'utf16le' | 'utf16be' | null = null;
  private uStart = 0;
  private uEnd = 0;
  private uChars: string[] = [];
  private uCount = 0;
  private uCut = false;

  constructor(
    private readonly minLength: number,
    private readonly emit: (raw: RawString) => void,
    private readonly isCancelled: () => boolean,
  ) {}

  private checkStopped(): boolean {
    if (this.stopped) return true;
    if (this.isCancelled()) {
      this.stopped = true;
      return true;
    }
    return false;
  }

  push(chunk: Uint8Array, baseOffset: number): void {
    if (this.checkStopped()) return;
    this.pushAscii(chunk, baseOffset);
    if (!this.checkStopped()) this.pushUtf16(chunk, baseOffset);
  }

  finish(): void {
    // An incomplete UTF-8 sequence at EOF is not part of any string.
    this.pending = [];
    this.pendingExpected = 0;
    this.finalizeAscii();
    this.finalizeUtf16();
  }

  private finalizeAscii(): void {
    if (this.aStart < 0) return;
    const raw: RawString = {
      offset: this.aStart,
      length: this.aEnd - this.aStart,
      encoding: this.aMulti ? 'utf8' : 'ascii',
      text: this.aChars.join(''),
      truncated: this.aCut,
    };
    const emit = this.aCount >= this.minLength;
    this.aStart = -1;
    this.aEnd = 0;
    this.aChars = [];
    this.aCount = 0;
    this.aCut = false;
    this.aMulti = false;
    if (emit) this.emit(raw);
  }

  private pushAscii(chunk: Uint8Array, baseOffset: number): void {
    for (let i = 0; i < chunk.length; i++) {
      if ((i & 0xfff) === 0 && this.checkStopped()) return;
      const global = baseOffset + i;
      let b = chunk[i]!;
      for (;;) {
        if (this.pendingExpected > 0) {
          let ok: boolean;
          if (this.pending.length === 1) {
            const lead = this.pending[0]!;
            let lo = 0x80;
            let hi = 0xbf;
            if (lead === 0xe0) lo = 0xa0;
            else if (lead === 0xed) hi = 0x9f;
            else if (lead === 0xf0) lo = 0x90;
            else if (lead === 0xf4) hi = 0x8f;
            ok = b >= lo && b <= hi;
          } else {
            ok = b >= 0x80 && b <= 0xbf;
          }
          if (!ok) {
            this.finalizeAscii();
            this.pending = [];
            this.pendingExpected = 0;
            // Reprocess this byte as a fresh printable ASCII byte or UTF-8 lead.
            if (b >= 0x20 && b <= 0x7e) {
              this.aStart = global;
              this.aEnd = global + 1;
              this.aChars = [String.fromCharCode(b)];
              this.aCount = 1;
              this.aCut = false;
              this.aMulti = false;
              break;
            }
            if (b >= 0xc2 && b <= 0xf4) {
              this.pending = [b];
              this.pendingStart = global;
              this.pendingExpected = utf8Expected(b);
              break;
            }
            break;
          }
          this.pending.push(b);
          if (this.pending.length === this.pendingExpected) {
            const cp = decodeUtf8(this.pending);
            const start = this.pendingStart;
            const end = global + 1;
            this.pending = [];
            this.pendingExpected = 0;
            if (cp !== undefined && isPrintableCodePoint(cp)) {
              if (this.aStart < 0) {
                this.aStart = start;
                this.aEnd = start;
                this.aChars = [];
                this.aCount = 0;
                this.aCut = false;
                this.aMulti = false;
              }
              this.aEnd = end;
              if (this.aCount < STRING_TEXT_CAP) {
                this.aChars.push(String.fromCodePoint(cp));
                this.aCount++;
              } else this.aCut = true;
              this.aMulti = true;
            } else {
              this.finalizeAscii();
            }
          }
          break;
        }
        if (b >= 0x20 && b <= 0x7e) {
          if (this.aStart < 0) {
            this.aStart = global;
            this.aEnd = global;
            this.aChars = [];
            this.aCount = 0;
            this.aCut = false;
            this.aMulti = false;
          }
          this.aEnd = global + 1;
          if (this.aCount < STRING_TEXT_CAP) {
            this.aChars.push(String.fromCharCode(b));
            this.aCount++;
          } else this.aCut = true;
          break;
        }
        if (b >= 0xc2 && b <= 0xf4) {
          this.pendingStart = global;
          this.pending = [b];
          this.pendingExpected = utf8Expected(b);
          break;
        }
        this.finalizeAscii();
        break;
      }
    }
  }

  private finalizeUtf16(): void {
    if (!this.uEnc) return;
    const raw: RawString = {
      offset: this.uStart,
      length: this.uEnd - this.uStart,
      encoding: this.uEnc,
      text: this.uChars.join(''),
      truncated: this.uCut,
    };
    const emit = this.uCount >= this.minLength;
    this.uEnc = null;
    this.uStart = 0;
    this.uEnd = 0;
    this.uChars = [];
    this.uCount = 0;
    this.uCut = false;
    if (emit) this.emit(raw);
  }

  private startUtf16(enc: 'utf16le' | 'utf16be', start: number, ch: string): void {
    this.uEnc = enc;
    this.uStart = start;
    this.uEnd = start;
    this.uChars = [];
    this.uCount = 0;
    this.uCut = false;
    this.appendUtf16(ch, start);
  }

  private appendUtf16(ch: string, start: number): void {
    this.uEnd = start + 2;
    if (this.uCount < STRING_TEXT_CAP) {
      this.uChars.push(ch);
      this.uCount++;
    } else this.uCut = true;
  }

  private pushUtf16(chunk: Uint8Array, baseOffset: number): void {
    for (let i = 0; i < chunk.length; i++) {
      if ((i & 0xfff) === 0 && this.checkStopped()) return;
      const b = chunk[i]!;
      if (this.prevOffset >= 0) {
        const start = this.prevOffset;
        const b0 = this.prevByte;
        const b1 = b;
        if (this.uEnc) {
          if (start === this.uEnd) {
            const enc = this.uEnc;
            let ch: string | undefined;
            if (enc === 'utf16le' && b1 === 0 && b0 >= 0x20 && b0 <= 0x7e) ch = String.fromCharCode(b0);
            else if (enc === 'utf16be' && b0 === 0 && b1 >= 0x20 && b1 <= 0x7e) ch = String.fromCharCode(b1);
            if (ch !== undefined) {
              this.appendUtf16(ch, start);
              this.prevByte = b;
              this.prevOffset = baseOffset + i;
              continue;
            }
            this.finalizeUtf16();
            // Fall through to test the other encoding at the same start.
          } else if (start === this.uEnd - 1) {
            // Second byte of the pair just consumed; no new pair starts here.
            this.prevByte = b;
            this.prevOffset = baseOffset + i;
            continue;
          } else if (start < this.uEnd) {
            this.prevByte = b;
            this.prevOffset = baseOffset + i;
            continue;
          } else {
            this.finalizeUtf16();
          }
        }
        if (b1 === 0 && b0 >= 0x20 && b0 <= 0x7e) {
          this.startUtf16('utf16le', start, String.fromCharCode(b0));
        } else if (b0 === 0 && b1 >= 0x20 && b1 <= 0x7e) {
          this.startUtf16('utf16be', start, String.fromCharCode(b1));
        }
      }
      this.prevByte = b;
      this.prevOffset = baseOffset + i;
    }
  }
}

/** Strip characters that can break naive text exports; CSV escaping is separate. */
export function cleanStringText(text: string): string {
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
}

/** CSV cell escape, including spreadsheet formula protection. */
export function csvCell(value: string | number): string {
  let s = String(value);
  if (/^[=+\-@]/.test(s)) s = "'" + s;
  if (/[",\r\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
  return s;
}

export function formatHexOffset(offset: number): string {
  return '0x' + offset.toString(16).toUpperCase().padStart(8, '0');
}

export function formatStringsCsv(strings: readonly HexString[]): string {
  const rows = ['offset,address,length,encoding,category,text'];
  for (const s of strings) {
    const text = s.text + (s.truncated ? '… [cut]' : '');
    rows.push(
      [formatHexOffset(s.offset), '—', s.length, s.encoding, s.category, text].map((v) => csvCell(v)).join(','),
    );
  }
  return rows.join('\r\n') + '\r\n';
}

export function formatStringsText(strings: readonly HexString[]): string {
  const rows = ['Offset\tAddress\tLength\tEncoding\tCategory\tText'];
  for (const s of strings) {
    const text = s.text + (s.truncated ? '… [cut]' : '');
    rows.push([formatHexOffset(s.offset), '—', String(s.length), s.encoding, s.category, text].join('\t'));
  }
  return rows.join('\n') + '\n';
}

/** Scan all four encodings over a ByteSource without loading the whole file. */
export async function scanStrings(source: ByteSource, opts: StringScanOptions = {}): Promise<StringScanOutcome> {
  const total = source.length;
  const minLength = Math.max(MIN_WINDOW_CHARS, Math.min(STRING_TEXT_CAP, Math.floor(opts.minLength ?? 4)));
  const maxStrings = Math.max(1, Math.min(STRING_RESULT_CAP, Math.floor(opts.maxStrings ?? STRING_RESULT_CAP)));
  const chunkSize = Math.max(1, Math.floor(opts.chunkSize ?? 2 * 1024 * 1024));
  const strings: HexString[] = [];
  let truncated = false;
  let cancelled = false;
  let scanned = 0;
  let stopped = false;
  const cancelledFn = (): boolean => {
    if (opts.cancelled?.()) return true;
    return stopped;
  };
  const scanner = new StringScanner(
    minLength,
    (raw) => {
      if (stopped) return;
      if (strings.length >= maxStrings) {
        truncated = true;
        stopped = true;
        return;
      }
      strings.push({
        offset: raw.offset,
        length: raw.length,
        encoding: raw.encoding,
        category: categorizeString(raw.text),
        text: raw.text,
        truncated: raw.truncated,
      });
      if (strings.length >= maxStrings) {
        truncated = true;
        stopped = true;
      }
    },
    cancelledFn,
  );
  let offset = 0;
  while (offset < total) {
    if (opts.cancelled?.() || stopped) {
      cancelled = opts.cancelled?.() ?? false;
      if (stopped) truncated = true;
      break;
    }
    const end = Math.min(total, offset + chunkSize);
    const chunk = await source.read(offset, end);
    if (!chunk.length) break;
    scanner.push(chunk, offset);
    offset += chunk.length;
    scanned = offset;
    opts.onProgress?.(scanned, total, strings.length);
    if (stopped) {
      truncated = true;
      break;
    }
  }
  if (!stopped && offset >= total) {
    scanner.finish();
    opts.onProgress?.(scanned, total, strings.length);
  }
  strings.sort((a, b) => a.offset - b.offset || a.length - b.length || a.encoding.localeCompare(b.encoding));
  return { strings, truncated, cancelled, scanned, total, minLength };
}
