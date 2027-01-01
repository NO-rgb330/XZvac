/** Bookmarked byte ranges with a name, note and colour. */

export const BOOKMARK_COLOURS = [
  { id: 'yellow', label: 'Yellow', hex: '#e5c07b' },
  { id: 'green', label: 'Green', hex: '#7ec699' },
  { id: 'blue', label: 'Blue', hex: '#61afef' },
  { id: 'purple', label: 'Purple', hex: '#c678dd' },
  { id: 'red', label: 'Red', hex: '#e06c75' },
  { id: 'orange', label: 'Orange', hex: '#d19a66' },
] as const;

export type BookmarkColour = (typeof BOOKMARK_COLOURS)[number]['id'];
export const BOOKMARK_COLOUR_IDS = BOOKMARK_COLOURS.map((c) => c.id) as BookmarkColour[];

export const MAX_BOOKMARKS = 5000;
export const MAX_BOOKMARK_NAME = 120;
export const MAX_BOOKMARK_NOTE = 2000;

export interface Bookmark {
  id: string;
  /** First byte of the range. */
  offset: number;
  /** Range length in bytes (always at least 1). */
  length: number;
  name: string;
  note: string;
  colour: BookmarkColour;
}

export function isBookmarkColour(value: unknown): value is BookmarkColour {
  return typeof value === 'string' && (BOOKMARK_COLOUR_IDS as string[]).includes(value);
}

export function bookmarkColourHex(colour: BookmarkColour): string {
  return BOOKMARK_COLOURS.find((c) => c.id === colour)?.hex ?? BOOKMARK_COLOURS[0].hex;
}

export function bookmarkEnd(bm: Bookmark): number {
  return bm.offset + bm.length;
}

export function bookmarkContains(bm: Bookmark, offset: number): boolean {
  return offset >= bm.offset && offset < bm.offset + bm.length;
}

/**
 * Narrowest bookmark containing the offset (ties broken by the later one).
 * Used for hover labels and the current-bookmark indicator.
 */
export function findBookmarkAt(bookmarks: readonly Bookmark[], offset: number): Bookmark | undefined {
  let best: Bookmark | undefined;
  for (const bm of bookmarks) {
    if (!bookmarkContains(bm, offset)) continue;
    if (!best || bm.length <= best.length) best = bm;
  }
  return best;
}

export function sortBookmarks(bookmarks: readonly Bookmark[]): Bookmark[] {
  return [...bookmarks].sort((a, b) => a.offset - b.offset || a.length - b.length || a.name.localeCompare(b.name));
}

export function addBookmark(list: readonly Bookmark[], bookmark: Bookmark): Bookmark[] {
  if (list.length >= MAX_BOOKMARKS) throw new Error(`A file can have at most ${MAX_BOOKMARKS} bookmarks.`);
  if (list.some((b) => b.id === bookmark.id)) throw new Error('A bookmark with that id already exists.');
  return sortBookmarks([...list, bookmark]);
}

export function removeBookmark(list: readonly Bookmark[], id: string): Bookmark[] {
  return list.filter((b) => b.id !== id);
}

let idCounter = 0;

export function newBookmarkId(): string {
  idCounter = (idCounter + 1) % 0x10000;
  const rand = Math.floor(Math.random() * 0xffffffff).toString(36);
  return `bm-${Date.now().toString(36)}-${idCounter.toString(36)}-${rand}`;
}

/**
 * Fit a requested byte range to a file of `fileLength` bytes. Returns
 * undefined for an empty file or invalid input.
 */
export function clampBookmarkRange(offset: number, length: number, fileLength: number): { offset: number; length: number } | undefined {
  if (!Number.isSafeInteger(fileLength) || fileLength <= 0) return undefined;
  if (!Number.isFinite(offset) || !Number.isFinite(length)) return undefined;
  const start = Math.min(fileLength - 1, Math.max(0, Math.trunc(offset)));
  const wanted = Math.max(1, Math.trunc(length));
  return { offset: start, length: Math.min(wanted, fileLength - start) };
}

