/**
 * Path-level change detection and tiny message helpers. Line diffs, patches, symbol
 * analysis and issue rules live in src/engine (the deterministic diff engine).
 */

export interface FileChange {
  path: string;
  kind: 'added' | 'deleted' | 'modified' | 'renamed';
  /** Previous path for renames. */
  from?: string;
}

export function formatCounts(st: { added: number; removed: number }): string {
  return `+${st.added} -${st.removed}`;
}

/** Map checkpoint entries to path -> blobId. */
export function blobMap(files: Record<string, { blobId: string } | string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [path, v] of Object.entries(files)) out[path] = typeof v === 'string' ? v : v.blobId;
  return out;
}

/** Compare two path→blobId maps. Matching blob IDs on a deletion and an addition are reported as a rename. */
export function changedFiles(before: Record<string, string>, after: Record<string, string>): FileChange[] {
  const paths = new Set([...Object.keys(before), ...Object.keys(after)]);
  const added: string[] = [];
  const deleted: string[] = [];
  const changes: FileChange[] = [];
  for (const path of [...paths].sort()) {
    if (!(path in before)) added.push(path);
    else if (!(path in after)) deleted.push(path);
    else if (before[path] !== after[path]) changes.push({ path, kind: 'modified' });
  }
  // Rename: an added path whose blob was deleted from another path.
  const deletedByBlob = new Map<string, string[]>();
  for (const p of deleted) {
    const id = before[p]!;
    const list = deletedByBlob.get(id);
    if (list) list.push(p);
    else deletedByBlob.set(id, [p]);
  }
  const usedDeleted = new Set<string>();
  const remainingAdded: string[] = [];
  for (const p of added) {
    const id = after[p]!;
    const cands = deletedByBlob.get(id);
    const from = cands?.find((d) => !usedDeleted.has(d));
    if (from !== undefined) {
      usedDeleted.add(from);
      changes.push({ path: p, kind: 'renamed', from });
    } else remainingAdded.push(p);
  }
  for (const p of remainingAdded) changes.push({ path: p, kind: 'added' });
  for (const p of deleted) if (!usedDeleted.has(p)) changes.push({ path: p, kind: 'deleted' });
  changes.sort((x, y) => x.path.localeCompare(y.path));
  return changes;
}

export function tidyMessage(raw: string): string {
  const first =
    raw
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l && !l.startsWith('```')) ?? '';
  return first
    .replace(/^["'`]+|["'`.]+$/g, '')
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
    .slice(0, 72);
}
