import { sniff, describeMime, extensionOf } from './sniff';

export interface Probe {
  /** MIME detected from content, if any. */
  detected?: string;
  /** MIME from the file extension, if known. */
  byName: string;
  /** Human description, e.g. "JPEG image". */
  kind: string;
  width?: number;
  height?: number;
  details: string[];
  warnings: string[];
}

const u16be = (b: Uint8Array, o: number) => ((b[o] ?? 0) << 8) | (b[o + 1] ?? 0);
const u16le = (b: Uint8Array, o: number) => (b[o] ?? 0) | ((b[o + 1] ?? 0) << 8);
const u32be = (b: Uint8Array, o: number) => ((b[o] ?? 0) * 0x1000000 + ((b[o + 1] ?? 0) << 16) + ((b[o + 2] ?? 0) << 8) + (b[o + 3] ?? 0)) >>> 0;
const u32le = (b: Uint8Array, o: number) => ((b[o] ?? 0) | ((b[o + 1] ?? 0) << 8) | ((b[o + 2] ?? 0) << 16) | ((b[o + 3] ?? 0) << 24)) >>> 0;
const u24le = (b: Uint8Array, o: number) => (b[o] ?? 0) | ((b[o + 1] ?? 0) << 8) | ((b[o + 2] ?? 0) << 16);
const ascii = (b: Uint8Array, o: number, n: number) => String.fromCharCode(...b.subarray(o, o + n));
const fourcc = (b: Uint8Array, o: number) => ascii(b, o, 4).replace(/[^\x20-\x7e]/g, '.');

export function mimeByName(name: string): string {
  const ext = extensionOf(name);
  const map: Record<string, string> = {
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif',
    bmp: 'image/bmp', svg: 'image/svg+xml', ico: 'image/x-icon', mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm',
    mkv: 'video/x-matroska', mov: 'video/quicktime', avi: 'video/x-msvideo', mp3: 'audio/mpeg', wav: 'audio/wav',
    ogg: 'audio/ogg', flac: 'audio/flac', m4a: 'audio/mp4', pdf: 'application/pdf', zip: 'application/zip',
    txt: 'text/plain', json: 'application/json', html: 'text/html', htm: 'text/html',
  };
  return map[ext] ?? 'application/octet-stream';
}

function parsePng(h: Uint8Array, file: Blob | undefined, tail: Uint8Array | undefined, p: Probe): void {
  if (h.length < 33) return;
  if (ascii(h, 12, 4) === 'IHDR') {
    p.width = u32be(h, 16);
    p.height = u32be(h, 20);
    const depth = h[24] ?? 0;
    const color = h[25] ?? 0;
    const names: Record<number, string> = { 0: 'greyscale', 2: 'RGB', 3: 'indexed', 4: 'greyscale+alpha', 6: 'RGBA' };
    p.details.push(`PNG ${depth}-bit ${names[color] ?? `colour type ${color}`}`);
  }
  if (file && tail && tail.length >= 12) {
    // IEND: length 0, "IEND", CRC
    let found = false;
    for (let i = tail.length - 12; i >= 0; i--) {
      if (tail[i] === 0 && tail[i + 1] === 0 && tail[i + 2] === 0 && tail[i + 3] === 0 && ascii(tail, i + 4, 4) === 'IEND') {
        if (i + 12 === tail.length) found = true;
      }
    }
    if (!found) p.warnings.push('PNG has no IEND at the end; the file may be truncated.');
  }
}

function parseJpeg(h: Uint8Array, p: Probe): void {
  let i = 2;
  while (i + 9 < h.length) {
    if (h[i] !== 0xff) {
      i++;
      continue;
    }
    const marker = h[i + 1]!;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) break;
    const len = u16be(h, i + 2);
    if (len < 2) break;
    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof && i + 9 < h.length) {
      p.height = u16be(h, i + 5);
      p.width = u16be(h, i + 7);
      p.details.push(`JPEG ${h[i + 4] ?? 8}-bit, ${h[i + 9] ?? 0} component(s)`);
      break;
    }
    i += 2 + len;
  }
  if (p.width === undefined) p.warnings.push('JPEG dimensions not found (EXIF or unusual encoding).');
}

function parseWebp(h: Uint8Array, p: Probe): void {
  const four = ascii(h, 12, 4);
  p.details.push(`WebP ${four} chunk`);
  if (four === 'VP8X' && h.length >= 30) {
    p.width = u24le(h, 24) + 1;
    p.height = u24le(h, 27) + 1;
  } else if (four === 'VP8 ' && h.length >= 30) {
    p.width = u16le(h, 26) & 0x3fff;
    p.height = u16le(h, 28) & 0x3fff;
  } else if (four === 'VP8L' && h.length >= 25) {
    const bits = u32le(h, 21);
    p.width = (bits & 0x3fff) + 1;
    p.height = ((bits >> 14) & 0x3fff) + 1;
  }
}

