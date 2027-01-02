import type { Ctx } from '../shell/context';
import { CliError } from '../shell/errors';
import { sanitize } from '../shell/format';
import { THEME_NAMES } from '../terminal/theme';

export interface Spec {
  key: string;
  values: string[];
  fallback: string;
  apply?: boolean;
}

const SPECS: Spec[] = [
  { key: 'theme', values: THEME_NAMES, fallback: 'cmd', apply: true },
  { key: 'font.size', values: ['8', '10', '12', '14', '16', '18', '20', '24', '28', '32', '40'], fallback: '16', apply: true },
  { key: 'prompt', values: ['cmd', 'unix'], fallback: 'cmd', apply: true },
  { key: 'splash', values: ['on', 'off'], fallback: 'on' },
  { key: 'sound', values: ['on', 'off'], fallback: 'off' },
  { key: 'verify.auto', values: ['on', 'off'], fallback: 'on' },
  { key: 'prompt.preset', values: ['review', 'commit', 'pr', 'refactor', 'tests', 'dataflow', 'explain', 'security', 'perf', 'changelog', 'custom'], fallback: 'review' },
  { key: 'prompt.tokens', values: ['4k', '8k', '32k', '128k', 'unlimited'], fallback: '8k' },
  { key: 'prompt.context', values: ['1', '3', '5', '10', 'full'], fallback: '3' },
  { key: 'prompt.view', values: ['split', 'diff', 'prompt'], fallback: 'split' },
  { key: 'optimize.auto', values: ['off', 'ask', 'on'], fallback: 'ask' },
];

const BY_KEY = new Map(SPECS.map((s) => [s.key, s]));

export function currentSettings(ctx: Ctx): Array<{ key: string; value: string }> {
  return SPECS.map((s) => ({ key: s.key, value: String(ctx.vfs.getSetting<unknown>(s.key, s.fallback)) }));
}

export default {
  async run(ctx: Ctx): Promise<number> {
    const [rawKey, ...rest] = ctx.rawTokens;
    if (rawKey?.toLowerCase() === 'export') {
      const m = await import('./settings-bundle');
      return m.exportSettingsBundle(ctx, SPECS, rest);
    }
    if (rawKey?.toLowerCase() === 'import') {
      const m = await import('./settings-bundle');
      return m.importSettingsBundle(ctx, BY_KEY, rest);
    }
    if (rawKey === undefined) {
      let out = '';
      for (const s of SPECS) {
        const v = String(ctx.vfs.getSetting<unknown>(s.key, s.fallback));
        out += `  ${s.key.padEnd(16)} ${sanitize(v).padEnd(12)} (${s.values.join(', ')})\n`;
      }
      ctx.out(out);
      return 0;
    }
    const key = rawKey.toLowerCase();
    const spec = BY_KEY.get(key);
    if (!spec) {
      throw new CliError(`There's no setting called '${sanitize(rawKey)}'. Type 'settings' to see them all.`);
    }
    const value = rest.join(' ').trim().toLowerCase();
    if (!value) {
      ctx.out(`${key} is ${String(ctx.vfs.getSetting<unknown>(key, spec.fallback))}.\n`);
      return 0;
    }
    if (spec.values.includes(value)) {
      await ctx.vfs.setSetting(key, value);
      if (spec.apply) ctx.ui.applySetting(key, value);
      ctx.out(`${key} set to ${value}.\n`);
      return 0;
    }
    if (key === 'font.size') {
      const n = Number(value);
      if (Number.isInteger(n) && n >= 8 && n <= 40) {
        await ctx.vfs.setSetting(key, n);
        ctx.ui.applySetting(key, n);
        ctx.out(`${key} set to ${n}.\n`);
        return 0;
      }
      throw new CliError('font.size must be a whole number from 8 to 40.');
    }
    throw new CliError(`'${spec.key}' can be: ${spec.values.join(', ')}.`);
  },
};
