/** Pure formatting helpers shared by the hex terminal commands. */
import type { EntropyMapData } from './entropy';
import { entropyLabel } from './entropy';
import type { Finding } from './signatures/types';
import { formatHexOffset } from './strings';
import { formatOffset, hexByte, textChar } from './view';

export const HEXDUMP_MAX_BYTES = 64 * 1024;

/** Format bytes as classic 16-byte hexdump rows with an ASCII gutter. */
export function formatHexdump(bytes: Uint8Array, baseOffset: number): string {
  const digits = Math.max(8, Math.ceil(Math.max(1, baseOffset + bytes.length).toString(16).length / 2) * 2);
  const lines: string[] = [];
  for (let at = 0; at < bytes.length; at += 16) {
    const row = bytes.subarray(at, Math.min(bytes.length, at + 16));
    let hex = '';
    let text = '';
    for (let i = 0; i < 16; i++) {
      if (i === 8) hex += ' ';
      if (i < row.length) {
        hex += hexByte(row[i]!) + ' ';
        text += textChar(row[i]!);
      } else {
        hex += '   ';
      }
    }
    lines.push(`${formatOffset(baseOffset + at, digits)}  ${hex} |${text}|`);
  }
  return lines.join('\n') + (lines.length ? '\n' : '');
}

/** Small ASCII entropy graph over the map bins (mean and max per bin). */
export function formatEntropyGraph(map: EntropyMapData, fileLength: number, width = 24): string {
  const lines: string[] = [];
  if (map.windows === 0 || map.bins === 0) {
    return 'Entropy: the file is empty (0 bytes).\n';
  }
  lines.push(
    `Entropy map: ${map.windows} window${map.windows === 1 ? '' : 's'} of ${map.windowSize} bytes, ${map.bins} bin${map.bins === 1 ? '' : 's'}, 0-8 bits/byte`,
  );
  const w = Math.max(8, Math.min(64, Math.floor(width)));
  for (let i = 0; i < map.bins; i++) {
    const mean = map.mean[i] ?? 0;
    const max = map.max[i] ?? 0;
    const filled = Math.max(0, Math.min(w, Math.round((mean / 8) * w)));
    const bar = '#'.repeat(filled) + '-'.repeat(w - filled);
    const start = Math.floor((i / Math.max(1, map.bins)) * fileLength);
    lines.push(
      `${formatOffset(start, 8)} |${bar}| ${mean.toFixed(2)} max ${max.toFixed(2)} bits/byte, ${entropyLabel(mean)}`,
    );
  }
  return lines.join('\n') + '\n';
}

/** One compact result line for `scan`. */
export function formatFindingLine(f: Finding): string {
  const size = f.length !== undefined ? ` size=${f.length}` : '';
  const meta = Object.entries(f.meta)
    .slice(0, 6)
    .map(([k, v]) => `${k}=${v}`)
    .join(', ');
  const reason = f.reasons.length ? `  (${f.reasons.join('; ')})` : '';
  return `${formatHexOffset(f.offset)}  ${f.confidence.padEnd(6)}  ${f.type}${size}${meta ? `  ${meta}` : ''}${reason}`;
}
