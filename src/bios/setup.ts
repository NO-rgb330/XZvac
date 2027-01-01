/**
 * Full-screen BIOS setup utility (runs in the independent verify worker, paints
 * coloured 80x25 frames into the page overlay). Tabs: Main, Adv, Boot, Alias,
 * Cmds, Data, Diag, Exit. Alias edits, disabled commands and the wipe action are
 * saved immediately; Boot settings are saved with F10 or on exit.
 */
import type { ClientInfo, KeyStream } from '../shell/protocol';
import type { BiosCommandInfo, BiosFrame, CheckResult } from '../shell/verify-format';
import { summarize } from '../shell/verify-format';
import { formatBytes } from '../shell/format';
import {
  Canvas, BLACK, BLUE, RED, LIGHTGRAY, DARKGRAY, WHITE,
} from './canvas';

export const TABS = ['Main', 'Adv', 'Boot', 'Alias', 'Cmds', 'Data', 'Diag', 'Exit'] as const;
export type Tab = (typeof TABS)[number];

const TAB_LABEL: Record<Tab, string> = { Main: 'Main', Adv: 'Adv', Boot: 'Boot', Alias: 'Alias', Cmds: 'Cmds', Data: 'Data', Diag: 'Diag', Exit: 'Exit' };
const LEFT_W = 52;
const RIGHT_W = 25;
const LEFT_X = 2;
const LEFT_INNER = 50;
const RIGHT_X = 56;
const RIGHT_INNER = 23;
const Y0 = 3;
const LAST_ROW = 21;

type Theme = 'gray' | 'blue';

export interface StorageView {
  used: number;
  limit: number;
  cap: number;
  browserQuota: number;
  free: number;
  files: number;
  dirs: number;
  pendingJournal: number;
  persisted: boolean;
}

/** Everything the setup utility needs from its host (the verify worker implements it). */
export interface SetupEnv {
  version: string;
  buildHash: string;
  buildDate: string;
  orphanAt: number;
  commands: BiosCommandInfo[];
  /** Show a frame, or hide the overlay with null. */
  render(frame: BiosFrame | null): void;
  enterScreen(kind: 'bios'): Promise<KeyStream>;
  applySetting(key: string, value: unknown): void | Promise<void>;
  saveSetting(key: string, value: unknown): Promise<void>;
  getSetting<T>(key: string, fallback: T): Promise<T>;
  clientInfo(): Promise<ClientInfo>;
  requestPersistence(): Promise<boolean>;
  storage(): Promise<StorageView>;
  runChecks(): AsyncIterable<CheckResult>;
  wipeAll(): Promise<void>;
  importText(accept: string): Promise<string | null>;
  exportText(name: string, text: string, mime?: string): void | Promise<void>;
}

export interface SetupResult {
  runAfter?: string;
  saved?: boolean;
  wiped?: boolean;
  checks?: CheckResult[];
}

interface Pending {
  splash: 'on' | 'off';
  prompt: 'cmd' | 'unix';
  theme: string;
  sound: 'on' | 'off';
  'font.size': number;
  'verify.auto': 'on' | 'off';
}

const DEFAULTS: Pending = {
  splash: 'on',
  prompt: 'cmd',
  theme: 'cmd',
  sound: 'off',
  'font.size': 16,
  'verify.auto': 'on',
};
const PENDING_KEYS = Object.keys(DEFAULTS) as Array<keyof Pending>;

type Item =
  | { kind: 'boot'; key: keyof Pending }
  | { kind: 'new-alias' }
  | { kind: 'alias-import' }
  | { kind: 'alias-export' }
  | { kind: 'alias'; name: string }
  | { kind: 'command'; cmd: BiosCommandInfo }
  | { kind: 'data'; id: 'persist' | 'backup' | 'fsck' | 'wipe' }
  | { kind: 'exit'; id: 'save' | 'discard' | 'defaults' };

interface Prompt {
  title: string;
  hint: string;
  value: string;
  max: number;
  purpose: 'alias-name' | 'alias-cmd' | 'alias-edit' | 'command-filter' | 'wipe';
  target?: string;
  error?: string | undefined;
}

const ALIAS_NAME = /^[a-z][a-z0-9_-]{0,23}$/;
const PRINTABLE_CONTROL = /[\u0000-\u001f\u007f]/g;

function padEnd(s: string, n: number, fill = ' '): string {
  return s.length >= n ? s.slice(0, n) : s + fill.repeat(n - s.length);
}

function errMsg(e: unknown): string {
  const m = (e as { message?: string } | undefined)?.message;
  return m && m.trim() ? m.trim() : String(e);
}

function dateText(ms: number): string {
  const d = new Date(ms);
  const p = (n: number): string => String(n).padStart(2, '0');
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  return `${days[d.getDay()]} ${p(d.getMonth() + 1)}/${p(d.getDate())}/${d.getFullYear()}`;
}

