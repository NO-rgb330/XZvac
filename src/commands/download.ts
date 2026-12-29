import type { Ctx } from '../shell/context';
import { CliError } from '../shell/errors';
import { formatBytes } from '../shell/format';
import { dirname, resolve, toDisplay } from '../shell/paths';
import { buildFullBackup, releaseTmpLater, safeDownloadName, zipFolder, zipName } from './backup-lib';

const quoteName = (name: string): string => (/\s/.test(name) ? `"${name}"` : name);

/** `user/...` or `user\...` means C:\home\user\... from anywhere (section 26.8). */
export function folderForDownload(cwd: string, folder: string): string {
  const mapped = folder.replace(/^user(?=$|[\\/])/i, '/home/user');
  return resolve(cwd, mapped);
}

export function parseDownload(rest: string[], cwd: string): { full: true } | { full: false; path: string; folder: string; name: string } {
  if (rest.length === 2 && rest[0]!.toLowerCase() === 'backup' && rest[1]!.toLowerCase() === 'full') return { full: true };
  if (!rest.length) throw new CliError('Say which file: download <name> at <folder>');
  let name: string;
  let folder = '.';
  if (rest.length >= 3 && rest[rest.length - 2]!.toLowerCase() === 'at') {
    name = rest.slice(0, -2).join(' ');
    folder = rest[rest.length - 1]!;
  } else {
    name = rest.join(' ');
  }
  if (!name.trim()) throw new CliError('Say which file: download <name> at <folder>');
  const folderPath = folderForDownload(cwd, folder);
  return { full: false, path: resolve(folderPath, name), folder: folderPath, name };
}

function suggestFolder(path: string): string {
  if (path === '/home/user') return 'user';
  if (path.startsWith('/home/user/')) return 'user/' + path.slice('/home/user/'.length).replaceAll('/', '/');
  return toDisplay(path);
}

export default {
  async run(ctx: Ctx): Promise<number> {
    const parsed = parseDownload(ctx.rawTokens, ctx.cwd);

    if (parsed.full) {
      const res = await buildFullBackup(ctx);
      const stamp = zipName('xzvac-full').slice('xzvac-full-'.length);
      const name = `xzvac-full-${stamp}`;
      ctx.ui.download(name, res.file);
      releaseTmpLater(res.tmpName);
      ctx.out(`Saved ${name} to your computer (${formatBytes(res.zipBytes)}).\n`);
      ctx.out("Chrome starts the download; XZvac can't confirm when it finishes. Look in your Downloads folder.\n");
      return 0;
    }

    const node = ctx.vfs.tree.lookup(parsed.path);
    if (!node) {
      const base = parsed.name.replaceAll('\\', '/').split('/').filter(Boolean).pop() ?? parsed.name;
      const key = base.toLowerCase();
      const home = ctx.vfs.tree.lookup('/home/user');
      let found: { path: string; parent: string } | undefined;
      if (home) {
        for (const d of ctx.vfs.tree.descendants(home.id)) {
          if (d.name.toLowerCase() === key) {
            found = { path: ctx.vfs.tree.pathOf(d.id), parent: dirname(ctx.vfs.tree.pathOf(d.id)) };
            break;
          }
        }
      }
      let msg = `No file called '${parsed.name}' in ${toDisplay(parsed.folder)}.`;
      if (found) {
        msg += `\nFound it in ${toDisplay(found.parent)}. Try: download ${quoteName(base)} at ${suggestFolder(found.parent)}`;
      }
      throw new CliError(msg);
    }

    if (node.type === 'file') {
      const file = await ctx.vfs.openBlob(node);
      const outName = safeDownloadName(node.name);
      ctx.ui.download(outName, file);
      ctx.out(`Saved ${outName} (${formatBytes(file.size)}) to your computer. Look in your Downloads folder.\n`);
      return 0;
    }

    // A folder is zipped as <folder>.zip.
    const zipBase = safeDownloadName(node.name);
    const res = await zipFolder(ctx, node, parsed.path, zipBase);
    const outName = `${zipBase}.zip`;
    ctx.ui.download(outName, res.file);
    releaseTmpLater(res.tmpName);
    const count = res.entries;
    ctx.out(`Saved ${outName} (${count.toLocaleString('en-US')} file${count === 1 ? '' : 's'}, ${formatBytes(res.zipBytes)}) to your computer. Look in your Downloads folder.\n`);
    return 0;
  },
};
