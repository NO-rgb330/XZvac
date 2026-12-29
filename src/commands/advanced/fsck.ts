import type { Ctx } from '../../shell/context';
import { CliError } from '../../shell/errors';
import { formatBytes, stamp } from '../../shell/format';
import { freeName } from '../../vfs/names';
import { SYS_IDS, type Inode, type Op } from '../../vfs/types';
import { blobRefs } from '../../vfs/vfs';
import { confirmYes } from '../helpers';

interface Report {
  files: number;
  blobs: number;
  orphans: Array<{ id: string; size: number; keep: boolean }>;
  missing: Array<{ path: string; node: Inode }>;
  mismatches: Array<{ path: string; node: Inode; actual: number }>;
  lost: Array<{ path: string; node: Inode }>;
  repaired: string[];
  orphanBytes: number;
  snapshotMissing: number;
}

async function lostFolder(ctx: Ctx): Promise<Inode> {
  const existing = ctx.vfs.tree.get(SYS_IDS.lost) ?? ctx.vfs.tree.lookup('/lost+found');
  if (existing && existing.type === 'dir') return existing;
  return ctx.vfs.mkdirs('/lost+found');
}

function orphanKeep(file: File, sessionStart: number): boolean {
  const modified = file.lastModified;
  // Blobs are named by random id; only a modification time newer than this session's start is protected.
  return Number.isFinite(modified) && modified > sessionStart;
}

