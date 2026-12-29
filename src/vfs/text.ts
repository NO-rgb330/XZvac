import { looksBinary } from '../media/sniff';

export interface DecodedText {
  /** Always normalised to \n line endings, without a byte-order mark. */
  text: string;
  eol: '\n' | '\r\n';
  bom: boolean;
  validUtf8: boolean;
  binary: boolean;
}

export function decodeTextBytes(bytes: Uint8Array): DecodedText {
  const binary = looksBinary(bytes);
  let bom = false;
  let body = bytes;
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    bom = true;
    body = bytes.subarray(3);
  }
  let validUtf8 = true;
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(body);
  } catch {
    validUtf8 = false;
    text = new TextDecoder('utf-8', { fatal: false }).decode(body);
  }
  let crlf = 0;
  let lf = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      if (i > 0 && text.charCodeAt(i - 1) === 13) crlf++;
      else lf++;
    }
  }
  const eol: '\n' | '\r\n' = crlf > lf ? '\r\n' : '\n';
  const normalised = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  return { text: normalised, eol, bom, validUtf8, binary };
}

export function encodeText(text: string, eol: '\n' | '\r\n' = '\n', bom = false): Uint8Array {
  const body = eol === '\r\n' ? text.replace(/\n/g, '\r\n') : text;
  const enc = new TextEncoder().encode(body);
  if (!bom) return enc;
  const out = new Uint8Array(enc.length + 3);
  out.set([0xef, 0xbb, 0xbf], 0);
  out.set(enc, 3);
  return out;
}

/** Decode a whole chunk that may end in the middle of a multi-byte character. */
export function decodeLossy(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}
