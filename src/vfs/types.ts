export type InodeId = string;
export type BlobId = string;

export interface Inode {
  id: InodeId;
  parentId: InodeId | null;
  name: string;
  type: 'file' | 'dir';
  size: number;
  mime: string;
  createdAt: number;
  modifiedAt: number;
  blobId?: BlobId; // files only
  contentHash?: string; // filled lazily
  compressed: boolean;
  trashedFrom?: string;
  trashedAt?: number;
}

export type Op = { op: 'put'; node: Inode } | { op: 'del'; id: string };

export interface JournalRecord {
  seq: number;
  ts: number;
  ops: Op[];
}

export interface Snapshot {
  id: string;
  message: string;
  at: number;
  files: Record<string, string>; // path → blobId
}

export interface StoredSnapshot {
  id: string;
  message: string;
  at: number;
  files: Record<string, { blobId: string; size: number; mime: string }>;
  /** Absolute /home/user paths included by a partial checkpoint; absent for full checkpoints. */
  scope?: string[];
}

export const ROOT_ID = 'root';

/** Fixed directory ids so boot code can address them without a path lookup. */
export const SYS_IDS = {
  bin: 'sys:bin',
  home: 'sys:home',
  user: 'sys:user',
  documents: 'sys:user:documents',
  media: 'sys:user:media',
  images: 'sys:user:media:images',
  videos: 'sys:user:media:videos',
  system: 'sys:system',
  bios: 'sys:system:bios',
  logs: 'sys:system:logs',
  tmp: 'sys:system:tmp',
  trash: 'sys:system:trash',
  bench: 'sys:system:bench',
  lost: 'sys:lost+found',
} as const;

export const SYSTEM_ROOTS = ['/system', '/bin'] as const;

export function isLockedPath(path: string): boolean {
  return path === '/system' || path.startsWith('/system/') || path === '/bin' || path.startsWith('/bin/');
}
