/** Media playlist/set import and export helpers (JSON sets + M3U/M3U8). */

export type PlaylistKind = 'playlist' | 'images' | 'videos';
export type PlaylistMediaKind = 'audio' | 'video' | 'image';

export interface PlaylistSet {
  id?: string;
  name: string;
  kind: PlaylistKind;
  paths: string[];
  createdAt?: number;
}

export interface PlaylistLibraryFile {
  path: string;
  name: string;
  kind: PlaylistMediaKind;
}

export const MEDIA_SETS_FORMAT = 'xzvac-media-sets';
export const MAX_PLAYLIST_BYTES = 1024 * 1024;
export const MAX_PLAYLIST_SETS = 200;
export const MAX_PLAYLIST_PATHS = 500;

function cleanName(raw: string): string {
  return raw.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 48);
}

export function normalizeMediaPath(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  let p = raw.trim().replace(/\\/g, '/');
  if (!p || p.includes('\0')) return undefined;
  if (p.startsWith('home/user/')) p = '/' + p;
  if (!p.startsWith('/home/user/')) return undefined;
  p = p.replace(/\/+/g, '/');
  if (p.split('/').some((part) => part === '..' || part === '.')) return undefined;
  return p;
}

export function parseMediaSetsJson(text: string): { ok: true; sets: PlaylistSet[]; skipped: number } | { ok: false; error: string } {
  if (text.length > MAX_PLAYLIST_BYTES) return { ok: false, error: 'Playlist file is too large (limit 1 MB).' };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: 'Playlist file is not valid JSON.' };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'Playlist file must be a JSON object.' };
  const root = raw as Record<string, unknown>;
  if (root.format !== undefined && root.format !== MEDIA_SETS_FORMAT) return { ok: false, error: `Unsupported playlist format "${String(root.format)}".` };
  if (root.version !== undefined && root.version !== 1) return { ok: false, error: 'Unsupported playlist version.' };
  const list = root.sets ?? (Array.isArray(raw) ? raw : undefined);
  if (!Array.isArray(list)) return { ok: false, error: 'Playlist file has no sets array.' };
  const sets: PlaylistSet[] = [];
  let skipped = 0;
  for (const item of list.slice(0, MAX_PLAYLIST_SETS * 2)) {
    if (sets.length >= MAX_PLAYLIST_SETS) {
      skipped++;
      continue;
    }
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      skipped++;
      continue;
    }
    const o = item as Record<string, unknown>;
    const name = typeof o.name === 'string' ? cleanName(o.name) : '';
    const kind = o.kind === 'playlist' || o.kind === 'images' || o.kind === 'videos' ? o.kind : undefined;
    if (!name || !kind || !Array.isArray(o.paths)) {
      skipped++;
      continue;
    }
    const paths: string[] = [];
    const seen = new Set<string>();
    for (const p of o.paths) {
      if (paths.length >= MAX_PLAYLIST_PATHS) break;
      const norm = normalizeMediaPath(p);
      if (!norm || seen.has(norm)) continue;
      seen.add(norm);
      paths.push(norm);
    }
    if (!paths.length) {
      skipped++;
      continue;
    }
    sets.push({
      name,
      kind,
      paths,
      ...(typeof o.id === 'string' ? { id: o.id.slice(0, 64) } : {}),
      ...(typeof o.createdAt === 'number' && Number.isFinite(o.createdAt) ? { createdAt: o.createdAt } : {}),
    });
  }
  if (!sets.length) return { ok: false, error: 'No valid playlists or sets were found in that file.' };
  return { ok: true, sets, skipped };
}

export function buildMediaSetsJson(sets: readonly PlaylistSet[]): string {
  return (
    JSON.stringify(
      {
        format: MEDIA_SETS_FORMAT,
        version: 1,
        sets: sets.slice(0, MAX_PLAYLIST_SETS).map((s) => ({
          id: s.id,
          name: s.name,
          kind: s.kind,
          paths: s.paths,
          createdAt: s.createdAt,
        })),
      },
      null,
      2,
    ) + '\n'
  );
}

function stripControl(s: string): string {
  return s.replace(/[\r\n\u0000-\u001f\u007f]/g, ' ').trim();
}

export function buildQueueM3u(queue: ReadonlyArray<{ path: string; name: string }>, title = 'XZvac queue'): string {
  const lines = ['#EXTM3U', `#PLAYLIST:${stripControl(title)}`];
  for (const item of queue) {
    lines.push(`#EXTINF:-1,${stripControl(item.name)}`);
    lines.push(item.path);
  }
  return lines.join('\n') + '\n';
}

/** Parse an M3U/M3U8 playlist and match its entries to the current media library. */
export function parseM3u(
  text: string,
  library: readonly PlaylistLibraryFile[],
  fallbackName = 'Imported playlist',
): { ok: true; set: PlaylistSet; total: number; matched: number } | { ok: false; error: string } {
  if (text.length > MAX_PLAYLIST_BYTES) return { ok: false, error: 'Playlist file is too large (limit 1 MB).' };
  const byPath = new Map<string, PlaylistLibraryFile>();
  const byName = new Map<string, PlaylistLibraryFile>();
  for (const f of library) {
    byPath.set(f.path.toLowerCase(), f);
    const base = f.name.toLowerCase();
    if (!byName.has(base)) byName.set(base, f);
  }
  let listName = '';
  const paths: string[] = [];
  const seen = new Set<string>();
  let total = 0;
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('#')) {
      if (/^#PLAYLIST:/i.test(line)) {
        const n = cleanName(line.slice(line.indexOf(':') + 1));
        if (n) listName = n;
      }
      continue;
    }
    total++;
    if (paths.length >= MAX_PLAYLIST_PATHS) continue;
    let p = line.replace(/\\/g, '/');
    let candidate = '';
    if (/^\/home\/user\//i.test(p)) candidate = p.replace(/^\/home\/user\//i, '/home/user/');
    else if (/^home\/user\//i.test(p)) candidate = '/' + p;
    else if (p.startsWith('/')) candidate = '';
    else candidate = '/home/user/' + p.replace(/^\.\//, '');
    let found = candidate ? byPath.get(candidate.toLowerCase()) : undefined;
    if (!found) {
      let base = p.slice(p.lastIndexOf('/') + 1).replace(/[?#].*$/, '').toLowerCase();
      try {
        base = decodeURIComponent(base);
      } catch {
        /* keep raw basename */
      }
      found = byName.get(base);
    }
    if (!found || seen.has(found.path)) continue;
    seen.add(found.path);
    paths.push(found.path);
  }
  if (total === 0) return { ok: false, error: 'That M3U playlist has no entries.' };
  if (!paths.length) return { ok: false, error: `None of the ${total} playlist entr${total === 1 ? 'y' : 'ies'} matched your media library.` };
  const kinds = new Set(paths.map((p) => byPath.get(p.toLowerCase())?.kind));
  const kind: PlaylistKind = kinds.size === 1 && kinds.has('image') ? 'images' : kinds.size === 1 && kinds.has('video') ? 'videos' : 'playlist';
  const name = listName || cleanName(fallbackName) || 'Imported playlist';
  return { ok: true, set: { name, kind, paths }, total, matched: paths.length };
}