export interface BookmarkInput {
  offset: number;
  length: number;
  name?: string;
  note?: string;
  colour?: BookmarkColour;
  id?: string;
}

export function makeBookmark(input: BookmarkInput, fileLength: number): Bookmark {
  const range = clampBookmarkRange(input.offset, input.length, fileLength);
  if (!range) throw new Error('There is no byte to bookmark in an empty file.');
  const name = (input.name ?? '').trim() || 'Bookmark';
  if (name.length > MAX_BOOKMARK_NAME) throw new Error(`Bookmark names are at most ${MAX_BOOKMARK_NAME} characters.`);
  if (/[\u0000-\u001f\u007f]/.test(name)) throw new Error('Bookmark names cannot contain control characters.');
  const note = input.note ?? '';
  if (note.length > MAX_BOOKMARK_NOTE) throw new Error(`Bookmark notes are at most ${MAX_BOOKMARK_NOTE} characters.`);
  const colour: BookmarkColour = isBookmarkColour(input.colour) ? input.colour : 'yellow';
  return {
    id: input.id && /^[A-Za-z0-9_-]{1,64}$/.test(input.id) ? input.id : newBookmarkId(),
    offset: range.offset,
    length: range.length,
    name,
    note,
    colour,
  };
}

function hasControl(text: string, allowNewlines: boolean): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 0x09 || (allowNewlines && (c === 0x0a || c === 0x0d))) continue;
    if (c < 0x20 || c === 0x7f) return true;
  }
  return false;
}

export type BookmarkValidation = { ok: true; bookmark: Bookmark } | { ok: false; error: string };

/** Strict validation for a bookmark loaded from a session file. */
export function validateBookmark(raw: unknown): BookmarkValidation {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ok: false, error: 'must be an object' };
  const obj = raw as Record<string, unknown>;
  const allowed = new Set(['id', 'offset', 'length', 'name', 'note', 'colour']);
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) return { ok: false, error: `has an unknown key '${key}'` };
  }
  for (const key of allowed) {
    if (!(key in obj)) return { ok: false, error: `is missing '${key}'` };
  }
  if (typeof obj.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(obj.id)) return { ok: false, error: 'id must be 1-64 letters, digits, _ or -' };
  if (typeof obj.offset !== 'number' || !Number.isSafeInteger(obj.offset) || obj.offset < 0) {
    return { ok: false, error: 'offset must be a non-negative whole number' };
  }
  if (typeof obj.length !== 'number' || !Number.isSafeInteger(obj.length) || obj.length < 1) {
    return { ok: false, error: 'length must be a positive whole number' };
  }
  if (!Number.isSafeInteger(obj.offset + obj.length)) return { ok: false, error: 'range is too large' };
  if (typeof obj.name !== 'string') return { ok: false, error: 'name must be a string' };
  const name = obj.name.trim();
  if (!name || name.length > MAX_BOOKMARK_NAME) return { ok: false, error: `name must be 1-${MAX_BOOKMARK_NAME} characters` };
  if (hasControl(name, false)) return { ok: false, error: 'name must not contain control characters' };
  if (typeof obj.note !== 'string' || obj.note.length > MAX_BOOKMARK_NOTE) {
    return { ok: false, error: `note must be a string of at most ${MAX_BOOKMARK_NOTE} characters` };
  }
  if (hasControl(obj.note, true)) return { ok: false, error: 'note must not contain control characters' };
  if (!isBookmarkColour(obj.colour)) return { ok: false, error: `colour must be one of: ${BOOKMARK_COLOUR_IDS.join(', ')}` };
  return {
    ok: true,
    bookmark: { id: obj.id, offset: obj.offset, length: obj.length, name, note: obj.note, colour: obj.colour },
  };
}
