import type { Ctx } from '../shell/context';
import { CliError } from '../shell/errors';
import { formatBytes } from '../shell/format';
import { tidyMessage } from '../lib/diff';
import { computeSummary, diffPrompt } from './summary-lib';
import { COMMIT_SYSTEM, generateWithModel, markModelDownloaded, modelDownloaded, selectedModel } from './llm-client';

function cleanMessage(raw: string): string {
  return raw
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 2000);
}

export default {
  async run(ctx: Ctx): Promise<number> {
    const flagMsg = typeof ctx.args.flags.m === 'string' ? cleanMessage(ctx.args.flags.m) : undefined;
    const autoAccept = ctx.args.flags.y === true;

    if (flagMsg !== undefined) {
      if (!flagMsg) throw new CliError('The message is empty. Try: commit -m "fix: tidy notes"');
      const snap = await ctx.vfs.saveSnapshot(flagMsg);
      ctx.out(`[checkpoint ${snap.id.slice(0, 7)}] ${snap.message}\n`);
      ctx.out(`Saved. ${ctx.vfs.snapshots.length} checkpoint${ctx.vfs.snapshots.length === 1 ? '' : 's'} kept (the last 50 are kept).\n`);
      return 0;
    }

    const data = await computeSummary(ctx);
    const draft = cleanMessage(data.draftMessage) || 'chore: no changes';
    ctx.out(`Draft message (rule-based, works without the model): ${draft}\n`);
    if (!data.rows.length) {
      ctx.out('Nothing changed since the last checkpoint.\n');
    }

    let message = draft;
    const chosen = selectedModel(ctx);
    if (chosen) {
      const info = await ctx.ui.clientInfo();
      const downloaded = await modelDownloaded(ctx, chosen.setting);
      if (!info.webgpu) {
        ctx.out("WebGPU is not available in this browser, so the local model can't run. Using the rule-based message.\n");
      } else if (!data.rows.length) {
        ctx.out('Nothing to describe; using the rule-based message.\n');
      } else {
        let allowed = downloaded;
        if (!downloaded) {
          const needBytes = (chosen.info.approxMB + 120) * 1024 * 1024;
          if (ctx.vfs.quota.free < needBytes) {
            ctx.out(
              `The summary model needs about ${chosen.info.approxMB} MB and only ${formatBytes(ctx.vfs.quota.free)} is free. Using the rule-based message instead.\n`,
            );
          } else {
            allowed = await ctx.ui.confirm(
              `The summary model is not downloaded yet (about ${chosen.info.approxMB} MB, one time).\n` +
                'It comes from Hugging Face. Your files are not sent anywhere. Download? (y/N)',
            );
          }
        }
        if (allowed) {
          try {
            ctx.out('Asking the local model... (Ctrl+C cancels)\n');
            const raw = await generateWithModel(ctx, {
              system: COMMIT_SYSTEM,
              user: `<diff>\n${diffPrompt(data.rows)}\n</diff>`,
              maxTokens: 40,
              temperature: 0.2,
            });
            await markModelDownloaded(ctx, chosen.setting);
            const tidy = tidyMessage(raw);
            if (tidy) {
              message = tidy;
              ctx.out(`Model message: ${message}\n`);
            } else {
              ctx.out('The model returned nothing usable. Using the rule-based message.\n');
            }
          } catch (e) {
            if ((e as Error)?.name === 'AbortError') throw e;
            ctx.out(`The model could not be used (${(e as Error).message}). Using the rule-based message.\n`);
          }
        }
      }
    } else {
      ctx.out("The summary model is off; using the rule-based message.\n");
    }
    message = cleanMessage(message) || draft;
    ctx.out(`Message: ${message}\n`);

    let accept = autoAccept;
    if (!autoAccept) accept = await ctx.ui.confirm('Save this checkpoint with this message? (y/N)');
    if (!accept) {
      const edited = cleanMessage(await ctx.ui.promptLine('Type a different message, or press Enter alone to cancel: '));
      if (!edited) {
        ctx.out('Nothing was saved.\n');
        return 1;
      }
      message = edited;
    }
    const snap = await ctx.vfs.saveSnapshot(message);
    ctx.out(`[checkpoint ${snap.id.slice(0, 7)}] ${snap.message}\n`);
    ctx.out(`Saved. ${ctx.vfs.snapshots.length} checkpoint${ctx.vfs.snapshots.length === 1 ? '' : 's'} kept (the last 50 are kept).\n`);
    return 0;
  },
};
