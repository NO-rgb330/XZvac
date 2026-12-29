import type { Ctx } from '../shell/context';
import { formatBytes } from '../shell/format';
import { CAP } from '../vfs/quota';
import { SYS_IDS } from '../vfs/types';

function bar(pct: number): string {
  const filled = Math.max(0, Math.min(20, Math.round((pct / 100) * 20)));
  return '[' + '#'.repeat(filled) + '.'.repeat(20 - filled) + ']';
}

export default {
  async run(ctx: Ctx): Promise<number> {
    const q = ctx.vfs.quota;
    await q.refresh();
    const persisted = await navigator.storage.persisted().catch(() => false);

    let trashBytes = 0;
    let trashFiles = 0;
    const trash = ctx.vfs.tree.get(SYS_IDS.trash) ?? ctx.vfs.tree.lookup('/system/trash');
    if (trash) {
      for (const d of ctx.vfs.tree.descendants(trash.id)) {
        if (d.type === 'file') {
          trashBytes += d.size;
          trashFiles++;
        }
      }
    }

    // Checkpoints hold references to immutable blobs. Count only bytes not already live in files.
    const liveBlobs = new Set<string>();
    for (const n of ctx.vfs.tree.all()) if (n.type === 'file' && n.blobId) liveBlobs.add(n.blobId);
    const snapBlobs = new Set<string>();
    for (const s of ctx.vfs.snapshots) {
      for (const f of Object.values(s.files)) if (!liveBlobs.has(f.blobId)) snapBlobs.add(f.blobId);
    }
    let checkpointBytes = 0;
    for (const id of snapBlobs) {
      const hit = ctx.vfs.tree.get(id);
      void hit;
    }
    // Sizes come from snapshot metadata; only distinct non-live blob ids are counted.
    const seen = new Set<string>();
    for (const s of ctx.vfs.snapshots) {
      for (const f of Object.values(s.files)) {
        if (liveBlobs.has(f.blobId) || seen.has(f.blobId)) continue;
        seen.add(f.blobId);
        checkpointBytes += f.size;
      }
    }

    const used = q.used;
    const effective = q.limit;
    const pct = effective > 0 ? Math.min(100, Math.floor((used / effective) * 100)) : 0;
    const rows: Array<[string, string]> = [
      ['Browser quota', `${formatBytes(q.browserQuota).padStart(9)}   (what Chrome allows this site)`],
      ['XZvac cap', `${formatBytes(CAP).padStart(9)}   (our own limit)`],
      ['Effective', `${formatBytes(effective).padStart(9)}`],
      ['Used', `${formatBytes(used).padStart(9)}   ${bar(pct)} ${String(pct).padStart(3)}%`],
      ['In trash', `${formatBytes(trashBytes).padStart(9)}   (${trashFiles} file${trashFiles === 1 ? '' : 's'})`],
      ['Checkpoints', `${formatBytes(checkpointBytes).padStart(9)}   (${ctx.vfs.snapshots.length} kept)`],
      ['Free', `${formatBytes(q.free).padStart(9)}`],
      ['Persistent', persisted ? '      yes' : '       no'],
    ];
    let out = '';
    for (const [label, value] of rows) out += `  ${label.padEnd(14)}: ${value}\n`;
    ctx.out(out);
    return 0;
  },
};
