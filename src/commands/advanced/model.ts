import type { Ctx } from '../../shell/context';
import { CliError } from '../../shell/errors';

const MODELS: Record<string, { id: string; size: string; note: string }> = {
  'coder-1.5b': { id: 'Qwen2.5-Coder-1.5B-Instruct-q4f16_1-MLC', size: 'about 870 MB', note: 'default coder model' },
  small: { id: 'Qwen2.5-0.5B-Instruct-q4f16_1-MLC', size: 'about 280 MB', note: 'smaller general model' },
};

async function modelCaches(): Promise<string[]> {
  try {
    const keys = await caches.keys();
    return keys.filter((k) => k.toLowerCase().includes('webllm') || k.toLowerCase().includes('mlc'));
  } catch {
    return [];
  }
}

export default {
  async run(ctx: Ctx): Promise<number> {
    const action = (ctx.rawTokens[0] ?? 'status').toLowerCase();
    const setting = await ctx.vfs.getSetting<string>('summary.model', 'coder-1.5b');
    if (action === 'status' || action === 'show') {
      const info = await ctx.ui.clientInfo();
      const chosen = MODELS[setting];
      const cached = await modelCaches();
      const lines: string[] = [];
      lines.push(`  Setting        ${setting}`);
      lines.push(`  Model          ${chosen ? `${chosen.id} (${chosen.size}, ${chosen.note})` : setting === 'off' ? 'off (rule-based messages only)' : setting}`);
      lines.push(`  WebGPU         ${info.webgpu ? 'available' : 'not available (the model will not run)'}`);
      lines.push(`  Cached weights ${cached.length ? `cache storage has: ${cached.join(', ')}` : 'none found in Cache Storage'}`);
      lines.push('  Where from     Hugging Face on first use, only after you say yes. Your files are never sent.');
      lines.push('  Remove         model remove   (turns summary.model off and deletes cached weights)');
      ctx.out(lines.join('\n') + '\n');
      return 0;
    }
    if (action === 'remove') {
      const keys = await modelCaches();
      if (setting === 'off' && !keys.length) {
        ctx.out('The summary model is already off and nothing is cached.\n');
        return 0;
      }
      const ok = await ctx.ui.confirm('Remove the summary model setting and delete its cached weights (if any)? (y/N)');
      if (!ok) {
        ctx.out('Nothing was changed.\n');
        return 0;
      }
      await ctx.vfs.setSetting('summary.model', 'off');
      let removed = 0;
      for (const k of keys) {
        try {
          if (await caches.delete(k)) removed++;
        } catch {
          /* cache deletion refused */
        }
      }
      ctx.out(`summary.model is off. Deleted ${removed} cache${removed === 1 ? '' : 's'} of model weights.\n`);
      return 0;
    }
    throw new CliError("Use 'model status' or 'model remove'.");
  },
};
