import type { Ctx } from '../shell/context';
import { CliError, XzError } from '../shell/errors';
import { formatBytes, ymd } from '../shell/format';
import { toDisplay } from '../shell/paths';
import { readZipDirectory, readZipEntry, safeEntry, ZipError, type ZipEntry } from '../lib/zip';
import { mimeByName } from '../media/probe';
import { validName } from '../vfs/names';
import { SYS_IDS, isLockedPath } from '../vfs/types';
import { MANIFEST_NAME } from './backup-lib';
import { confirmYes } from './helpers';

interface Planned {
  entry: ZipEntry;
  /** Path parts after stripping the backup's home/user prefix. */
  parts: string[];
}

interface Skipped {
  name: string;
  reason: string;
}

/** Map an archive entry to a path relative to the restore target. */
export function planEntry(entry: ZipEntry): { parts: string[] } | { skip: string } | { unsafe: true } {
  const name = entry.name.replaceAll('\\', '/');
  if (entry.isDir || name.endsWith('/')) {
    return safeEntry(name) ? { skip: 'folder entry' } : { unsafe: true };
  }
  const parts = safeEntry(name);
  if (!parts) return { unsafe: true };
  // Directory traversal segments such as ".." are rejected by safeEntry via validName.
  if (parts.length === 1 && parts[0] === MANIFEST_NAME) return { skip: 'backup manifest' };
  let rest = parts;
  if (rest.length >= 2 && rest[0]!.toLowerCase() === 'home' && rest[1]!.toLowerCase() === 'user') {
    rest = rest.slice(2);
  }
  if (!rest.length) return { skip: 'home folder entry' };
  return { parts: rest };
}

function zipErrorMessage(e: unknown): never {
  if (e instanceof ZipError) throw new CliError(e.message);
  throw e;
}

