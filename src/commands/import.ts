import type { Ctx } from '../shell/context';
import { importItems, type ImportSource } from '../shell/importer';
import type { ImportItem } from '../shell/protocol';
import { resolve } from '../shell/paths';
import { XzError } from '../shell/errors';

export default {
  async run(ctx: Ctx): Promise<number> {
    if (!ctx.state.uploadsOn) {
      ctx.err("File uploads are off. Type 'fileupload true' first.\n");
      return 1;
    }
    const folder = ctx.args.flags.folder === true;
    const targetInput = ctx.args.rest[0];
    if (targetInput !== undefined) {
      const target = ctx.vfs.tree.lookup(resolve(ctx.cwd, targetInput));
      if (!target) throw new XzError('notFound', targetInput);
      if (target.type !== 'dir') throw new XzError('notDir', targetInput);
    }
    ctx.out(folder ? 'Choose a folder in the window that opened...\n' : 'Choose files in the window that opened...\n');
    let items: Array<File | ImportItem>;
    try {
      if (folder) items = await ctx.ui.pickFolder();
      else items = await ctx.ui.pickFiles({ multiple: true });
    } catch {
      ctx.out('Press Enter again to choose files.\n');
      return 1;
    }
    if (!items.length) {
      ctx.out('No files chosen.\n');
      return 0;
    }
    const sources: ImportSource[] = items.map((it) => (it instanceof File ? { file: it } : it.path !== undefined ? { file: it.file, path: it.path } : { file: it.file }));
    const report = await importItems(ctx, sources, targetInput);
    return report.ok === 0 && report.failed.length > 0 ? 1 : 0;
  },
};
