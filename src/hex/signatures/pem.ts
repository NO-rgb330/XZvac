import type { ByteSource } from '../source';
import { makeFinding, type FieldRange, type Finding, type Signature, type VerifyContext } from './types';

const MAGIC = Uint8Array.from('-----BEGIN ', (c) => c.charCodeAt(0));
const FIELDS: FieldRange[] = [
  { name: 'begin marker', offset: 0, size: 11 },
  { name: 'label', offset: 11, size: 0 },
];

function labelOf(header: Uint8Array): { label: string; headerLength: number } | undefined {
  if (header.length < 16 || !MAGIC.every((b, i) => header[i] === b)) return undefined;
  let end = -1;
  for (let i = 11; i + 5 <= header.length; i++) {
    const c = header[i]!;
    if (c === 10 || c === 13) break;
    if (c === 0x2d && header[i + 1] === 0x2d && header[i + 2] === 0x2d && header[i + 3] === 0x2d && header[i + 4] === 0x2d) {
      end = i;
      break;
    }
  }
  if (end < 0) return undefined;
  const label = String.fromCharCode(...header.subarray(11, end)).trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9 ]{0,62}$/.test(label)) return undefined;
  return { label, headerLength: end + 5 };
}

function pemType(label: string): string {
  if (/PRIVATE KEY/i.test(label)) return 'PEM private key';
  if (/CERTIFICATE/i.test(label)) return 'PEM certificate';
  if (/PUBLIC KEY/i.test(label)) return 'PEM public key';
  return `PEM ${label.toLowerCase()}`;
}

export const pemSignature: Signature = {
  id: 'pem',
  magic: MAGIC,
  magicOffset: 0,
  headerBytes: 128,
  fields(header) {
    const parsed = labelOf(header);
    return parsed ? [FIELDS[0]!, { name: 'label', offset: 11, size: parsed.headerLength - 16 }] : FIELDS.slice();
  },
  validate(header, offset) {
    if (header.length < 11 || !MAGIC.every((b, i) => header[i] === b)) return null;
    const parsed = labelOf(header);
    if (!parsed) {
      return makeFinding(offset, 'PEM text', 'low', ['PEM BEGIN magic matched', 'incomplete or invalid BEGIN line'], {});
    }
    const { label, headerLength } = parsed;
    const finding = makeFinding(offset, pemType(label), 'medium', ['PEM BEGIN line found', `label: ${label}`], { label });
    finding.headerLength = headerLength;
    finding.fields = [
      { name: 'begin marker', offset: 0, size: 11 },
      { name: 'label', offset: 11, size: Math.max(0, headerLength - 16) },
    ];
    return finding;
  },
  async verifyData(source: ByteSource, finding: Finding, _header, ctx?: VerifyContext): Promise<Finding | null> {
    const label = String(finding.meta.label ?? '');
    if (!label) return finding;
    const marker = `-----END ${label}-----`;
    const decoder = new TextDecoder('latin1');
    let carry = '';
    let pos = finding.offset;
    let endStart = -1;
    while (pos < source.length) {
      if (ctx?.cancelled?.()) return null;
      const end = Math.min(source.length, pos + 65536);
      const bytes = await source.read(pos, end);
      if (!bytes.length) break;
      const text = carry + decoder.decode(bytes, { stream: end < source.length });
      const idx = text.indexOf(marker);
      if (idx >= 0) {
        endStart = pos - carry.length + idx;
        break;
      }
      carry = text.slice(-(marker.length - 1));
      pos = end;
    }
    if (endStart < 0) {
      finding.confidence = 'low';
      finding.reasons = ['PEM BEGIN line found', `label: ${label}`, 'no matching END line found'];
      return finding;
    }
    const markerEnd = endStart + marker.length;
    finding.confidence = 'high';
    finding.length = markerEnd - finding.offset;
    finding.reasons = ['PEM BEGIN line found', `label: ${label}`, 'matching END line found'];
    finding.meta = { ...finding.meta, endOffset: markerEnd };
    finding.fields = (finding.fields ?? []).concat({ name: 'end line', offset: endStart - finding.offset, size: marker.length });
    return finding;
  },
};