function parseWav(h: Uint8Array, file: Blob | undefined, p: Probe): void {
  if (file) {
    const declared = u32le(h, 4) + 8;
    if (declared > file.size) p.warnings.push(`WAV header declares ${declared} bytes but the file has ${file.size}. It may be truncated.`);
  }
  if (ascii(h, 12, 4) === 'WAVE') {
    let i = 12;
    while (i + 8 <= h.length) {
      const id = ascii(h, i, 4);
      const size = u32le(h, i + 4);
      if (id === 'fmt ' && i + 24 <= h.length) {
        const format = u16le(h, i + 8);
        const channels = u16le(h, i + 10);
        const rate = u32le(h, i + 12);
        const bits = u16le(h, i + 22);
        p.details.push(`${format === 1 ? 'PCM' : format === 3 ? 'float' : `format ${format}`} ${bits}-bit, ${channels} channel(s), ${rate} Hz`);
      }
      if (id === 'data') {
        p.details.push(`data ${size} bytes${p.details.length ? `, about ${(size / Math.max(1, sampleRate(h) ?? 1) / Math.max(1, channelsOf(h) ?? 1) / 2).toFixed(1)} s` : ''}`);
        break;
      }
      i += 8 + size + (size & 1);
      if (i > 4096) break;
    }
  }
}

function sampleRate(h: Uint8Array): number | undefined {
  let i = 12;
  while (i + 24 <= h.length) {
    const id = ascii(h, i, 4);
    const size = u32le(h, i + 4);
    if (id === 'fmt ') return u32le(h, i + 12);
    i += 8 + size + (size & 1);
  }
  return undefined;
}

function channelsOf(h: Uint8Array): number | undefined {
  let i = 12;
  while (i + 24 <= h.length) {
    const id = ascii(h, i, 4);
    const size = u32le(h, i + 4);
    if (id === 'fmt ') return u16le(h, i + 10);
    i += 8 + size + (size & 1);
  }
  return undefined;
}

/** Read only headers (and a small tail for PNG). Never decodes pixels. */
export async function probeFile(file: Blob, name: string): Promise<Probe> {
  const header = new Uint8Array(await file.slice(0, 256 * 1024).arrayBuffer());
  const tail = new Uint8Array(await file.slice(Math.max(0, file.size - 32)).arrayBuffer());
  const detected = sniff(header);
  const byName = mimeByName(name);
  const p: Probe = {
    ...(detected ? { detected } : {}),
    byName,
    kind: describeMime(detected ?? byName),
    details: [],
    warnings: [],
  };
  if (!detected) {
    const ext = extensionOf(name);
    if (ext) p.details.push(`No known signature; type guessed from '.${ext}'.`);
    return p;
  }
  if (p.byName !== 'application/octet-stream' && p.byName !== detected && !(p.byName === 'video/mp4' && detected === 'audio/mp4')) {
    p.warnings.push(`The contents look like ${describeMime(detected)} but the name ends in '.${extensionOf(name)}'.`);
  }
  switch (detected) {
    case 'image/png':
      parsePng(header, file, tail, p);
      if (file.size < 57) p.warnings.push('PNG is very small; it may be truncated.');
      break;
    case 'image/jpeg':
      parseJpeg(header, p);
      break;
    case 'image/gif':
      if (header.length >= 10) {
        p.width = u16le(header, 6);
        p.height = u16le(header, 8);
        p.details.push(ascii(header, 0, 6));
      }
      break;
    case 'image/webp':
      parseWebp(header, p);
      if (header.length >= 16) {
        const declared = u32le(header, 4) + 8;
        if (declared > file.size) p.warnings.push(`RIFF header declares ${declared} bytes but the file has ${file.size}. It may be truncated.`);
      }
      break;
    case 'image/bmp':
      if (header.length >= 30) {
        p.width = Math.abs(u32le(header, 18) | 0);
        p.height = Math.abs(u32le(header, 22) | 0);
        p.details.push(`${u16le(header, 28)}-bit BMP`);
      }
      break;
    case 'audio/wav':
      parseWav(header, file, p);
      break;
    case 'video/mp4': {
      if (header.length >= 12) {
        const brand = ascii(header, 8, 4);
        p.details.push(`ISO BMFF brand '${brand.trim()}'`);
        if (brand === 'qt  ') p.detected = 'video/quicktime';
      }
      break;
    }
    case 'video/webm':
    case 'video/x-matroska':
      p.details.push(detected === 'video/webm' ? 'WebM (EBML) container' : 'Matroska (EBML) container');
      break;
    case 'application/zip':
      if (header.length >= 8) p.details.push(`first entry method ${u16le(header, 8)}`);
      break;
    case 'audio/mpeg':
      p.details.push(ascii(header, 0, 3) === 'ID3' ? 'ID3 tag' : 'MPEG audio frame');
      break;
    case 'audio/flac':
      p.details.push('FLAC stream');
      break;
    case 'audio/ogg':
      p.details.push(ascii(header, 0, 4));
      break;
    default:
      break;
  }
  void fourcc;
  return p;
}
