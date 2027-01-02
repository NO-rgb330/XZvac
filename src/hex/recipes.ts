/** Named allowlisted recipe library (`/home/user/hex-recipes.json`). */
import { parseRecipe, type CaseRecipeStep } from './casefile';

export const RECIPES_FORMAT = 'xzvac-hex-recipes';
export const RECIPES_VERSION = 1;
export const RECIPES_FILE = 'hex-recipes.json';
export const MAX_RECIPES = 100;

export interface SavedRecipe {
  name: string;
  steps: CaseRecipeStep[];
}

export interface RecipeLibrary {
  format: typeof RECIPES_FORMAT;
  version: typeof RECIPES_VERSION;
  recipes: SavedRecipe[];
}

export type RecipeParseResult = { ok: true; library: RecipeLibrary } | { ok: false; error: string };

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function validName(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const s = v.trim();
  if (!s || s.length > 60 || /[\u0000-\u001f\u007f]/.test(s)) return undefined;
  return s;
}

export function parseRecipeLibrary(input: unknown): RecipeParseResult {
  let value = input;
  if (typeof input === 'string') {
    if (input.length > 512 * 1024) return { ok: false, error: 'Recipe library is too large (limit 512 KB).' };
    try {
      value = JSON.parse(input);
    } catch {
      return { ok: false, error: 'Recipe library is not valid JSON.' };
    }
  }
  if (!isObj(value)) return { ok: false, error: 'Recipe library must be a JSON object.' };
  for (const k of Object.keys(value)) if (k !== 'format' && k !== 'version' && k !== 'recipes') return { ok: false, error: `Recipe library has an unknown key '${k}'.` };
  if (value.format !== RECIPES_FORMAT) return { ok: false, error: `format must be "${RECIPES_FORMAT}".` };
  if (value.version !== RECIPES_VERSION) return { ok: false, error: `Unsupported recipe library version ${String(value.version)}.` };
  if (!Array.isArray(value.recipes)) return { ok: false, error: 'recipes must be a list.' };
  if (value.recipes.length > MAX_RECIPES) return { ok: false, error: `A library can hold at most ${MAX_RECIPES} recipes.` };
  const out: SavedRecipe[] = [];
  const names = new Set<string>();
  for (let i = 0; i < value.recipes.length; i++) {
    const raw = value.recipes[i];
    if (!isObj(raw)) return { ok: false, error: `Recipe #${i + 1} must be an object.` };
    for (const k of Object.keys(raw)) if (k !== 'name' && k !== 'steps') return { ok: false, error: `Recipe #${i + 1} has an unknown key '${k}'.` };
    const name = validName(raw.name);
    if (!name) return { ok: false, error: `Recipe #${i + 1} name must be 1-60 printable characters.` };
    const key = name.toLowerCase();
    if (names.has(key)) return { ok: false, error: `Recipe name '${name}' is used more than once.` };
    names.add(key);
    const parsed = parseRecipe(JSON.stringify(raw.steps ?? []));
    if (!parsed.ok) return { ok: false, error: `Recipe '${name}': ${parsed.error}` };
    out.push({ name, steps: parsed.steps });
  }
  return { ok: true, library: { format: RECIPES_FORMAT, version: RECIPES_VERSION, recipes: out } };
}

export function serializeRecipeLibrary(library: RecipeLibrary): string {
  return JSON.stringify({ format: RECIPES_FORMAT, version: RECIPES_VERSION, recipes: library.recipes }, null, 2) + '\n';
}