export default {
  async run(ctx: Ctx): Promise<number> {
    if (!ctx.state.uploadsOn) {
      ctx.err("File uploads are off. Type 'fileupload true' first.\n");
      return 1;
    }
    const inPlace = ctx.args.flags['in-place'] === true;
    const flaggedYes = ctx.args.flags.y === true;

    ctx.out('Choose an XZvac backup zip in the window that opened...\n');
    const files = await ctx.ui.pickFiles({ multiple: false, accept: '.zip,application/zip' });
    const chosen = files[0];
    if (!chosen) {
      ctx.out('No file chosen. Nothing was changed.\n');
      return 0;
    }

    let entries: ZipEntry[];
    try {
      entries = await readZipDirectory(chosen);
    } catch (e) {
      zipErrorMessage(e);
    }
    if (!entries.length) throw new CliError("That zip is empty. Nothing to restore.");

    // 1. Validate every name before writing anything.
    const planned: Planned[] = [];
    const skipped: Skipped[] = [];
    for (const entry of entries) {
      const p = planEntry(entry);
      if ('unsafe' in p) {
        throw new CliError(
          `That backup contains an unsafe entry name ('${entry.name}'). It was refused and nothing was written.`,
        );
      }
      if ('skip' in p) {
        skipped.push({ name: entry.name, reason: p.skip });
        continue;
      }
      planned.push({ entry, parts: p.parts });
    }

    // 2. Work out the destination and check space before starting.
    const home = ctx.vfs.tree.get(SYS_IDS.user) ?? ctx.vfs.tree.lookup('/home/user');
    if (!home || home.type !== 'dir') throw new XzError('notFound', '/home/user');
    const targetBase = inPlace ? '/home/user' : `/home/user/restored-${ymd()}`;
    if (isLockedPath(targetBase)) throw new XzError('locked');
    const totalBytes = planned.reduce((n, p) => n + p.entry.uncompressedSize, 0);
    await ctx.vfs.quota.refresh();
    const free = ctx.vfs.quota.free;

    ctx.out(`\nBackup: ${chosen.name} (${formatBytes(chosen.size)})\n`);
    ctx.out(`  Files to restore   ${planned.length.toLocaleString('en-US')} (${formatBytes(totalBytes)} before any renaming)\n`);
    if (skipped.length) {
      const desc = [...new Set(skipped.map((s) => s.reason))].join(', ');
      ctx.out(`  Skipped            ${skipped.length} (${desc})\n`);
    }
    ctx.out(`  Into               ${toDisplay(targetBase)}${inPlace ? '  (--in-place: existing files are kept; name clashes get a new name)' : ''}\n`);
    ctx.out(`  Free space         ${formatBytes(free)}\n\n`);

    if (totalBytes > free) {
      throw new CliError(
        `Not enough free space: the backup needs ${formatBytes(totalBytes)} but only ${formatBytes(free)} is free. Nothing was changed.`,
      );
    }
    if (!planned.length) {
      ctx.out('Nothing in that zip is a file to restore. Nothing was changed.\n');
      return 0;
    }
    const ok = await confirmYes(
      ctx,
      `Restore ${planned.length} file${planned.length === 1 ? '' : 's'} into ${toDisplay(targetBase)}? (y/N)`,
      flaggedYes,
    );
    if (!ok) {
      ctx.out('Nothing was changed.\n');
      return 1;
    }

    // 3. Write each file. readZipEntry enforces the declared size and CRC.
    let restored = 0;
    let bytes = 0;
    const renamed: string[] = [];
    const failures: Array<[string, string]> = [];
    let done = 0;
    try {
      // Create the target folder (and parents) up front.
      await ctx.vfs.mkdirs(targetBase);
      for (const item of planned) {
        ctx.signal.throwIfAborted();
        const rel = item.parts.join('/');
        try {
          const limit = item.entry.uncompressedSize;
          const data = await readZipEntry(chosen, item.entry, limit);
          if (data.length > item.entry.uncompressedSize) {
            throw new CliError(`'${item.entry.name}' is larger than its header says. Restore stopped.`);
          }
          const parentPath = item.parts.length > 1 ? `${targetBase}/${item.parts.slice(0, -1).join('/')}` : targetBase;
          const parent = await ctx.vfs.mkdirs(parentPath);
          const wanted = item.parts[item.parts.length - 1]!;
          if (!validName(wanted)) throw new Error('unsafe name');
          const before = new Set(ctx.vfs.tree.children(parent.id).map((c) => c.name.toLowerCase()));
          const node = await ctx.vfs.writeNewFile({
            dirId: parent.id,
            name: wanted,
            source: new Blob([data as unknown as BlobPart], { type: mimeByName(wanted) }),
            mime: mimeByName(wanted),
          });
          if (before.has(wanted.toLowerCase()) || node.name !== wanted) {
            renamed.push(`${rel} -> ${ctx.vfs.tree.pathOf(node.id).replace(/^\/home\/user\//, '')}`);
          }
          restored++;
          bytes += node.size;
        } catch (e) {
          if (e instanceof ZipError || e instanceof CliError) {
            failures.push([item.entry.name, (e as Error).message]);
            if (String((e as Error).message).includes('larger than its header')) break;
          } else if ((e as Error)?.name === 'AbortError') {
            throw e;
          } else if (e instanceof XzError) {
            failures.push([item.entry.name, e.message]);
          } else {
            failures.push([item.entry.name, (e as Error).message || String(e)]);
          }
        }
        done++;
        ctx.ui.progress(0, done, planned.length, 'Restoring');
      }
    } finally {
      ctx.ui.progress(0, -1, 0, '');
    }

    ctx.out(`Restored ${restored.toLocaleString('en-US')} file${restored === 1 ? '' : 's'} (${formatBytes(bytes)}) into ${toDisplay(targetBase)}.\n`);
    if (renamed.length) {
      ctx.out(`  Renamed on collision: ${renamed.length}\n`);
      for (const r of renamed.slice(0, 8)) ctx.out(`    ${r}\n`);
      if (renamed.length > 8) ctx.out(`    ...and ${renamed.length - 8} more.\n`);
    }
    if (failures.length) {
      ctx.out(`  Not restored: ${failures.length}\n`);
      for (const [name, msg] of failures.slice(0, 8)) ctx.err(`    ${name}: ${msg}\n`);
      return 1;
    }
    return 0;
  },
};
