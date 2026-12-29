import type { Ctx } from '../shell/context';
import { formatBytes, ymd } from '../shell/format';
import { buildUserBackup, releaseTmpLater } from './backup-lib';

export default {
  async run(ctx: Ctx): Promise<number> {
    const res = await buildUserBackup(ctx);
    const name = `xzvac-backup-${ymd()}.zip`;
    ctx.ui.download(name, res.file);
    await ctx.vfs.setSetting('backup.lastAt', Date.now());
    releaseTmpLater(res.tmpName);
    const files = res.entries - 1;
    ctx.out(
      `Saved ${name} to your computer (${files.toLocaleString('en-US')} file${files === 1 ? '' : 's'}, ${formatBytes(res.zipBytes)}).\n` +
        "Chrome starts the download; XZvac can't confirm when it finishes. Look in your Downloads folder.\n" +
        'Restore it any time with: restore\n',
    );
    return 0;
  },
};
