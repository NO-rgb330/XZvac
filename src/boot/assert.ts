const REQUIRED: ReadonlyArray<[name: string, ok: () => boolean]> = [
  ['OPFS', () => typeof navigator.storage?.getDirectory === 'function'],
  ['IndexedDB', () => 'indexedDB' in self],
  ['Web Workers', () => typeof Worker === 'function'],
  ['Web Locks', () => 'locks' in navigator],
  ['Service Worker', () => 'serviceWorker' in navigator],
  ['OffscreenCanvas', () => typeof OffscreenCanvas === 'function'],
  ['createImageBitmap', () => typeof createImageBitmap === 'function'],
  ['CompressionStream', () => typeof CompressionStream === 'function'],
];

export function missingFeatures(): string[] {
  return REQUIRED.filter(([, ok]) => !ok()).map(([name]) => name);
}

/** A plain-text friendly fatal message for the splash area, with no terminal required. */
export function fatalMessage(missing: string[]): string {
  const lines = ['XZvac needs a recent version of Google Chrome.', `Missing: ${missing.join(', ')}`];
  if (location.protocol === 'file:') {
    lines.push('', 'XZvac was opened straight from a file. It needs the hosted https:// address (GitHub Pages).');
  }
  return lines.join('\n');
}
