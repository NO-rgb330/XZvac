import { mapLimit, sleep } from '../lib/util';
import { cleanName } from '../vfs/names';
import type { Inode } from '../vfs/types';
import { resolve, joinPath, basename } from './paths';
import { sanitize, formatBytes } from './format';
import type { Ctx } from './context';
import { jobs } from './jobs';
import type { ImportReport } from './protocol';
import { perf } from './perf';

export interface ImportSource {
  file: File;
  path?: string;
}

/**
 * Import orchestrator (sections 5.4, 13.15, 19.2). Raw bytes go straight to
 * immutable blobs; files appear in the index only after their journal record.
 * One bad file never aborts the batch, and nothing is decoded or hashed here.
 */
export async function importItems(ctx: Ctx, items: ImportSource[], targetDir?: string): Promise<ImportReport> {
  const { vfs, ui } = ctx;
  const report: ImportReport = { ok: 0, failed: [], bytes: 0, ms: 0 };
  const started = performance.now();

  if (!ctx.state.uploadsOn) {
    ctx.err("File uploads are off. Type 'fileupload true' first.");
    return report;
  }

  const targetPath = targetDir !== undefined && targetDir !== '' ? resolve(ctx.cwd, targetDir) : ctx.cwd;
  const target = vfs.tree.lookup(targetPath);
  if (!target) {
    ctx.err(`No folder called '${targetDir}'.`);
    return report;
  }
  if (target.type !== 'dir') {
    ctx.err(`'${targetDir}' is a file, not a folder.`);
    return report;
  }

  if (!items.length) {
    ctx.out('No files chosen.\n');
    return report;
  }

  const total = items.length;
  const totalBytes = items.reduce((n, it) => n + it.file.size, 0);
  const job = jobs.start(`Importing ${total} file${total === 1 ? '' : 's'}`);
  job.total = total;
  const combined = AbortSignal.any([ctx.signal, job.ctl.signal]);
  ui.setUnsaved(true);
  await vfs.quota.refresh();

  const dirCache = new Map<string, Inode>();
  dirCache.set('', target);

  const ensureDir = async (relDir: string): Promise<Inode> => {
    const cached = dirCache.get(relDir);
    if (cached) return cached;
    let cur = target;
    let prefix = '';
    for (const raw of relDir.split('/')) {
      if (!raw) continue;
      const name = cleanName(raw);
      prefix = prefix ? `${prefix}/${name}` : name;
      const hit = dirCache.get(prefix);
      if (hit) {
        cur = hit;
        continue;
      }
      if (ctx.state.replayDepth > 0) throw new Error('replay cannot import');
      const existing = vfs.tree.childByName(cur.id, name);
      if (existing) {
        if (existing.type !== 'dir') throw new Error(`'${name}' already exists as a file`);
        cur = existing;
      } else {
        cur = await vfs.mkdirs(vfs.tree.pathOf(cur.id) + '/' + name);
      }
      dirCache.set(prefix, cur);
    }
    return cur;
  };

  const lanes = Math.max(1, Math.min(total, Math.min(navigator.hardwareConcurrency || 4, 8)));
  let finished = 0;
  let lastProgress = 0;
  let showProgress = false;
  let barTimer: ReturnType<typeof setTimeout> | undefined;
  const t0 = performance.now();

  const maybeProgress = () => {
    const now = performance.now();
    if (!showProgress && now - t0 > 200 && (total > 1 || totalBytes > 512 * 1024)) showProgress = true;
    if (showProgress && now - lastProgress >= 50) {
      lastProgress = now;
      // Progress is counted in files; bytes stream inside the I/O workers.
      void ui.progress(job.id, finished, total, 'Importing');
    }
  };
  if (total > 1) barTimer = setTimeout(() => maybeProgress(), 210);

  try {
    await mapLimit(
      items,
      lanes,
      async (item) => {
        const rel = (item.path ?? '').replaceAll('\\', '/');
        const relDir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
        const wantedName = cleanName(rel.includes('/') ? rel.slice(rel.lastIndexOf('/') + 1) : rel || item.file.name);
        const display = item.path ?? item.file.name;
        try {
          const dir = await ensureDir(relDir);
          if (item.file.size > vfs.quota.free - 1024 * 1024) {
            report.failed.push([
              sanitize(display),
              `not enough space (needs ${formatBytes(item.file.size)}, ${formatBytes(Math.max(0, vfs.quota.free))} left)`,
            ]);
          } else {
            const node = await vfs.writeNewFile({
              dirId: dir.id,
              name: wantedName,
              source: item.file,
              modifiedAt: item.file.lastModified || Date.now(),
              mime: item.file.type || '',
            });
            report.ok++;
            report.bytes += node.size;
            job.done = report.ok;
          }
        } catch (e) {
          if (combined.aborted) throw e;
          const err = e as { name?: string; kind?: string; message?: string };
          let reason: string;
          if (err?.name === 'NotReadableError' || err?.name === 'NotFoundError') reason = "your computer wouldn't let XZvac read it";
          else if (err?.kind === 'noSpace' || err?.name === 'QuotaExceededError') {
            reason = `not enough space (needs ${formatBytes(item.file.size)}, ${formatBytes(Math.max(0, vfs.quota.free))} left)`;
          } else if (err?.name === 'NotAllowedError') reason = 'your browser blocked reading it';
          else reason = err?.message ? sanitize(err.message) : 'could not be imported';
          report.failed.push([sanitize(display), reason]);
        } finally {
          finished++;
          maybeProgress();
        }
      },
      combined,
    );
  } catch (e) {
    if (!combined.aborted) throw e;
  } finally {
    if (barTimer !== undefined) clearTimeout(barTimer);
    jobs.finish(job.id);
    ui.setUnsaved(false);
  }

  if (showProgress || finished > 0) await ui.progress(job.id, -1, total, 'Importing');
  report.ms = performance.now() - started;
  perf.import = { bytes: report.bytes, files: report.ok, ms: report.ms, at: Date.now() };

  await vfs.commitNow();
  await vfs.quota.refresh();

  const cancelled = combined.aborted;
  if (cancelled) {
    ctx.out(`Import cancelled. ${report.ok} file${report.ok === 1 ? ' was' : 's were'} already imported.\n`);
  } else {
    ctx.out(`Imported ${report.ok} file${report.ok === 1 ? '' : 's'} (${formatBytes(report.bytes)}) in ${(report.ms / 1000).toFixed(2)} s.\n`);
  }
  if (report.failed.length) {
    ctx.out(`${report.failed.length} file${report.failed.length === 1 ? ' was' : 's were'} skipped:\n`);
    const shown = report.failed.slice(0, 10);
    for (const [name, reason] of shown) ctx.out(`  ${name}   ${reason}\n`);
    if (report.failed.length > shown.length) ctx.out(`  ...and ${report.failed.length - shown.length} more.\n`);
  }
  void sleep;

  // Persistence is requested after the first successful import, from the user action that started it.
  if (report.ok > 0) {
    const asked = await vfs.getSetting<boolean>('persistAsked', false);
    if (!asked) {
      const granted = await ui.requestPersistence();
      await vfs.setSetting('persistAsked', true);
      await vfs.setSetting('persisted', granted);
      if (!granted) {
        ctx.out('Note: Chrome may delete these files if your computer runs very low on space.\n');
        ctx.out("Installing XZvac as an app can help. 'backup' saves a copy you control.\n");
      }
    }
  }
  return report;
}
