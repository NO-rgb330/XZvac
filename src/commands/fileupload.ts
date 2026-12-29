import type { Ctx } from '../shell/context';
import { CliError } from '../shell/errors';

export default {
  async run(ctx: Ctx): Promise<number> {
    const arg = ctx.rawTokens[0]?.toLowerCase();
    if (arg === undefined) {
      ctx.out(ctx.state.uploadsOn ? 'File uploads are on for this tab.\n' : "File uploads are off for this tab. Type 'fileupload true' to allow them.\n");
      return 0;
    }
    let on: boolean;
    if (arg === 'true' || arg === 'on') on = true;
    else if (arg === 'false' || arg === 'off') on = false;
    else throw new CliError("Use 'fileupload true' or 'fileupload false'.");
    ctx.state.uploadsOn = on;
    ctx.ui.setUploads(on);
    ctx.out(on ? "File uploads are on for this tab. Drop files anywhere on the terminal, or type 'import'.\n" : 'File uploads are off for this tab.\n');
    return 0;
  },
};
