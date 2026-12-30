import type { Ctx } from '../shell/context';
import { CliError } from '../shell/errors';
import { sanitize } from '../shell/format';

function cleanMessage(raw: string): string {
  return raw
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 2000);
}

function save(ctx: Ctx, message: string): Promise<number> {
  return ctx.vfs.saveSnapshot(message).then((snap) => {
    ctx.out(`[checkpoint ${snap.id.slice(0, 7)}] ${sanitize(snap.message)}\n`);
    ctx.out(`Saved. ${ctx.vfs.snapshots.length} checkpoint${ctx.vfs.snapshots.length === 1 ? '' : 's'} kept (the last 50 are kept).\n`);
    return 0;
  });
}

export default {
  async run(ctx: Ctx): Promise<number> {
    const flagMsg = typeof ctx.args.flags.m === 'string' ? cleanMessage(ctx.args.flags.m) : undefined;
    const autoAccept = ctx.args.flags.y === true;

    if (flagMsg !== undefined) {
      if (!flagMsg) throw new CliError('The message is empty. Try: commit -m "fix: tidy notes"');
      return save(ctx, flagMsg);
    }

    const core = await import('../shell/prompt-core');
    const { classifyFiles } = await import('../engine/classify');
    const { data, analysis } = await core.promptBundle(ctx.vfs, { path: '' });
    if (!data.files.length) {
      ctx.out('Nothing changed since the last checkpoint.\n');
      const typed = cleanMessage(await ctx.ui.promptLine('Type a checkpoint message anyway, or press Enter alone to cancel: '));
      if (!typed) {
        ctx.out('Nothing was saved.\n');
        return 1;
      }
      return save(ctx, typed);
    }
    const facts = data.files.map((r) => r.facts).filter((f): f is NonNullable<typeof f> => !!f);
    const cls = classifyFiles(facts);
    const plan = analysis?.commit;
    const confidence = plan?.confidence ?? cls.info.confidence;
    const shown = plan ? plan.message.trimEnd() : cls.message;
    ctx.out(`Suggested commit (rules only, ${confidence} confidence):\n`);
    for (const line of shown.split('\n')) ctx.out(`  ${sanitize(line)}\n`);
    const reasons = plan && plan.reasons.length ? plan.reasons : cls.info.reasons;
    if (reasons.length) ctx.out(`  Reasons: ${sanitize(reasons.join('; '))}\n`);
    if (plan?.breaking || cls.breaking) ctx.out('  Note: an exported symbol was removed; add a breaking-change note if you keep the "!" in the header.\n');
    if (plan && plan.alternatives.length) ctx.out(`  Alternative: ${sanitize(plan.alternatives[0]!.subject)}\n`);
    let message = cleanMessage(plan ? plan.header : cls.subject) || 'chore: update files';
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
    return save(ctx, message);
  },
};
