const at = (b: Uint8Array, offset: number, text: string) =>
  b.length >= offset + text.length && [...text].every((c, i) => b[offset + i] === c.charCodeAt(0));

/** Detect a file type from its first bytes. Header only; never decodes the file. */
export function sniff(b: Uint8Array): string | undefined {
  if (at(b, 0, '\x89PNG\r\n\x1a\n')) return 'image/png';
  if (at(b, 0, '\xff\xd8\xff')) return 'image/jpeg';
  if (at(b, 0, 'GIF87a') || at(b, 0, 'GIF89a')) return 'image/gif';
  if (at(b, 0, 'RIFF') && at(b, 8, 'WEBP')) return 'image/webp';
  if (at(b, 0, 'RIFF') && at(b, 8, 'WAVE')) return 'audio/wav';
  if (at(b, 0, 'RIFF') && at(b, 8, 'AVI ')) return 'video/x-msvideo';
  if (at(b, 4, 'ftyp')) {
    const brand = String.fromCharCode(...b.subarray(8, 12));
    if (brand === 'avif' || brand === 'avis') return 'image/avif';
    if (brand === 'heic' || brand === 'heix' || brand === 'mif1' || brand === 'msf1') return 'image/heic';
    if (brand === 'M4A ' || brand === 'M4B ') return 'audio/mp4';
    if (brand === 'qt  ') return 'video/quicktime';
    return 'video/mp4';
  }
  if (at(b, 0, '\x1aE\xdf\xa3')) {
    const head = String.fromCharCode(...b.subarray(0, Math.min(b.length, 64)));
    return head.includes('webm') ? 'video/webm' : 'video/x-matroska';
  }
  if (at(b, 0, '%PDF-')) return 'application/pdf';
  if (at(b, 0, 'PK\x03\x04')) return 'application/zip';
  if (at(b, 0, 'ID3') || (b[0] === 0xff && (b[1]! & 0xe0) === 0xe0)) return 'audio/mpeg';
  if (at(b, 0, 'OggS')) return 'audio/ogg';
  if (at(b, 0, 'fLaC')) return 'audio/flac';
  if (at(b, 0, 'BM')) return 'image/bmp';
  if (at(b, 0, 'SQLite format 3')) return 'application/x-sqlite3';
  return undefined;
}

const EXT_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  ico: 'image/x-icon',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
  mov: 'video/quicktime',
  avi: 'video/x-msvideo',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  flac: 'audio/flac',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  txt: 'text/plain',
  md: 'text/markdown',
  log: 'text/plain',
  csv: 'text/csv',
  json: 'application/json',
  xml: 'application/xml',
  html: 'text/html',
  htm: 'text/html',
  css: 'text/css',
  js: 'text/javascript',
  mjs: 'text/javascript',
  ts: 'text/x-typescript',
  tsx: 'text/x-typescript',
  jsx: 'text/javascript',
  c: 'text/x-c',
  h: 'text/x-c',
  cpp: 'text/x-c++',
  py: 'text/x-python',
  rs: 'text/x-rust',
  go: 'text/x-go',
  java: 'text/x-java',
  sh: 'text/x-shellscript',
  bat: 'text/plain',
  cmd: 'text/plain',
  ps1: 'text/plain',
  ini: 'text/plain',
  cfg: 'text/plain',
  yml: 'text/yaml',
  yaml: 'text/yaml',
  toml: 'text/plain',
  sql: 'application/sql',
  pdf: 'application/pdf',
  zip: 'application/zip',
  xzc: 'text/plain',
};

export function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

export function mimeFromName(name: string): string {
  return EXT_MIME[extensionOf(name)] ?? 'application/octet-stream';
}

const TEXT_EXT = new Set(Object.keys(EXT_MIME).filter((k) => EXT_MIME[k]!.startsWith('text/') || ['json', 'xml', 'yml', 'yaml', 'sql', 'toml', 'ini', 'cfg', 'csv', 'xzc'].includes(k)));

export function looksTextualByName(name: string): boolean {
  return TEXT_EXT.has(extensionOf(name));
}

export function isTextMime(mime: string): boolean {
  return mime.startsWith('text/') || /^(application\/(json|xml|javascript|sql|x-sh|x-shellscript|x-python|x-yaml))/.test(mime);
}

export function isImageMime(mime: string): boolean {
  return mime.startsWith('image/');
}

export function isVideoMime(mime: string): boolean {
  return mime.startsWith('video/');
}

export function isAudioMime(mime: string): boolean {
  return mime.startsWith('audio/');
}

/** Human description used by `info` and preview. */
export function describeMime(mime: string): string {
  const map: Record<string, string> = {
    'image/png': 'PNG image',
    'image/jpeg': 'JPEG image',
    'image/gif': 'GIF image',
    'image/webp': 'WebP image',
    'image/avif': 'AVIF image',
    'image/svg+xml': 'SVG image',
    'image/bmp': 'BMP image',
    'video/mp4': 'MP4 video',
    'video/webm': 'WebM video',
    'video/quicktime': 'QuickTime video',
    'video/x-matroska': 'Matroska video',
    'audio/mpeg': 'MP3 audio',
    'audio/wav': 'WAV audio',
    'audio/ogg': 'Ogg audio',
    'audio/flac': 'FLAC audio',
    'audio/mp4': 'MP4 audio',
    'application/pdf': 'PDF document',
    'application/zip': 'ZIP archive',
    'application/json': 'JSON text',
    'text/plain': 'Plain text',
    'text/html': 'HTML text',
    'text/markdown': 'Markdown text',
    'text/csv': 'CSV text',
    'application/octet-stream': 'Unknown binary data',
  };
  return map[mime] ?? mime;
}

/**
 * First 4 KB binary check. A NUL byte or a high share of undecodable bytes means binary.
 */
export function looksBinary(bytes: Uint8Array): boolean {
  const n = Math.min(bytes.length, 4096);
  let suspicious = 0;
  for (let i = 0; i < n; i++) {
    const b = bytes[i]!;
    if (b === 0) return true;
    if (b < 7 || (b > 13 && b < 32 && b !== 27)) suspicious++;
  }
  return n > 0 && suspicious / n > 0.1;
}