function timeText(ms: number): string {
  const d = new Date(ms);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function deviceMemoryLabel(): string {
  const gb = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  return typeof gb === 'number' ? `${gb} GB (browser bucket)` : 'not reported';
}

export async function runSetup(env: SetupEnv, opts: { theme?: Theme } = {}): Promise<SetupResult> {
  const theme: Theme = opts.theme === 'blue' ? 'blue' : 'gray';
  const bodyBg = theme === 'blue' ? BLUE : LIGHTGRAY;
  const bodyFg = theme === 'blue' ? LIGHTGRAY : BLACK;
  const rightBg = theme === 'blue' ? BLUE : LIGHTGRAY;
  const rightFg = theme === 'blue' ? WHITE : BLUE;

  let info: ClientInfo;
  try {
    info = await env.clientInfo();
  } catch {
    info = { chrome: 'unknown', renderer: 'unknown', platform: 'unknown', appInstalled: false, reducedMotion: false, webgpu: false };
  }
  let storage: StorageView = { used: 0, limit: 0, cap: 0, browserQuota: 0, free: 0, files: 0, dirs: 0, pendingJournal: 0, persisted: false };
  const refreshStorage = async (): Promise<void> => {
    try {
      storage = await env.storage();
    } catch {
      /* keep the last numbers */
    }
  };
  await refreshStorage();

  const loadPending = async (): Promise<Pending> => {
    const g = <T>(k: string, d: T): Promise<T> => env.getSetting<T>(k, d).catch(() => d);
    const splash = (await g<string>('splash', 'on')) === 'off' ? 'off' : 'on';
    const prompt = (await g<string>('prompt', 'cmd')) === 'unix' ? 'unix' : 'cmd';
    const themeName = String(await g<string>('theme', 'cmd')).toLowerCase();
    const sound = (await g<string>('sound', 'off')) === 'on' ? 'on' : 'off';
    const size = Number(await g<number>('font.size', 16)) || 16;
    const verifyAuto = (await g<string>('verify.auto', 'on')) === 'off' ? 'off' : 'on';
    return { splash, prompt, theme: themeName, sound, 'font.size': size, 'verify.auto': verifyAuto };
  };
  let saved: Pending = await loadPending();
  let pending: Pending = { ...saved };
  const isDirty = (): boolean => PENDING_KEYS.some((k) => pending[k] !== saved[k]);

  // User aliases (saved immediately on every change).
  const rawAliases = await env.getSetting<unknown>('aliases', {}).catch(() => ({}));
  const aliases: Record<string, string> = {};
  if (rawAliases && typeof rawAliases === 'object' && !Array.isArray(rawAliases)) {
    for (const [k, v] of Object.entries(rawAliases)) {
      if (typeof v === 'string' && ALIAS_NAME.test(k) && v.trim()) aliases[k] = v.trim();
    }
  }
  // Command list (from the core command registry, passed in the request).
  const commands: BiosCommandInfo[] = env.commands
    .filter((c) => c && typeof c.name === 'string' && !c.name.includes(' '))
    .map((c) => ({
      name: c.name.toLowerCase(),
      aliases: Array.isArray(c.aliases) ? c.aliases.filter((a) => typeof a === 'string' && !a.includes(' ')) : [],
      group: String(c.group ?? ''),
      summary: String(c.summary ?? ''),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const commandNames = new Set<string>();
  for (const c of commands) {
    commandNames.add(c.name);
    for (const a of c.aliases) commandNames.add(a.toLowerCase());
  }

  // Disabled commands (saved immediately). bios itself can never be disabled.
  const rawDisabled = await env.getSetting<unknown>('commands.disabled', []).catch(() => []);
  const disabled = new Set<string>(
    Array.isArray(rawDisabled)
      ? rawDisabled
          .filter((x): x is string => typeof x === 'string')
          .map((x) => x.toLowerCase())
          .filter((x) => commandNames.has(x))
      : [],
  );
  disabled.delete('bios');

  let tab = 0;
  const selection: Record<Tab, number> = { Main: 0, Adv: 0, Boot: 0, Alias: 0, Cmds: 0, Data: 0, Diag: 0, Exit: 0 };
  const scrolls: Record<Tab, number> = { Main: 0, Adv: 0, Boot: 0, Alias: 0, Cmds: 0, Data: 0, Diag: 0, Exit: 0 };
  let helpOpen = false;
  let status = 'Enter chooses · ←→ switches tabs · F1 help · F10 saves and exits';
  let prompt: Prompt | undefined;
  let cmdFilter = '';
  let exitAsk = false;
  let running = true;
  let wiped = false;
  const result: SetupResult = {};
  let checks: CheckResult[] = [];
  let checksRunning = false;

  const curTab = (): Tab => TABS[tab] ?? 'Main';
  const aliasNames = (): string[] => Object.keys(aliases).sort((a, b) => a.localeCompare(b));

  function itemsFor(t: Tab): Item[] {
    switch (t) {
      case 'Boot':
        return PENDING_KEYS.map((key) => ({ kind: 'boot', key }) as Item);
      case 'Alias':
        return [
          { kind: 'new-alias' },
          { kind: 'alias-import' },
          { kind: 'alias-export' },
          ...aliasNames().map((name) => ({ kind: 'alias', name }) as Item),
        ];
      case 'Cmds': {
        const q = cmdFilter.trim().toLowerCase();
        const shown = q
          ? commands.filter((c) => c.name.includes(q) || c.aliases.some((a) => a.toLowerCase().includes(q)) || c.group.toLowerCase().includes(q) || c.summary.toLowerCase().includes(q))
          : commands;
        return shown.map((cmd) => ({ kind: 'command', cmd }) as Item);
      }
      case 'Data':
        return [
          { kind: 'data', id: 'persist' },
          { kind: 'data', id: 'backup' },
          { kind: 'data', id: 'fsck' },
          { kind: 'data', id: 'wipe' },
        ];
      case 'Exit':
        return [{ kind: 'exit', id: 'save' }, { kind: 'exit', id: 'discard' }, { kind: 'exit', id: 'defaults' }];
      default:
        return [];
    }
  }

  function clampSelection(t: Tab): number {
    const list = itemsFor(t);
    const max = Math.max(0, list.length - 1);
    const cur = Math.max(0, Math.min(max, selection[t]));
    selection[t] = cur;
    return cur;
  }

  function selectedItem(): Item | undefined {
    const t = curTab();
    const list = itemsFor(t);
    return list[clampSelection(t)];
  }

  function moveSelection(delta: number): void {
    const t = curTab();
    const list = itemsFor(t);
    if (!list.length) return;
    selection[t] = Math.max(0, Math.min(list.length - 1, clampSelection(t) + delta));
  }

  function scrolledWindow(t: Tab, visible: number): { list: Item[]; start: number } {
    const list = itemsFor(t);
    if (!list.length) return { list, start: 0 };
    const sel = clampSelection(t);
    const maxStart = Math.max(0, list.length - visible);
    let start = Math.max(0, Math.min(maxStart, scrolls[t]));
    if (sel < start) start = sel;
    if (sel >= start + visible) start = sel - visible + 1;
    start = Math.max(0, Math.min(maxStart, start));
    scrolls[t] = start;
    return { list, start };
  }

  // ------------------------------------------------------------------ drawing

  const row = (c: Canvas, y: number, text: string, sel = false, fg?: number, bg?: number, width = LEFT_INNER): void => {
    const b = sel ? BLUE : (bg ?? bodyBg);
    const f = sel ? WHITE : (fg ?? bodyFg);
    c.fill(LEFT_X, y, width, ' ', f, b);
    c.textClip(LEFT_X, y, text, width, f, b, sel);
  };

  function drawPrompt(c: Canvas): void {
    const p = prompt;
    if (!p) return;
    const w = 64, h = 9, x = 8, y = 7;
    c.box(x, y, w, h, BLACK, LIGHTGRAY, p.title);
    const hintLines = p.hint.split('\n').slice(0, 2);
    for (let i = 0; i < hintLines.length; i++) c.textClip(x + 2, y + 1 + i, hintLines[i]!, w - 4, BLACK, LIGHTGRAY);
    const vx = x + 2, vw = w - 4;
    c.fill(vx, y + 4, vw, ' ', BLACK, WHITE);
    const shown = p.value.length > vw - 2 ? p.value.slice(p.value.length - (vw - 2)) : p.value;
    c.text(vx, y + 4, shown, BLACK, WHITE);
    c.put(vx + Math.min(vw - 1, [...shown].length), y + 4, ' ', WHITE, BLACK);
    if (p.error) c.textClip(x + 2, y + 5, p.error, w - 4, RED, LIGHTGRAY);
    c.textClip(x + 2, y + 7, 'Enter accepts · Esc cancels', w - 4, DARKGRAY, LIGHTGRAY);
  }

  function drawMain(c: Canvas): void {
    let y = Y0;
    const put = (text: string): void => {
      if (y <= LAST_ROW) row(c, y, text);
      y++;
    };
    const kv = (k: string, v: string): void => put(`${padEnd(k, 22)}: ${v}`);
    put('System Overview');
    put('──────────────────────────────────────────────');
    kv('BIOS Version', env.version);
    kv('Build Hash', env.buildHash);
    kv('Build Date', env.buildDate);
    put('');
    put('Processor');
    kv('  Logical Cores', String(navigator.hardwareConcurrency || 'unknown'));
    put('Memory');
    kv('  Device Memory', deviceMemoryLabel());
    put('Host');
    kv('  Browser', `Chrome ${info.chrome}`);
    kv('  Isolated', typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated ? 'Yes' : 'No');
    kv('  Verify worker', 'independent (BIOS + self-check)');
    put('');
    kv('System Time', `[${timeText(Date.now())}]`);
    kv('System Date', `[${dateText(Date.now())}]`);
  }

  function drawAdv(c: Canvas): void {
    let y = Y0;
    const put = (text: string): void => {
      if (y <= LAST_ROW) row(c, y, text);
      y++;
    };
    const kv = (k: string, v: string): void => put(`${padEnd(k, 22)}: ${v}`);
    put('Advanced Settings');
    put('──────────────────────────────────────────────');
    kv('Renderer', info.renderer);
    kv('Isolation', typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated ? 'cross-origin isolated' : 'not isolated');
    kv('SharedArrayBuffer', typeof SharedArrayBuffer !== 'undefined' ? 'present' : 'missing');
    kv('WebGPU', info.webgpu ? 'available' : 'not available');
    kv('Device Memory', deviceMemoryLabel());
    put('');
    put('Workers and pools');
    kv('  I/O workers', 'lazy, idle-release (core)');
    kv('  Verify worker', 'independent (BIOS, checks)');
    kv('  Chunk size', '256 KB per blob write');
    put('');
    put('Aliases and disabled commands are saved the moment you change them.');
    put('Boot settings are saved with F10 (or when you confirm on exit).');
  }

  function bootValue(key: keyof Pending, p: Pending): string {
    switch (key) {
      case 'splash':
        return p.splash === 'on' ? 'On' : 'Off';
      case 'prompt':
        return p.prompt === 'cmd' ? 'Cmd (C:\\>)' : 'Unix (~ $)';
      case 'theme':
        return p.theme;
      case 'sound':
        return p.sound === 'on' ? 'On' : 'Off';
      case 'font.size':
        return `${p['font.size']} px`;
      case 'verify.auto':
        return p['verify.auto'] === 'on' ? 'On' : 'Off';
    }
  }

  const BOOT_LABEL: Record<keyof Pending, string> = {
    splash: 'Splash Screen',
    prompt: 'Prompt Style',
    theme: 'Colour Theme',
    sound: 'Sound (beep)',
    'font.size': 'Font Size',
    'verify.auto': 'Background self-check',
  };

  function drawBoot(c: Canvas): void {
    row(c, Y0, 'Boot Settings');
    row(c, Y0 + 1, '──────────────────────────────────────────────');
    row(c, Y0 + 2, '  (changes are saved with F10)');
    const sel = clampSelection('Boot');
    PENDING_KEYS.forEach((key, i) => {
      const yy = Y0 + 4 + i;
      row(c, yy, ` ${i === sel ? '►' : ' '} ${padEnd(BOOT_LABEL[key], 21)}: [${bootValue(key, pending)}]`, i === sel);
    });
    row(c, Y0 + 4 + PENDING_KEYS.length, '   Font                 : [IBM VGA 8x16]');
    row(c, Y0 + 5 + PENDING_KEYS.length, '   F9 loads the defaults shown above.');
  }

  function drawAliases(c: Canvas): void {
    const names = aliasNames();
    row(c, Y0, `User aliases (${names.length})`);
    row(c, Y0 + 1, '──────────────────────────────────────────────');
    const visible = LAST_ROW - (Y0 + 3) + 1;
    const { list, start } = scrolledWindow('Alias', visible);
    const sel = selection.Alias;
    let drew = 0;
    for (let i = 0; i < visible; i++) {
      const idx = start + i;
      const item = list[idx];
      if (!item) break;
      const yy = Y0 + 3 + i;
      if (item.kind === 'new-alias') row(c, yy, ' ► New alias...', idx === sel);
      else if (item.kind === 'alias-import') row(c, yy, ' ► Import aliases and disabled list...', idx === sel);
      else if (item.kind === 'alias-export') row(c, yy, ' ► Export aliases and disabled list...', idx === sel);
      else if (item.kind === 'alias') row(c, yy, `   ${padEnd(item.name, 14)} = ${aliases[item.name] ?? ''}`, idx === sel);
      drew++;
    }
    if (!drew) row(c, Y0 + 3, ' (no aliases yet)');
    row(c, LAST_ROW - 1, '   I import - E export - N new - D delete', false, DARKGRAY, bodyBg);
    if (names.length > visible - 3) row(c, LAST_ROW - 0, `   showing ${Math.min(list.length, start + visible)} of ${list.length}`, false, DARKGRAY, bodyBg);
  }

  function drawCommands(c: Canvas): void {
    const on = commands.filter((x) => !disabled.has(x.name)).length;
    const filterTxt = cmdFilter ? `  [filter: ${cmdFilter}]` : '  [/ to filter]';
    row(c, Y0, `Commands: ${on} on, ${disabled.size} off${filterTxt}`);
    row(c, Y0 + 1, '──────────────────────────────────────────────');
    const visible = LAST_ROW - (Y0 + 3) + 1;
    const { list, start } = scrolledWindow('Cmds', visible);
    const sel = selection.Cmds;
    let drew = 0;
    for (let i = 0; i < visible; i++) {
      const item = list[start + i];
      if (!item || item.kind !== 'command') continue;
      const cmd = item.cmd;
      const off = disabled.has(cmd.name);
      const aliasTxt = cmd.aliases.length ? ` (${cmd.aliases.slice(0, 2).join(',')})` : '';
      const yy = Y0 + 3 + i;
      row(c, yy, ` [${off ? 'OFF' : 'ON '}] ${padEnd(cmd.name, 12)}${aliasTxt}${cmd.summary ? ` - ${cmd.summary}` : ''}`, start + i === sel);
      drew++;
    }
    if (!drew) row(c, Y0 + 3, ` (no commands match '${cmdFilter}')`);
  }

  function drawData(c: Canvas): void {
    let y = Y0;
    const put = (text: string): void => {
      if (y <= LAST_ROW) row(c, y, text);
      y++;
    };
    const kv = (k: string, v: string): void => put(`${padEnd(k, 20)}: ${v}`);
    put('Storage and security');
    put('──────────────────────────────────────────────');
    kv('Browser quota', storage.browserQuota > 0 ? formatBytes(storage.browserQuota) : 'not reported');
    kv('Policy cap', formatBytes(storage.cap));
    kv('Effective limit', formatBytes(storage.limit));
    kv('Used', formatBytes(storage.used));
    kv('Free', formatBytes(storage.free));
    kv('Files / Folders', `${storage.files} / ${storage.dirs}`);
    kv('Journal pending', String(storage.pendingJournal));
    kv('Persistence', storage.persisted ? 'granted' : 'not granted');
    kv('Orphan scan', env.orphanAt ? `last scan ${timeText(env.orphanAt)}` : 'no scan yet this session');
    put('──────────────────────────────────────────────');
    const items = itemsFor('Data');
    const sel = clampSelection('Data');
    const label: Record<string, string> = {
      persist: '► Request Persistence',
      backup: '► Back Up Now',
      fsck: '► Run File System Check',
      wipe: '► Wipe ALL filesystem data (start a new slate)',
    };
    items.forEach((it, i) => {
      if (it.kind === 'data') row(c, y + i, ` ${label[it.id] ?? ''}`, i === sel);
    });
  }

  function drawDiag(c: Canvas): void {
    row(c, Y0, 'Power-On Self Test results');
    row(c, Y0 + 1, '──────────────────────────────────────────────');
    let y = Y0 + 2;
    if (!checks.length) row(c, y++, checksRunning ? ' Running checks...' : ' Press F5 to run the checks.');
    for (const ck of checks.slice(0, 14)) {
      if (y > Y0 + 16) break;
      const tag = ck.status === 'ok' ? '[ OK ]' : ck.status === 'warn' ? '[WARN]' : '[FAIL]';
      row(c, y, ` ${padEnd(ck.label, 16, '.')} ${tag} ${ck.value}`, false);
      y++;
    }
    if (checks.length) {
      const s = summarize(checks);
      row(c, Y0 + 17, ` ${s.ok} passed  ${s.warn} warning${s.warn === 1 ? '' : 's'}  ${s.fail} failed${checksRunning ? '  (running...)' : ''}`);
      row(c, Y0 + 18, ' Log: C:\\system\\logs\\bios.log');
    }
  }

  function drawExit(c: Canvas): void {
    row(c, Y0, 'Exit Options');
    row(c, Y0 + 1, '──────────────────────────────────────────────');
    const labels: Record<string, string> = {
      save: '► Save Changes and Exit',
      discard: '► Discard Changes and Exit',
      defaults: '► Load Setup Defaults',
    };
    const items = itemsFor('Exit');
    const sel = clampSelection('Exit');
    items.forEach((it, i) => {
      if (it.kind === 'exit') row(c, Y0 + 3 + i, ` ${labels[it.id] ?? ''}`, i === sel);
    });
    row(c, Y0 + 8, isDirty() ? '   You have unsaved Boot settings.' : '   No unsaved Boot settings.');
    row(c, Y0 + 10, '   F10 saves across every tab and exits.');
  }

  function keyLegend(): Array<[string, string]> {
    return [
      ['←→', 'Select tab'],
      ['↑↓', 'Select item'],
      ['Enter', 'Choose'],
      ['F1', 'Help'],
      ['F5', 'Run checks'],
      ['F10', 'Save + exit'],
      ['ESC', 'Exit'],
    ];
  }

  function helpLines(t: Tab): string[] {
    switch (t) {
      case 'Main':
        return ['Main', 'Shows what the browser', 'reports about this', 'machine. Read only.'];
      case 'Adv':
        return ['Adv', 'Isolation, renderer and', 'worker pools. Read only.', 'Chunk size is fixed at', '256 KB per write.'];
      case 'Boot':
        return ['Boot Settings', '+/- or Enter changes', 'a value. F10 saves and', 'exits. F9 loads the', 'defaults.'];
      case 'Alias':
        return ['Aliases', 'Make your own commands.', 'Enter edits, N creates,', 'D deletes, I imports', 'JSON, E exports JSON.', 'The alias runs its command', 'text plus any arguments', 'typed after the alias name.'];
      case 'Cmds':
        return ['Commands', 'Enter toggles the', 'highlighted command.', '/ filters by name, alias,', 'group or summary.', 'F9 enables every', 'command. Disabled', 'commands refuse to run.', 'bios cannot be disabled.'];
      case 'Data':
        return ['Data & Security', 'Enter runs an item.', 'Persistence is up to', 'Chrome. Wipe deletes all', 'files, checkpoints,', 'settings and aliases and', 'starts a new slate.'];
      case 'Diag':
        return ['Diagnostics', 'F5 re-runs every check', 'in the independent', 'verify worker. Each line', 'calls a real browser API.'];
      case 'Exit':
        return ['Exit', 'F10 saves Boot settings', 'and exits. Esc exits and', 'asks when Boot settings', 'changed.'];
    }
  }

  function render(): void {
    if (!running && !wiped) return;
    const c = new Canvas(bodyFg, bodyBg);
    // Row 1: title bar
    c.rowBg(0, WHITE, BLUE);
    c.center(0, 'XZvac BIOS SETUP UTILITY', WHITE, BLUE, true);
    // Row 2: tab bar
    c.rowBg(1, BLUE, LIGHTGRAY);
    let tx = 2;
    for (let i = 0; i < TABS.length; i++) {
      const t = TABS[i]!;
      const active = i === tab;
      c.text(tx, 1, padEnd(` ${TAB_LABEL[t]} `, 9), active ? WHITE : BLUE, active ? BLUE : LIGHTGRAY, active);
      tx += 9;
    }
    c.fill(tx, 1, 80 - tx, ' ', BLUE, LIGHTGRAY);
    // Pane borders
    const lx = 0;
    const rx = 1 + LEFT_W;
    const ex = 2 + LEFT_W + RIGHT_W;
    c.put(lx, 2, '┌', bodyFg, bodyBg);
    c.fill(1, 2, LEFT_W, '─', bodyFg, bodyBg);
    c.put(rx, 2, '┬', bodyFg, bodyBg);
    c.fill(rx + 1, 2, RIGHT_W, '─', bodyFg, bodyBg);
    c.put(ex, 2, '┐', bodyFg, bodyBg);
    for (let y = Y0; y <= LAST_ROW; y++) {
      c.put(lx, y, '│', bodyFg, bodyBg);
      c.fill(1, y, LEFT_W, ' ', bodyFg, bodyBg);
      c.put(rx, y, '│', bodyFg, bodyBg);
      c.fill(rx + 1, y, RIGHT_W, ' ', rightFg, rightBg);
      c.put(ex, y, '│', bodyFg, bodyBg);
    }
    c.put(lx, 22, '└', bodyFg, bodyBg);
    c.fill(1, 22, LEFT_W, '─', bodyFg, bodyBg);
    c.put(rx, 22, '┴', bodyFg, bodyBg);
    c.fill(rx + 1, 22, RIGHT_W, '─', bodyFg, bodyBg);
    c.put(ex, 22, '┘', bodyFg, bodyBg);

    const t = curTab();
    // Right pane: help (or the general help) + key legend.
    let help: string[];
    if (helpOpen) {
      help = ['General help', '', '← →  switch between tabs.', '↑ ↓  move the highlight.', 'Enter  open or toggle an item.', '+ / -  change Boot values.', 'F5  re-run every check.', 'F9  defaults / enable all.', 'F10  save and leave.', 'Esc  leave (asks if needed).'];
    } else {
      help = helpLines(t);
    }
    let ry = 0;
    for (const line of help) {
      if (ry >= 17) break;
      c.textClip(RIGHT_X, Y0 + ry, line, RIGHT_INNER, ry === 0 && !helpOpen ? rightFg : rightFg, rightBg, ry === 0 && !helpOpen);
      ry++;
    }
    const legend = keyLegend();
    const legStart = Math.max(ry + 1, 19 - legend.length - 1);
    for (let i = 0; i < legend.length; i++) {
      const yy = Y0 + legStart + i;
      if (yy > LAST_ROW) break;
      const [k, v] = legend[i]!;
      c.textClip(RIGHT_X, yy, `${padEnd(k, 6)}${v}`, RIGHT_INNER, rightFg, rightBg);
    }

    if (t === 'Main') drawMain(c);
    else if (t === 'Adv') drawAdv(c);
    else if (t === 'Boot') drawBoot(c);
    else if (t === 'Alias') drawAliases(c);
    else if (t === 'Cmds') drawCommands(c);
    else if (t === 'Data') drawData(c);
    else if (t === 'Diag') drawDiag(c);
    else drawExit(c);

    // Footer + status line
    const footer = isDirty()
      ? `  v${env.version}  XZvac Firmware (simulated). Values are live.  *unsaved`
      : `  v${env.version}  XZvac Firmware (simulated). Values are live.`;
    c.rowBg(23, WHITE, BLUE);
    c.textClip(0, 23, padEnd(footer, 80), 80, WHITE, BLUE);
    c.rowBg(24, status ? WHITE : BLACK, BLACK);
    c.textClip(0, 24, padEnd(`  ${status}`, 80), 80, status ? WHITE : BLACK, BLACK);

    if (exitAsk) {
      c.box(22, 9, 36, 5, BLACK, LIGHTGRAY, 'Save configuration?');
      c.textClip(25, 11, '[ Y ] Yes      [ N ] No', 30, BLACK, LIGHTGRAY, true);
      c.textClip(25, 12, 'Esc cancels', 30, DARKGRAY, LIGHTGRAY);
    }
    if (prompt) drawPrompt(c);
    env.render(c.toFrame(bodyBg));
  }

  // ------------------------------------------------------------------ actions

  async function saveAliases(): Promise<void> {
    await env.saveSetting('aliases', { ...aliases });
  }

  async function saveDisabled(): Promise<void> {
    await env.saveSetting('commands.disabled', [...disabled].sort());
  }

  async function applyPending(): Promise<void> {
    for (const k of PENDING_KEYS) {
      if (pending[k] === saved[k]) continue;
      await env.saveSetting(k, pending[k]);
      if (k === 'theme') await env.saveSetting('colors', undefined);
      await env.applySetting(k, pending[k]);
    }
    saved = { ...pending };
    await refreshStorage();
    status = 'Settings saved.';
  }

  function cycleBoot(key: keyof Pending, dir = 1): void {
    const step = dir >= 0 ? 1 : -1;
    if (key === 'splash') pending.splash = pending.splash === 'on' ? 'off' : 'on';
    else if (key === 'prompt') pending.prompt = pending.prompt === 'cmd' ? 'unix' : 'cmd';
    else if (key === 'sound') pending.sound = pending.sound === 'off' ? 'on' : 'off';
    else if (key === 'verify.auto') pending['verify.auto'] = pending['verify.auto'] === 'on' ? 'off' : 'on';
    else if (key === 'theme') {
      const opts = ['cmd', 'light', 'amber', 'green'];
      const i = Math.max(0, opts.indexOf(pending.theme));
      pending.theme = opts[(i + step + opts.length) % opts.length]!;
    } else if (key === 'font.size') {
      const next = pending['font.size'] + step * 2;
      pending['font.size'] = next > 40 ? 8 : next < 8 ? 40 : next;
    }
    status = '';
  }

  async function toggleCommand(name: string): Promise<void> {
    if (name === 'bios') {
      status = "'bios' can never be disabled.";
      return;
    }
    if (!commandNames.has(name)) return;
    const was = disabled.has(name);
    if (was) disabled.delete(name);
    else disabled.add(name);
    try {
      await saveDisabled();
      status = `'${name}' is now ${was ? 'enabled' : 'disabled'}.`;
    } catch (e) {
      if (was) disabled.add(name);
      else disabled.delete(name);
      status = `Could not save: ${errMsg(e)}`;
    }
  }

  async function enableAllCommands(): Promise<void> {
    if (!disabled.size) {
      status = 'Every command is already enabled.';
      return;
    }
    const backup = new Set(disabled);
    disabled.clear();
    try {
      await saveDisabled();
      status = 'All commands enabled.';
    } catch (e) {
      for (const x of backup) disabled.add(x);
      status = `Could not save: ${errMsg(e)}`;
    }
  }

  function openPrompt(p: Prompt): void {
    prompt = p;
    status = '';
  }

  function openNewAlias(): void {
    openPrompt({
      title: 'New alias: name',
      hint: 'Alias names: 1-24 characters, a-z 0-9 _ or -,\nstarting with a letter. Existing commands are reserved.',
      value: '',
      max: 24,
      purpose: 'alias-name',
    });
  }

  function openEditAlias(name: string): void {
    openPrompt({
      title: `Edit alias '${name}'`,
      hint: 'The alias runs this command text followed by\nwhatever arguments you type after the alias.',
      value: aliases[name] ?? '',
      max: 160,
      purpose: 'alias-edit',
      target: name,
    });
  }

  function parseAliasMap(raw: unknown): { map: Record<string, string>; bad: number } {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('not an alias object');
    const map: Record<string, string> = {};
    let bad = 0;
    for (const [k, v] of Object.entries(raw)) {
      const name = k.trim().toLowerCase();
      if (!ALIAS_NAME.test(name) || commandNames.has(name) || typeof v !== 'string') {
        bad++;
        continue;
      }
      const cmdText = v.replace(PRINTABLE_CONTROL, '').trim().slice(0, 160);
      if (!cmdText) {
        bad++;
        continue;
      }
      map[name] = cmdText;
    }
    return { map, bad };
  }

  async function importAliasLists(): Promise<void> {
    let text: string | null;
    try {
      text = await env.importText('.json,application/json');
    } catch (e) {
      status = `Import failed: ${errMsg(e)}`;
      return;
    }
    if (text === null) {
      status = 'Import cancelled.';
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      status = 'Import failed: not valid JSON.';
      return;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      status = 'Import failed: expected a JSON object.';
      return;
    }
    const root = parsed as Record<string, unknown>;
    let aliasesIn: Record<string, string> = {};
    let badAliases = 0;
    if (root.aliases !== undefined) {
      try {
        const parsedMap = parseAliasMap(root.aliases);
        aliasesIn = parsedMap.map;
        badAliases = parsedMap.bad;
      } catch (e) {
        status = `Import failed: ${errMsg(e)}`;
        return;
      }
    }
    const disabledIn = new Set<string>();
    let badCommands = 0;
    if (root.disabled !== undefined) {
      if (!Array.isArray(root.disabled)) {
        status = 'Import failed: disabled must be an array.';
        return;
      }
      for (const item of root.disabled) {
        if (typeof item !== 'string') {
          badCommands++;
          continue;
        }
        const name = item.trim().toLowerCase();
        if (!commandNames.has(name) || name === 'bios') {
          badCommands++;
          continue;
        }
        disabledIn.add(name);
      }
    }
    const nextAliases: Record<string, string> = { ...aliases };
    let added = 0;
    let updated = 0;
    for (const [k, v] of Object.entries(aliasesIn)) {
      if (k in nextAliases) {
        if (nextAliases[k] !== v) updated++;
      } else added++;
      nextAliases[k] = v;
    }
    const nextDisabled = new Set<string>([...disabled, ...disabledIn]);
    nextDisabled.delete('bios');
    const disabledChanged = nextDisabled.size !== disabled.size || [...nextDisabled].some((x) => !disabled.has(x));
    if (!added && !updated && !disabledChanged) {
      status = `Nothing to import${badAliases + badCommands ? ` (${badAliases + badCommands} skipped).` : '.'}`;
      return;
    }
    try {
      if (added || updated) await env.saveSetting('aliases', nextAliases);
      if (disabledChanged) await env.saveSetting('commands.disabled', [...nextDisabled].sort());
    } catch (e) {
      status = `Could not save: ${errMsg(e)}`;
      return;
    }
    for (const k of Object.keys(aliases)) delete aliases[k];
    Object.assign(aliases, nextAliases);
    disabled.clear();
    for (const x of nextDisabled) disabled.add(x);
    selection.Alias = 0;
    selection.Cmds = 0;
    status = `Imported ${added} new and ${updated} updated aliases, ${disabledIn.size} disabled entries${badAliases + badCommands ? ` (${badAliases + badCommands} skipped)` : ''}.`;
  }

  async function exportAliasLists(): Promise<void> {
    const payload = JSON.stringify(
      { format: 'xzvac-bios-lists', version: 1, aliases: { ...aliases }, disabled: [...disabled].sort() },
      null,
      2,
    ) + '\n';
    try {
      await env.exportText('xzvac-bios-lists.json', payload, 'application/json');
      status = `Exported ${aliasNames().length} aliases and ${disabled.size} disabled commands.`;
    } catch (e) {
      status = `Export failed: ${errMsg(e)}`;
    }
  }

  async function submitPrompt(): Promise<void> {
    const p = prompt;
    if (!p) return;
    if (p.purpose === 'command-filter') {
      cmdFilter = p.value.replace(PRINTABLE_CONTROL, '').trim().slice(0, 32);
      prompt = undefined;
      selection.Cmds = 0;
      scrolls.Cmds = 0;
      status = cmdFilter ? `Showing commands matching '${cmdFilter}'.` : 'Command filter cleared.';
      return;
    }
    if (p.purpose === 'alias-name') {
      const name = p.value.trim().toLowerCase();
      if (!ALIAS_NAME.test(name)) {
        p.error = 'Invalid name: use a-z, 0-9, _ or - (1-24 chars, letter first).';
        return;
      }
      if (commandNames.has(name)) {
        p.error = `'${name}' is already a command. Pick another name.`;
        return;
      }
      if (name in aliases) {
        p.error = `Alias '${name}' already exists. Edit it instead.`;
        return;
      }
      prompt = {
        title: `Command for alias '${name}'`,
        hint: 'The alias runs this command text followed by\nwhatever arguments you type after the alias.',
        value: '',
        max: 160,
        purpose: 'alias-cmd',
        target: name,
      };
      return;
    }
    if (p.purpose === 'alias-cmd' || p.purpose === 'alias-edit') {
      const cmdText = p.value.replace(PRINTABLE_CONTROL, '').trim();
      if (!cmdText) {
        p.error = 'Type the command text for this alias.';
        return;
      }
      const name = p.target ?? '';
      const prev = aliases[name];
      aliases[name] = cmdText;
      try {
        await saveAliases();
      } catch (e) {
        if (prev === undefined) delete aliases[name];
        else aliases[name] = prev;
        p.error = `Could not save: ${errMsg(e)}`;
        return;
      }
      prompt = undefined;
      selection.Alias = aliasNames().indexOf(name) + 3;
      status = `Alias '${name}' saved: ${name} runs '${cmdText}'.`;
      return;
    }
    // wipe
    if (p.value.trim().toUpperCase() !== 'WIPE') {
      p.error = 'Type WIPE exactly (or press Esc to cancel).';
      return;
    }
    prompt = undefined;
    status = 'Deleting all filesystem data...';
    render();
    try {
      await env.wipeAll();
    } catch (e) {
      status = `Wipe failed: ${errMsg(e)}`;
      return;
    }
    wiped = true;
    result.wiped = true;
    status = 'All filesystem data was deleted. Starting a fresh slate...';
    render();
    running = false;
  }

  async function handlePromptKey(key: string): Promise<void> {
    const p = prompt;
    if (!p) return;
    if (key === '\r' || key === '\n') {
      await submitPrompt();
      return;
    }
    if (key === '\x1b' || key === '\x03') {
      prompt = undefined;
      status = 'Cancelled.';
      return;
    }
    if (key === '\x7f' || key === '\b') {
      p.value = p.value.slice(0, -1);
      p.error = undefined;
      return;
    }
    if (key.length === 1 && key >= ' ' && key !== '\x7f') {
      if (p.value.length < p.max) p.value += key;
      p.error = undefined;
    }
  }

  function requestExit(): void {
    if (isDirty()) {
      exitAsk = true;
      status = 'Save configuration?';
      return;
    }
    running = false;
  }

  async function handleExitKey(key: string): Promise<void> {
    if (key === 'y' || key === 'Y') {
      exitAsk = false;
      try {
        await applyPending();
      } catch (e) {
        status = `Could not save: ${errMsg(e)}`;
        return;
      }
      result.saved = true;
      running = false;
    } else if (key === 'n' || key === 'N') {
      exitAsk = false;
      pending = { ...saved };
      running = false;
    } else if (key === '\x1b' || key === '\x03') {
      exitAsk = false;
      status = '';
    }
  }

  async function handleKey(key: string): Promise<void> {
    if (key === '\x1bOP' || key === '\x1b[11~') {
      helpOpen = !helpOpen;
      return;
    }
    if (key === '\x1b[15~') {
      startChecks();
      status = 'Running checks in the verify worker...';
      return;
    }
    if (key === '\x1b[21~') {
      try {
        await applyPending();
        result.saved = true;
        running = false;
      } catch (e) {
        status = `Could not save: ${errMsg(e)}`;
      }
      return;
    }
    if (key === '\x1b[20~') {
      if (curTab() === 'Boot') {
        pending = { ...DEFAULTS };
        status = 'Setup defaults loaded (press F10 to save).';
      } else if (curTab() === 'Cmds') {
        await enableAllCommands();
      }
      return;
    }
    if (key === '\x1b[D' || key === '\x1b[C' || key === '\t' || key === '\x1b[Z') {
      const dir = key === '\x1b[D' || key === '\x1b[Z' ? -1 : 1;
      tab = (tab + dir + TABS.length) % TABS.length;
      helpOpen = false;
      status = '';
      return;
    }
    const t = curTab();
    if (key === '\x1b[A') {
      moveSelection(-1);
      return;
    }
    if (key === '\x1b[B') {
      moveSelection(1);
      return;
    }
    if (key === '\x1b' || key === '\x03' || key === 'q' || key === 'Q') {
      requestExit();
      return;
    }
    if (t === 'Boot' && (key === '+' || key === '-' || key === '=')) {
      const item = selectedItem();
      if (item?.kind === 'boot') {
        if (item.key === 'font.size') cycleBoot('font.size', key === '-' ? -1 : 1);
        else cycleBoot(item.key, key === '-' ? -1 : 1);
      }
      return;
    }
    if (t === 'Alias' && (key === 'n' || key === 'N')) {
      openNewAlias();
      return;
    }
    if (t === 'Alias' && (key === 'i' || key === 'I')) {
      await importAliasLists();
      return;
    }
    if (t === 'Alias' && (key === 'e' || key === 'E')) {
      await exportAliasLists();
      return;
    }
    if (t === 'Cmds' && (key === '/' || key === '\x06')) {
      openPrompt({
        title: 'Filter commands',
        hint: 'Type part of a command name, alias, group or summary.\nPress Enter to apply; clear the box to show every command.',
        value: cmdFilter,
        max: 32,
        purpose: 'command-filter',
      });
      return;
    }
    if (t === 'Alias' && (key === 'd' || key === 'D' || key === '\x1b[3~')) {
      const item = selectedItem();
      if (item?.kind === 'alias') {
        const name = item.name;
        const prev = aliases[name];
        delete aliases[name];
        try {
          await saveAliases();
          selection.Alias = Math.max(0, Math.min(aliasNames().length + 2, selection.Alias - 1));
          status = `Deleted alias '${name}'.`;
        } catch (e) {
          if (prev !== undefined) aliases[name] = prev;
          status = `Could not save: ${errMsg(e)}`;
        }
      } else {
        status = 'Select an alias to delete.';
      }
      return;
    }
    if (key === '\r' || key === '\n' || key === ' ') {
      const item = selectedItem();
      if (!item) return;
      if (item.kind === 'boot') {
        cycleBoot(item.key, 1);
        return;
      }
      if (item.kind === 'new-alias') {
        openNewAlias();
        return;
      }
      if (item.kind === 'alias-import') {
        await importAliasLists();
        return;
      }
      if (item.kind === 'alias-export') {
        await exportAliasLists();
        return;
      }
      if (item.kind === 'alias') {
        openEditAlias(item.name);
        return;
      }
      if (item.kind === 'command') {
        await toggleCommand(item.cmd.name);
        return;
      }
      if (item.kind === 'data') {
        if (item.id === 'persist') {
          let granted = false;
          try {
            granted = await env.requestPersistence();
          } catch {
            granted = false;
          }
          await refreshStorage();
          status = granted ? 'Persistence granted.' : 'The browser did not grant persistence. Back up now and then.';
        } else if (item.id === 'backup') {
          result.runAfter = 'backup';
          running = false;
        } else if (item.id === 'fsck') {
          result.runAfter = 'fsck';
          running = false;
        } else if (item.id === 'wipe') {
          openPrompt({
            title: 'Wipe ALL filesystem data',
            hint: 'Deletes every file, checkpoint, setting, alias, log and disabled-command\nlist, then reloads with a fresh vault. This cannot be undone.',
            value: '',
            max: 16,
            purpose: 'wipe',
          });
        }
        return;
      }
      if (item.kind === 'exit') {
        if (item.id === 'save') {
          try {
            await applyPending();
            result.saved = true;
            running = false;
          } catch (e) {
            status = `Could not save: ${errMsg(e)}`;
          }
        } else if (item.id === 'discard') {
          running = false;
        } else {
          pending = { ...DEFAULTS };
          status = 'Setup defaults loaded (press F10 to save).';
        }
      }
    }
  }

  function startChecks(): void {
    if (checksRunning) return;
    checksRunning = true;
    const acc: CheckResult[] = [];
    void (async () => {
      try {
        for await (const r of env.runChecks()) {
          acc.push(r);
          checks = [...acc];
          if (running && curTab() === 'Diag' && !prompt && !exitAsk) render();
          if (!running) break;
        }
      } catch (e) {
        if (running) status = `Checks failed: ${errMsg(e)}`;
      } finally {
        checksRunning = false;
        if (running && curTab() === 'Diag' && !prompt && !exitAsk) render();
      }
    })();
  }

  // ------------------------------------------------------------------ run loop

  const stream = await env.enterScreen('bios');
  try {
    render();
    startChecks();
    while (running) {
      const key = await stream.next();
      if (key === '') break;
      if (prompt) await handlePromptKey(key);
      else if (exitAsk) await handleExitKey(key);
      else await handleKey(key);
      if (running) render();
    }
  } finally {
    running = false;
    stream.close();
    env.render(null);
  }
  const out: SetupResult = { ...result };
  if (checks.length) out.checks = checks.slice();
  return out;
}
