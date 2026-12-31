/** Safe carving helpers kept free of unrelated imports so the hot hex tab stays small. */
import type { Finding } from './types';

/** Safely derived download name; never lets header text choose a folder. */
export function carveName(finding: Finding): string {
  const rawName = typeof finding.meta.name === 'string' ? finding.meta.name.trim() : '';
  let raw = rawName || finding.type.toLowerCase() || 'carved';
  raw = raw
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, '_')
    .replace(/\.{2,}/g, '.')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '');
  if (!raw || raw === '.' || raw === '..') raw = 'carved';
  if (raw.length > 80) raw = raw.slice(0, 80).trim().replace(/[. ]+$/g, '');
  if (!raw) raw = 'carved';
  if (!/\.[A-Za-z0-9]{1,10}$/.test(raw)) raw += '.bin';
  return raw;
}

export function carveRange(offset: number, length: number | undefined, fileLength: number): { start: number; end: number } | undefined {
  const start = Math.max(0, Math.min(offset, fileLength));
  if (length === undefined) return undefined;
  const end = Math.min(fileLength, start + Math.max(0, length));
  return end > start ? { start, end } : undefined;
}
