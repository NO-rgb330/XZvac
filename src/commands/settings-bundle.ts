import type { Ctx } from '../shell/context';
import { CliError } from '../shell/errors';
import { sanitize } from '../shell/format';
import { resolve } from '../shell/paths';
import { validName } from '../vfs/names';
import { RECIPES_FILE, parseRecipeLibrary, serializeRecipeLibrary } from '../hex/recipes';

export interface SettingsSpec {
  key: string;
  values: string[];
  fallback: string;
  apply?: boolean;
}

const SETTINGS_BUNDLE_FORMAT = 'xzvac-workspace-settings';
const SETTINGS_BUNDLE_VERSION = 1;
const DEFAULT_BUNDLE_FILE = 'xzvac-settings.json';

function isPlain(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

async function readVfsText(ctx: Ctx, abs: string): Promise<string | undefined> {
  const node = ctx.vfs.tree.lookup(abs);
  if (!node || node.type !== 'file') return undefined;
  try {
    return await (await ctx.vfs.openBlob(node)).text();
  } catch {
    return undefined;
  }
}

async function writeVfsText(ctx: Ctx, abs: string, text: string): Promise<void> {
  if (!abs.startsWith('/home/user/')) throw new CliError('Settings bundles must be saved under /home/user.');
  const slash = abs.lastIndexOf('/');
  const parentPath = slash <= 0 ? '/' : abs.slice(0, slash);
  const name = abs.slice(slash + 1);
  if (!validName(name)) throw new CliError(`'${sanitize(name)}' is not a valid file name.`);
  const parent = ctx.vfs.tree.lookup(parentPath);
  if (!parent || parent.type !== 'dir') throw new CliError(`No folder called '${parentPath}'.`);
  const blob = new Blob([text], { type: 'application/json' });
  const existing = ctx.vfs.tree.lookup(abs);
  if (existing?.type === 'file') await ctx.vfs.replaceContent(existing, blob, { mime: 'application/json' });
  else if (existing) throw new CliError(`'${sanitize(name)}' is a folder.`);
  else await ctx.vfs.writeNewFile({ dirId: parent.id, name, source: blob, mime: 'application/json' });
  await ctx.vfs.flush().catch(() => undefined);
}

/** `settings export [file]`: writes settings, aliases, disabled commands, keybindings and recipes. */
export async function exportSettingsBundle(ctx: Ctx, specs: SettingsSpec[], rest: string[]): Promise<number> {
  const file = rest.join(' ').trim() || DEFAULT_BUNDLE_FILE;
  const abs = resolve(ctx.cwd, file);
  const settings: Record<string, unknown> = {};
  for (const s of specs) settings[s.key] = ctx.vfs.getSetting<unknown>(s.key, s.fallback);
  const build = ctx.vfs.getSetting<string>('build.activeVersion', '');
  if (build) settings['build.activeVersion'] = build;
  const aliases = ctx.vfs.getSetting<Record<string, unknown>>('aliases', {});
  const disabled = ctx.vfs.getSetting<string[]>('commands.disabled', []);
  const keybindings = ctx.vfs.getSetting<Record<string, unknown>>('keybindings', {});
  let recipes: unknown = null;
  const recipeText = await readVfsText(ctx, '/home/user/' + RECIPES_FILE);
  if (recipeText) {
    const parsed = parseRecipeLibrary(recipeText);
    if (parsed.ok) recipes = parsed.library;
  }
  const bundle = {
    format: SETTINGS_BUNDLE_FORMAT,
    version: SETTINGS_BUNDLE_VERSION,
    exportedAt: new Date().toISOString(),
    settings,
    aliases: isPlain(aliases) ? aliases : {},
    disabledCommands: Array.isArray(disabled) ? disabled.filter((x) => typeof x === 'string').slice(0, 500) : [],
    keybindings: isPlain(keybindings) ? keybindings : {},
    recipes,
  };
  await writeVfsText(ctx, abs, JSON.stringify(bundle, null, 2) + '\n');
  ctx.out(
    `Exported ${Object.keys(settings).length} setting(s), ${Object.keys(bundle.aliases).length} alias(es), ${bundle.disabledCommands.length} disabled command(s), ` +
      `${isPlain(recipes) && Array.isArray((recipes as { recipes?: unknown[] }).recipes) ? (recipes as { recipes: unknown[] }).recipes.length : 0} recipe(s) and keybindings to ${abs.replace('/home/user', 'C:\\home\\user')}.\n`,
  );
  return 0;
}

/** `settings import [file]`: validates a bundle and applies its valid parts. */
export async function importSettingsBundle(ctx: Ctx, byKey: Map<string, SettingsSpec>, rest: string[]): Promise<number> {
  const file = rest.join(' ').trim() || DEFAULT_BUNDLE_FILE;
  const abs = resolve(ctx.cwd, file);
  const text = await readVfsText(ctx, abs);
  if (text === undefined) throw new CliError(`No settings bundle called '${sanitize(file)}'.`);
  if (text.length > 1024 * 1024) throw new CliError('Settings bundle is too large (limit 1 MB).');
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new CliError('Settings bundle is not valid JSON.');
  }
  if (!isPlain(value)) throw new CliError('Settings bundle must be a JSON object.');
  for (const k of Object.keys(value)) {
    if (!['format', 'version', 'exportedAt', 'settings', 'aliases', 'disabledCommands', 'keybindings', 'recipes'].includes(k)) {
      throw new CliError(`Settings bundle has an unknown key '${sanitize(k)}'.`);
    }
  }
  if (value.format !== SETTINGS_BUNDLE_FORMAT) throw new CliError(`Not a ${SETTINGS_BUNDLE_FORMAT} file.`);
  if (value.version !== SETTINGS_BUNDLE_VERSION) throw new CliError(`Unsupported settings bundle version ${String(value.version)}.`);
  let appliedSettings = 0;
  if (isPlain(value.settings)) {
    for (const [key, raw] of Object.entries(value.settings)) {
      const spec = byKey.get(key);
      if (!spec) continue;
      const str = String(raw);
      if (!spec.values.includes(str)) continue;
      await ctx.vfs.setSetting(key, str);
      if (spec.apply) ctx.ui.applySetting(key, str);
      appliedSettings++;
    }
  }
  let appliedAliases = 0;
  if (isPlain(value.aliases)) {
    const aliases: Record<string, string> = {};
    for (const [name, command] of Object.entries(value.aliases).slice(0, 500)) {
      if (typeof command !== 'string') continue;
      const cleanName = name.trim().toLowerCase().slice(0, 60);
      const cleanCommand = command.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200);
      if (!cleanName || !/^[a-z0-9_.-]+$/i.test(cleanName) || !cleanCommand) continue;
      aliases[cleanName] = cleanCommand;
    }
    await ctx.vfs.setSetting('aliases', aliases);
    appliedAliases = Object.keys(aliases).length;
  }
  let appliedDisabled = 0;
  if (Array.isArray(value.disabledCommands)) {
    const list = value.disabledCommands.filter((x): x is string => typeof x === 'string' && /^[a-z0-9_.-]+$/i.test(x)).slice(0, 500);
    await ctx.vfs.setSetting('commands.disabled', list);
    appliedDisabled = list.length;
  }
  let appliedBindings = 0;
  if (isPlain(value.keybindings)) {
    const bindings: Record<string, string> = {};
    for (const [name, key] of Object.entries(value.keybindings).slice(0, 100)) {
      if (typeof key !== 'string' || !/^[A-Za-z0-9+_-]{1,40}$/.test(key)) continue;
      bindings[name.slice(0, 60)] = key;
    }
    await ctx.vfs.setSetting('keybindings', bindings);
    appliedBindings = Object.keys(bindings).length;
  }
  let appliedRecipes = 0;
  if (value.recipes !== null && value.recipes !== undefined) {
    const parsed = parseRecipeLibrary(JSON.stringify(value.recipes));
    if (!parsed.ok) throw new CliError(`Recipe section is invalid: ${parsed.error}`);
    await writeVfsText(ctx, '/home/user/' + RECIPES_FILE, serializeRecipeLibrary(parsed.library));
    appliedRecipes = parsed.library.recipes.length;
  }
  ctx.out(`Imported ${appliedSettings} setting(s), ${appliedAliases} alias(es), ${appliedDisabled} disabled command(s), ${appliedBindings} keybinding(s) and ${appliedRecipes} recipe(s).\n`);
  return 0;
}
