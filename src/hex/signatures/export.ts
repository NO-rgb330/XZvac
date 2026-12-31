/** Finding formatting, JSON/CSV export and safe carving helpers. */
import { csvCell, formatHexOffset } from '../strings';
import type { Finding } from './types';
export { carveName, carveRange } from './carve';

export function findingEnd(finding: Finding): number | undefined {
  return finding.length === undefined ? undefined : finding.offset + finding.length;
}

export function findingSize(finding: Finding): string {
  if (finding.length === undefined) return '—';
  const n = finding.length;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** One-line details column: reasons followed by meta key=value pairs. */
export function findingDetails(finding: Finding): string {
  const parts = [...finding.reasons];
  for (const [k, v] of Object.entries(finding.meta)) parts.push(`${k}=${v}`);
  return parts.join('; ');
}

/** Full plain-text summary used by Copy details. */
export function findingSummary(finding: Finding): string {
  const lines = [
    `Type: ${finding.type}`,
    `Offset: 0x${finding.offset.toString(16).toUpperCase()} (${finding.offset})`,
    `End: ${finding.length === undefined ? 'unknown' : `0x${(finding.offset + finding.length).toString(16).toUpperCase()} (${finding.offset + finding.length})`}`,
    `Size: ${finding.length === undefined ? 'unknown' : `${finding.length} bytes`}`,
    `Confidence: ${finding.confidence}`,
    'Reasons:',
    ...finding.reasons.map((r) => `  - ${r}`),
  ];
  const meta = Object.entries(finding.meta);
  if (meta.length) {
    lines.push('Meta:');
    for (const [k, v] of meta) lines.push(`  ${k}: ${v}`);
  }
  return lines.join('\n') + '\n';
}

export function findingsToJson(findings: readonly Finding[]): string {
  return JSON.stringify(findings, null, 2) + '\n';
}

export function findingsToCsv(findings: readonly Finding[]): string {
  const rows = ['offset,end,size,type,confidence,details,meta'];
  for (const f of findings) {
    const end = findingEnd(f);
    const row = [
      formatHexOffset(f.offset),
      end === undefined ? '—' : formatHexOffset(end),
      f.length === undefined ? '—' : String(f.length),
      f.type,
      f.confidence,
      f.reasons.join('; '),
      JSON.stringify(f.meta),
    ].map((v) => csvCell(v));
    rows.push(row.join(','));
  }
  return rows.join('\r\n') + '\r\n';
}


