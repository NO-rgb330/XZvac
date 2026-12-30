import type { Inode, InodeId } from './types';
import { ROOT_ID } from './types';

export const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Case-preserving, case-insensitive, NFC-normalised lookup key. */
export const key = (name: string): string => name.normalize('NFC').toLowerCase();

function compareInodes(a: Inode, b: Inode): number {
  return Number(b.type === 'dir') - Number(a.type === 'dir') || collator.compare(a.name, b.name);
}

/**
 * In-memory index. The whole tree lives in RAM; no OPFS or IndexedDB on any read path.
 * Each folder's children list is kept pre-sorted and cached until that folder changes.
 */
export class Tree {
  /** Bumped on every structural change; used by read-only caches. */
  version = 0;
  readonly nodes = new Map<InodeId, Inode>();
  private kids = new Map<InodeId, Map<string, InodeId>>();
  private sorted = new Map<InodeId, Inode[]>();

  constructor(readonly rootId: InodeId = ROOT_ID) {}

  load(all: Iterable<Inode>): void {
    this.version++;
    this.nodes.clear();
    this.kids.clear();
    this.sorted.clear();
    for (const n of all) this.nodes.set(n.id, n);
    for (const n of all) {
      if (n.parentId) this.childMap(n.parentId).set(key(n.name), n.id);
    }
  }

  private childMap(id: InodeId): Map<string, InodeId> {
    let m = this.kids.get(id);
    if (!m) this.kids.set(id, (m = new Map()));
    return m;
  }

  private invalidate(id: InodeId): void {
    this.sorted.delete(id);
  }

  private attach(node: Inode): void {
    if (!node.parentId) return;
    this.childMap(node.parentId).set(key(node.name), node.id);
    this.invalidate(node.parentId);
  }

  private detach(node: Inode): void {
    if (!node.parentId) return;
    const m = this.kids.get(node.parentId);
    if (m && m.get(key(node.name)) === node.id) {
      m.delete(key(node.name));
      this.invalidate(node.parentId);
    }
  }

  /** Insert or replace an inode. Handles rename and re-parenting. */
  put(node: Inode): void {
    this.version++;
    const old = this.nodes.get(node.id);
    if (old) this.detach(old);
    this.nodes.set(node.id, node);
    this.attach(node);
  }

  /** Remove one inode (callers remove descendants separately). */
  delete(id: InodeId): Inode | undefined {
    const n = this.nodes.get(id);
    if (!n) return undefined;
    this.version++;
    this.detach(n);
    this.nodes.delete(id);
    this.kids.delete(id);
    this.invalidate(id);
    return n;
  }

  get(id: InodeId): Inode | undefined {
    return this.nodes.get(id);
  }

  lookup(path: string): Inode | undefined {
    let node: Inode | undefined = this.nodes.get(this.rootId);
    for (const part of path.split('/')) {
      if (!part) continue;
      if (!node) return undefined;
      const id = this.kids.get(node.id)?.get(key(part));
      node = id ? this.nodes.get(id) : undefined;
    }
    return node;
  }

  /** Sorted (folders first, natural order) children. Do not mutate the returned array. */
  children(id: InodeId): Inode[] {
    let list = this.sorted.get(id);
    if (!list) {
      const ids = this.kids.get(id);
      list = ids ? Array.from(ids.values(), (c) => this.nodes.get(c)!).filter(Boolean) : [];
      list.sort(compareInodes);
      this.sorted.set(id, list);
    }
    return list;
  }

  childByName(id: InodeId, name: string): Inode | undefined {
    const cid = this.kids.get(id)?.get(key(name));
    return cid ? this.nodes.get(cid) : undefined;
  }

  has(parentId: InodeId, name: string): boolean {
    return this.kids.get(parentId)?.has(key(name)) ?? false;
  }

  pathOf(id: InodeId): string {
    const parts: string[] = [];
    const seen = new Set<InodeId>();
    for (let n = this.nodes.get(id); n?.parentId; n = this.nodes.get(n.parentId)) {
      if (seen.has(n.id)) break;
      seen.add(n.id);
      parts.push(n.name);
    }
    return '/' + parts.reverse().join('/');
  }

  isInside(childId: InodeId, ancestorId: InodeId): boolean {
    const seen = new Set<InodeId>();
    for (let n = this.nodes.get(childId); n; n = n.parentId ? this.nodes.get(n.parentId) : undefined) {
      if (seen.has(n.id)) return false;
      seen.add(n.id);
      if (n.id === ancestorId) return true;
    }
    return false;
  }

  /** All descendants of a folder, not including the folder itself. Iterative. */
  descendants(id: InodeId): Inode[] {
    const out: Inode[] = [];
    const stack: InodeId[] = [id];
    const seen = new Set<InodeId>([id]);
    while (stack.length) {
      const cur = stack.pop()!;
      for (const child of this.children(cur)) {
        if (seen.has(child.id)) continue;
        seen.add(child.id);
        out.push(child);
        if (child.type === 'dir') stack.push(child.id);
      }
    }
    return out;
  }

  /** All inodes in the tree, in insertion order. Do not mutate the map while iterating. */
  all(): IterableIterator<Inode> {
    return this.nodes.values();
  }

  /** Invalidate every cached child list (used after load/rebuild). */
  clearSorted(): void {
    this.sorted.clear();
  }

  counts(): { files: number; dirs: number; bytes: number } {
    let files = 0;
    let dirs = 0;
    let bytes = 0;
    for (const n of this.nodes.values()) {
      if (n.type === 'file') {
        files++;
        bytes += n.size;
      } else dirs++;
    }
    return { files, dirs, bytes };
  }
}