export default {
  async run(ctx: Ctx): Promise<number> {
    const vfs = ctx.vfs;
    const repair = ctx.args.flags.repair === true;
    const json = ctx.args.flags.json === true;

    await vfs.commitNow();
    const all = [...vfs.tree.all()];
    const files = all.filter((n) => n.type === 'file');
    const refs = blobRefs(all, vfs.snapshots);
    const blobs = await vfs.io.list();
    const blobIds = new Set(blobs.map((b) => b.id));

    const report: Report = {
      files: files.length,
      blobs: blobs.length,
      orphans: [],
      missing: [],
      mismatches: [],
      lost: [],
      repaired: [],
      orphanBytes: 0,
      snapshotMissing: 0,
    };

    // 1. Blobs with no reference.
    for (const b of blobs) {
      if (refs.has(b.id)) continue;
      let keep = false;
      try {
        const file = await vfs.io.open(b.id);
        keep = orphanKeep(file, vfs.sessionStart);
      } catch {
        keep = false;
      }
      report.orphans.push({ id: b.id, size: b.size, keep });
      report.orphanBytes += b.size;
    }

    // 2. Inodes whose blob file is missing, or whose recorded size differs.
    const actualSizes = new Map(blobs.map((b) => [b.id, b.size]));
    for (const n of files) {
      if (!n.blobId || !blobIds.has(n.blobId)) {
        report.missing.push({ path: vfs.tree.pathOf(n.id), node: n });
        continue;
      }
      const actual = actualSizes.get(n.blobId);
      if (actual !== undefined && actual !== n.size) {
        report.mismatches.push({ path: vfs.tree.pathOf(n.id), node: n, actual });
      }
    }

    // 3. Folders (or any inode) whose parent is gone.
    for (const n of all) {
      if (n.id === vfs.tree.rootId || !n.parentId) continue;
      const parent = vfs.tree.get(n.parentId);
      if (!parent || parent.type !== 'dir') {
        report.lost.push({ path: vfs.tree.pathOf(n.id), node: n });
      }
    }

    // 4. Checkpoints that reference blobs that are no longer on disk.
    const liveBlobIds = new Set(files.map((n) => n.blobId));
    const snapChecked = new Set<string>();
    for (const s of vfs.snapshots) {
      for (const f of Object.values(s.files)) {
        if (snapChecked.has(f.blobId)) continue;
        snapChecked.add(f.blobId);
        if (!blobIds.has(f.blobId) && !liveBlobIds.has(f.blobId)) report.snapshotMissing++;
      }
    }

    if (repair) {
      const ops: Op[] = [];
      const lost = report.missing.length + report.lost.length + report.mismatches.length;
      if (lost > 0) {
        const ok = await confirmYes(ctx, `fsck will move ${report.missing.length + report.lost.length} entries to lost+found and fix ${report.mismatches.length} sizes. Continue? (y/N)`, false);
        if (!ok) {
          ctx.out('Nothing was changed.\n');
          return 1;
        }
      }
      const lostDir = report.missing.length || report.lost.length ? await lostFolder(ctx) : undefined;
      const usedNames = new Set<string>();
      const attach = (node: Inode, baseName: string, patch: Partial<Inode>): Inode => {
        const fresh = vfs.tree.get(node.id) ?? node;
        const name = freeName(baseName, (n) => {
          const k = n.toLowerCase();
          return usedNames.has(k) || (lostDir ? vfs.tree.has(lostDir.id, n) && !ops.some((o) => o.op === 'del' && o.id === node.id && k === fresh.name.toLowerCase()) && vfs.tree.childByName(lostDir.id, n)?.id !== node.id : false);
        });
        usedNames.add(name.toLowerCase());
        return { ...fresh, ...patch, name, parentId: lostDir!.id };
      };
      for (const m of report.missing) {
        if (!lostDir) break;
        const { trashedFrom: _a, trashedAt: _b, ...rest } = attach(m.node, m.node.name, {});
        void _a;
        void _b;
        ops.push({ op: 'put', node: rest });
        report.repaired.push(`Moved ${m.path} to lost+found (its blob is missing)`);
      }
      for (const l of report.lost) {
        if (!lostDir) break;
        // A folder that is itself an ancestor listed later is fine; every lost node is re-attached flat.
        const moved = attach(l.node, l.node.name, {});
        ops.push({ op: 'put', node: moved });
        report.repaired.push(`Re-attached ${l.path} under lost+found`);
      }
      for (const s of report.mismatches) {
        const fresh = vfs.tree.get(s.node.id) ?? s.node;
        ops.push({ op: 'put', node: { ...fresh, size: s.actual } });
        report.repaired.push(`Corrected the recorded size of ${s.path} to ${s.actual} bytes`);
      }
      if (ops.length) await vfs.apply(ops);

      const freeable = report.orphans.filter((o) => !o.keep);
      if (freeable.length) {
        // Orphans are unreferenced by any inode or checkpoint. Blobs newer than this session
        // are kept because a write may still be in flight from another path.
        for (const o of freeable) {
          await vfs.io.remove(o.id).catch(() => undefined);
          report.repaired.push(`Deleted orphan blob ${o.id.slice(0, 12)}... (${formatBytes(o.size)})`);
        }
        await vfs.quota.refresh();
      }
    }

    const problems = report.missing.length + report.mismatches.length + report.lost.length;
    if (json) {
      ctx.out(
        JSON.stringify(
          {
            files: report.files,
            blobs: report.blobs,
            orphans: report.orphans.length,
            orphanBytes: report.orphanBytes,
            orphanKept: report.orphans.filter((o) => o.keep).length,
            missing: report.missing.length,
            sizeMismatches: report.mismatches.length,
            lostFolders: report.lost.length,
            snapshotMissing: report.snapshotMissing,
            repaired: report.repaired,
            ok: problems === 0,
          },
          null,
          2,
        ) + '\n',
      );
      return problems === 0 ? 0 : 1;
    }

    const lines: string[] = [];
    lines.push(`Checking ${report.files.toLocaleString('en-US')} files and ${report.blobs.toLocaleString('en-US')} blobs (${stamp(Date.now())})...`);
    const kept = report.orphans.filter((o) => o.keep).length;
    lines.push(`  Orphan blobs ......... ${String(report.orphans.length - kept).padStart(4)}   (${formatBytes(report.orphans.reduce((n, o) => n + (o.keep ? 0 : o.size), 0))}, not used by any file)`);
    if (kept) lines.push(`  New this session ..... ${String(kept).padStart(4)}   (kept: written after boot, may still be in use)`);
    lines.push(`  Missing blobs ........ ${String(report.missing.length).padStart(4)}`);
    lines.push(`  Size mismatches ...... ${String(report.mismatches.length).padStart(4)}`);
    lines.push(`  Lost folders ......... ${String(report.lost.length).padStart(4)}`);
    if (report.snapshotMissing) lines.push(`  Checkpoint blobs gone  ${String(report.snapshotMissing).padStart(4)}   (checkpoints only; files are fine)`);
    if (report.repaired.length) {
      lines.push('', 'Repaired:');
      for (const r of report.repaired.slice(0, 40)) lines.push(`  ${r}`);
      if (report.repaired.length > 40) lines.push(`  ...and ${report.repaired.length - 40} more.`);
    }
    for (const m of report.missing.slice(0, 10)) lines.push(`  missing ${m.path}`);
    for (const l of report.lost.slice(0, 10)) lines.push(`  lost ${l.path}`);
    const freeable = report.orphans.filter((o) => !o.keep).length;
    if (!repair && freeable > 0) {
      lines.push('', `Run 'fsck --repair' to reclaim ${formatBytes(report.orphans.reduce((n, o) => n + (o.keep ? 0 : o.size), 0))}.`);
    } else if (!repair && problems > 0) {
      lines.push('', "Run 'fsck --repair' to move lost entries to lost+found and fix recorded sizes.");
    }
    if (repair && problems > 0 && report.missing.length) {
      lines.push('', 'Entries whose file data is gone were moved to C:\\lost+found. Their contents cannot be recovered.');
    }
    if (problems === 0 && report.orphans.length === 0) lines.push('', 'Everything checks out.');
    ctx.out(lines.join('\n') + '\n');
    void CliError;
    return problems === 0 ? 0 : 1;
  },
};
