import { resolve } from './paths';
import { lookup } from './registry';
import type { Vfs } from '../vfs/vfs';

/** Tab completion: first word = commands/aliases, later words = paths from the memory index. */
export function completeLine(vfs: Vfs, cwd: string, line: string, cursor: number): string[] {
  const before = line.slice(0, cursor);
  const match = /("[^"]*|[^\s"]*)$/.exec(before);
  const rawWord = match?.[0] ?? '';
  const word = rawWord.replace(/^"/, '');
  const head = before.slice(0, before.length - rawWord.length);

  if (head.trim() === '') {
    return [...lookup.keys()].filter((n) => n.startsWith(word.toLowerCase())).sort();
  }
  const slash = Math.max(word.lastIndexOf('/'), word.lastIndexOf('\\'));
  const dirPart = word.slice(0, slash + 1);
  const stem = (word.slice(slash + 1).replace(/^"/, '')).toLowerCase();
  const dir = vfs.tree.lookup(resolve(cwd, dirPart || '.'));
  if (!dir || dir.type !== 'dir') return [];

  return vfs.tree
    .children(dir.id)
    .filter((n) => n.name.normalize('NFC').toLowerCase().startsWith(stem.normalize('NFC')))
    .map((n) => {
      const full = dirPart + n.name + (n.type === 'dir' ? '\\' : '');
      return /[\s#^']/.test(full) ? `"${full}"` : full;
    })
    .sort();
}
