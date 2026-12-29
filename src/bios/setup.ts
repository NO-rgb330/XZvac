import type { ClientInfo } from '../shell/protocol';
import type { KeyStream } from '../shell/protocol';
import { formatBytes } from '../shell/format';
import type { CheckResult } from '../shell/verify-format';
import { summarize } from '../shell/verify-format';
import { ALT_ENTER, ALT_LEAVE, RESET, bg, center, fg, fit } from './screen';
import type { BiosIo } from './post';

export const TABS = ['Main', 'Advanced', 'Storage', 'Boot', 'Security', 'Diag', 'Exit'] as const;
export type Tab = (typeof TABS)[number];

const LEFT_W = 52;
const RIGHT_W = 25;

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

/**
 * Everything the setup utility needs from its host. The independent verify worker
 * implements it: terminal I/O and settings go through the page, while storage
 * numbers are read from OPFS/IndexedDB by the worker itself.
 */
export interface SetupEnv extends BiosIo {
  version: string;
  buildHash: string;
  buildDate: string;
  orphanAt: number;
  size(): Promise<{ cols: number; rows: number }>;
  applySetting(key: string, value: unknown): void | Promise<void>;
  saveSetting(key: string, value: unknown): Promise<void>;
  getSetting<T>(key: string, fallback: T): Promise<T>;
  clientInfo(): Promise<ClientInfo>;
  requestPersistence(): Promise<boolean>;
  storage(): Promise<StorageView>;
}

interface View {
  info: ClientInfo;
  version: string;
  buildHash: string;
  buildDate: string;
  used: number;
  limit: number;
  cap: number;
  browserQuota: number;
  free: number;
  files: number;
  dirs: number;
  pendingJournal: number;
  persisted: boolean;
  orphanAt: number;
  now: number;
}

interface Pending {
  splash: 'on' | 'off';
  prompt: 'cmd' | 'unix';
  theme: string;
  sound: 'on' | 'off';
  'font.size': number;
}

const DEFAULTS: Pending = {
  splash: 'on',
  prompt: 'cmd',
  theme: 'cmd',
  sound: 'off',
  'font.size': 16,
};

async function gather(env: SetupEnv): Promise<View> {
  const info = await env.clientInfo();
  const st = await env.storage();
  return {
    info,
    version: env.version,
    buildHash: env.buildHash,
    buildDate: env.buildDate,
    used: st.used,
    limit: st.limit,
    cap: st.cap,
    browserQuota: st.browserQuota,
    free: st.free,
    files: st.files,
    dirs: st.dirs,
    pendingJournal: st.pendingJournal,
    persisted: st.persisted,
    orphanAt: env.orphanAt,
    now: Date.now(),
  };
}

async function loadPending(env: SetupEnv): Promise<Pending> {
  return {
    splash: (await env.getSetting<string>('splash', 'on')) === 'off' ? 'off' : 'on',
    prompt: (await env.getSetting<string>('prompt', 'cmd')) === 'unix' ? 'unix' : 'cmd',
    theme: String(await env.getSetting<string>('theme', 'cmd')).toLowerCase(),
    sound: (await env.getSetting<string>('sound', 'off')) === 'on' ? 'on' : 'off',
    'font.size': Number(await env.getSetting<number>('font.size', 16)) || 16,
  };
}

function hhmmss(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function dateText(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  return `${days[d.getDay()]} ${p(d.getMonth() + 1)}/${p(d.getDate())}/${d.getFullYear()}`;
}

const HELP: Record<Tab, string[]> = {
  Main: ['Shows what the browser', 'reports about this', 'machine. Read only.'],
  Advanced: ['Isolation, renderer and', 'pool sizes. Read only.', 'Chunk size is fixed at', '256 KB per write.' ],
  Storage: ['Enter on an item to', 'run it. Chrome decides', 'persistence by itself', 'and may refuse.'],
  Boot: ['+/- or Enter changes', 'a value. F10 saves', 'and exits. F9 loads', 'the defaults.'],
  Security: ['Persistence and', 'isolation state.', 'Back up saves one zip', 'to Downloads.'],
  Diag: ['Press F5 to run every', 'check again. Each line', 'calls a real browser', 'API.'],
  Exit: ['Saves settings to the', 'settings store and', 'returns to the prompt.'],
};

const KEYS: Array<[string, string]> = [
  ['←→', 'Select Screen'],
  ['↑↓', 'Select Item'],
  ['Enter', 'Select'],
  ['F1', 'General Help'],
  ['F5', 'Re-run checks'],
  ['F10', 'Save and Exit'],
  ['ESC', 'Exit'],
];

export interface SetupResult {
  /** Run this command line after leaving the setup screen, if any. */
  runAfter?: string;
  saved?: boolean;
}

/** Shows the BIOS setup utility on the alternate screen. Returns undefined when the window is too small. */
export async function runSetup(env: SetupEnv, opts: { theme?: Theme } = {}): Promise<SetupResult | undefined> {
  let theme: Theme = opts.theme === 'blue' ? 'blue' : 'gray';
  // Needs 80x25. Temporarily shrink the font to fit, and always restore it.
  const originalSize = Number(await env.getSetting<number>('font.size', 16)) || 16;
  const fits = async (): Promise<boolean> => {
    await new Promise((r) => setTimeout(r, 90));
    const s = await env.size();
    return s.cols >= 80 && s.rows >= 25;
  };
  let shrunk = false;
  const first = await env.size();
  if (!(first.cols >= 80 && first.rows >= 25)) {
    let size = originalSize;
    while (size > 8) {
      size = Math.max(8, size - 2);
      await env.applySetting('font.size', size);
      shrunk = true;
      if (await fits()) break;
    }
  }
  const restoreFont = () => {
    if (shrunk) void Promise.resolve(env.applySetting('font.size', originalSize)).catch(() => undefined);
  };
  const sized = await env.size();
  if (sized.cols < 80 || sized.rows < 25) {
    restoreFont();
    return undefined;
  }

  const stream = await env.enterScreen('bios');
  let view = await gather(env);
  let saved = await loadPending(env);
  let pending: Pending = { ...saved };
  let checks: CheckResult[] = [];
  let tab = 0;
  let row = 0;
  let dirty = false;
  let helpOpen = false;
  let exitAsk = false;
  let status = '';
  let busy = false;
  let running = true;
  let result: SetupResult = {};

  const isDirty = (): boolean => (Object.keys(DEFAULTS) as Array<keyof Pending>).some((k) => pending[k] !== saved[k]);
  const refreshDirty = (): void => {
    dirty = isDirty();
  };

  interface Line {
    text: string;
    item?: number;
  }
  interface Screen {
    lines: Line[];
    selectable: number[];
  }

  const label = (k: string, v: string): string => `${k.padEnd(20)}: ${v}`;

  function memoryLabel(): string {
    const gb = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
    return typeof gb === 'number' ? `${gb} GB (browser bucket)` : 'not reported';
  }

  function tabLines(t: Tab): Screen {
    const lines: Line[] = [];
    const selectable: number[] = [];
    const add = (text: string, item?: boolean): void => {
      if (item) {
        selectable.push(lines.length);
        lines.push({ text, item: selectable.length - 1 });
      } else lines.push({ text });
    };
    const blank = (): void => add('');
    if (t === 'Main') {
      add('System Overview');
      add('──────────────────────────────────────────────');
      add(label('BIOS Version', view.version));
      add(label('Build Hash', view.buildHash));
      add(label('Build Date', view.buildDate));
      blank();
      add('Processor');
      add(label('  Logical Cores', String(navigator.hardwareConcurrency || 'unknown')));
      add('Memory');
      add(label('  Device Memory', memoryLabel()));
      add('Host');
      add(label('  Browser', `Chrome ${view.info.chrome}`));
      add(label('  Isolated', typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated ? 'Yes' : 'No'));
      blank();
      add(label('System Time', `[${hhmmss(view.now)}]`));
      add(label('System Date', `[${dateText(view.now)}]`));
    } else if (t === 'Advanced') {
      add('Advanced Settings');
      add('──────────────────────────────────────────────');
      add(label('Renderer', view.info.renderer));
      add(label('Isolation', typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated ? 'cross-origin isolated' : 'not isolated'));
      add(label('SharedArrayBuffer', typeof SharedArrayBuffer !== 'undefined' ? 'present' : 'missing'));
      add(label('WebGPU', view.info.webgpu ? 'available' : 'not available'));
      add(label('Device Memory', memoryLabel()));
      blank();
      add('Pools');
      add(label('  I/O workers', 'lazy, idle-release (owned by the core)'));
      add(label('  Verify worker', 'independent (BIOS and self-check)'));
      add(label('  Chunk size', '256 KB per blob write'));
      blank();
      add('Values are read from this running instance only.');
    } else if (t === 'Storage') {
      add('Storage Configuration');
      add('──────────────────────────────────────────────');
      add(label('Backend', 'OPFS + IndexedDB'));
      add(label('Browser quota', view.browserQuota > 0 ? formatBytes(view.browserQuota) : 'not reported'));
      add(label('Policy cap', formatBytes(view.cap)));
      add(label('Effective limit', formatBytes(view.limit)));
      add(label('Used', formatBytes(view.used)));
      add(label('Free', formatBytes(view.free)));
      blank();
      add(label('Files / Folders', `${view.files.toLocaleString('en-US')} / ${view.dirs.toLocaleString('en-US')}`));
      add(label('Journal pending', String(view.pendingJournal)));
      add(label('Orphan blobs', view.orphanAt ? `last scan ${hhmmss(view.orphanAt)} (run fsck for a count)` : 'no scan yet this session'));
      add(label('Persistent', `[${view.persisted ? 'Yes' : 'No'}]`));
      blank();
      add('► Request Persistence', true);
      add('► Run File System Check', true);
    } else if (t === 'Boot') {
      add('Boot Settings');
      add('──────────────────────────────────────────────');
      add('   (changes are saved with F10)', undefined);
      blank();
      add(`Splash Screen        : [${pending.splash === 'on' ? 'On' : 'Off'}]`, true);
      add(`Prompt Style         : [${pending.prompt === 'cmd' ? 'Cmd (C:\\>)' : 'Unix (~ $)'}]`, true);
      add(`Colour Theme         : [${pending.theme}]`, true);
      add(`Sound (beep)         : [${pending.sound === 'on' ? 'On' : 'Off'}]`, true);
      add(`Font Size            : [${pending['font.size']} px]`, true);
      add('Font                 : [IBM VGA 8x16]', undefined);
      blank();
      add('F9 loads the defaults shown in Boot Settings.');
    } else if (t === 'Security') {
      add('Security');
      add('──────────────────────────────────────────────');
      add(label('Persistence', view.persisted ? 'granted' : 'not granted'));
      add(label('Isolation', typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated ? 'enabled' : 'disabled'));
      add(label('Service worker', 'controls this page when online/offline works'));
      add(label('CSP', 'page policy set in index.html; eval worker has its own'));
      add(label('App installed', view.info.appInstalled ? 'yes' : 'no'));
      add(label('Uploads', 'always off when XZvac starts'));
      blank();
      add('► Request Persistence', true);
      add('► Back Up Now', true);
      blank();
      add('Back Up Now saves one zip with all user files.');
    } else if (t === 'Diag') {
      add('Power-On Self Test results');
      add('──────────────────────────────────────────────');
      for (const c of checks.slice(0, 13)) {
        const tag = c.status === 'ok' ? '[  OK  ]' : c.status === 'warn' ? '[ WARN ]' : '[ FAIL ]';
        add(`${(c.label + ' ').padEnd(22, '.')} ${fit(c.value, 16)} ${tag}`);
      }
      if (checks.length) {
        const s = summarize(checks);
        add('──────────────────────────────────────────────');
        add(`${s.ok} passed   ${s.warn} warning${s.warn === 1 ? '' : 's'}   ${s.fail} failed`);
      } else add('Press F5 to run the checks.');
      add('Log: C:\\system\\logs\\bios.log');
    } else {
      add('Exit Options');
      add('──────────────────────────────────────────────');
      add('► Save Changes and Exit', true);
      add('► Discard Changes and Exit', true);
      add('► Load Setup Defaults', true);
      blank();
      if (exitAsk) {
        add('        ┌──── Save configuration? ────┐');
        add('        │                             │');
        add('        │       [ Yes ]     No        │');
        add('        │                             │');
        add('        └─────────────────────────────┘');
      } else if (dirty) {
        add('   You have unsaved changes.');
      }
    }
    return { lines, selectable };
  }

  function render(): void {
    if (!running) return;
    const blue = '#0000aa';
    const grayBg = '#aaaaaa';
    const white = '#ffffff';
    const bodyBg = theme === 'blue' ? blue : grayBg;
    const bodyFg = theme === 'blue' ? '#e8e8e8' : '#000000';
    const helpFg = theme === 'blue' ? '#ffffff' : blue;
    const barFg = theme === 'blue' ? '#ffffff' : blue;
    const barBg = theme === 'blue' ? '#0000aa' : grayBg;
    const tabName: Tab = TABS[tab]!;
    const screen = tabLines(tabName);
    const selLine = screen.selectable[row] ?? -1;

    const rowsOut: string[] = [];
    // Row 1: title bar
    rowsOut.push(bg(blue) + fg(white) + center('XZvac BIOS SETUP UTILITY', 80) + RESET);
    // Row 2: tab bar
    let tabBar = bg(grayBg) + fg(blue) + '  ';
    for (let i = 0; i < TABS.length; i++) {
      const name = TABS[i]!;
      if (i === tab) tabBar += bg(blue) + fg(white) + fit(` ${name} `, 11);
      else tabBar += bg(grayBg) + fg(blue) + fit(i === tab ? ` ${name} ` : `  ${name} `, 11);
    }
    tabBar += bg(grayBg) + ' '.repeat(Math.max(0, 80 - 2 - TABS.length * 11)) + RESET;
    rowsOut.push(tabBar);
    // Pane borders
    const top = '┌' + '─'.repeat(LEFT_W) + '┬' + '─'.repeat(RIGHT_W) + '┐';
    const bottom = '└' + '─'.repeat(LEFT_W) + '┴' + '─'.repeat(RIGHT_W) + '┘';
    const help = HELP[tabName];
    // Compose right column: help text, separator, key legend.
    const right: string[] = [];
    right.push(...help);
    right.push('');
    right.push('─────────────────────────');
    for (const [k, v] of KEYS) right.push(`${k.padEnd(5)}${v}`);
    if (helpOpen) right[0] = 'F1 closes help';
    const renderedRows: string[] = [];
    for (let i = 0; i < 19; i++) {
      const line = screen.lines[i];
      let leftCell: string;
      if (helpOpen && i < 8) {
        const helpText = [
          'General Help',
          '',
          '← →  switch between the tabs at the top.',
          '↑ ↓  move the highlight in the left pane.',
          'Enter  open the highlighted item or cycle a value.',
          '+ / -  change a value on the Boot tab.',
          'F5 re-runs every check; F9 loads defaults.',
          'F10 saves settings and exits; Esc exits (asks if changed).',
        ];
        leftCell = fit(' ' + helpText[i]!, LEFT_W);
        leftCell = bg(bodyBg) + fg(bodyFg) + leftCell;
      } else if (line) {
        leftCell = fit(' ' + line.text, LEFT_W);
        if (i === selLine) leftCell = bg(blue) + fg(white) + leftCell;
        else leftCell = bg(bodyBg) + fg(bodyFg) + leftCell;
      } else {
        leftCell = bg(bodyBg) + fg(bodyFg) + ' '.repeat(LEFT_W);
      }
      const rText = right[i] ?? '';
      const rightCell = bg(barBg) + fg(helpFg) + fit(' ' + rText, RIGHT_W);
      renderedRows.push(leftCell + bg(bodyBg) + fg(bodyFg) + '│' + rightCell + RESET);
    }
    const footerText = dirty ? `  v${view.version}  XZvac Firmware (simulated). Values are live.  *unsaved` : `  v${view.version}  XZvac Firmware (simulated). Values are live.`;
    const statusLine = status ? `  ${status}` : '';
    // We draw rows 3..23 via direct positioning for reliability.
    let out = ALT_ENTER;
    out += `\x1b[1;1H${rowsOut[0]}`;
    out += `\x1b[2;1H${rowsOut[1]}`;
    out += `\x1b[3;1H${bg(bodyBg)}${fg(bodyFg)}${top}${RESET}`;
    for (let i = 0; i < 19; i++) {
      out += `\x1b[${4 + i};1H${renderedRows[i] ?? ''}`;
    }
    out += `\x1b[23;1H${bg(bodyBg)}${fg(bodyFg)}${bottom}${RESET}`;
    out += `\x1b[24;1H${bg(barBg)}${fg(barFg)}${fit(footerText, 80)}${RESET}`;
    out += `\x1b[25;1H${bg('#000000')}${fg(statusLine ? '#ffffff' : '#000000')}${fit(statusLine, 80)}${RESET}`;
    out += `\x1b[?25l`;
    env.write(out);
  }

  async function applyPending(): Promise<void> {
    const keys = Object.keys(DEFAULTS) as Array<keyof Pending>;
    for (const k of keys) {
      if (pending[k] === saved[k]) continue;
      await env.saveSetting(k, pending[k]);
      if (k === 'theme') await env.saveSetting('colors', undefined);
      await env.applySetting(k, pending[k]);
    }
    saved = { ...pending };
    dirty = false;
    view = await gather(env);
  }

  const cycle = (key: keyof Pending, options: readonly string[]): void => {
    const cur = String(pending[key]);
    const i = options.indexOf(cur);
    (pending as unknown as Record<string, unknown>)[key] = options[(i + 1) % options.length];
    refreshDirty();
    status = '';
  };

  try {
    // First paint, then run checks for the Diag tab in the background of the screen.
    render();
    void (async () => {
      const results: CheckResult[] = [];
      for await (const r of env.runChecks()) {
        results.push(r);
        if (!running) break;
        checks = [...results];
        if (TABS[tab] === 'Diag') render();
      }
    })().catch(() => undefined);

    while (running) {
      const key = await stream.next();
      if (!running) break;
      if (env.aborted()) break;
      if (key === '') break;

      if (helpOpen) {
        helpOpen = false;
        render();
        continue;
      }
      if (busy) continue;

      if (exitAsk) {
        if (key === 'y' || key === 'Y') {
          busy = true;
          try {
            await applyPending();
            result = { saved: true };
          } catch (e) {
            status = `Could not save: ${(e as Error).message}`;
            exitAsk = false;
            busy = false;
            render();
            continue;
          }
          busy = false;
          running = false;
          break;
        }
        if (key === 'n' || key === 'N') {
          running = false;
          break;
        }
        if (key === '\x1b' || key === '\x03') {
          exitAsk = false;
          status = '';
          render();
        }
        continue;
      }

      const current = TABS[tab]!;
      const screen = tabLines(current);

      if (key === '\x1b[D' || key === '\x1b[C' || key === '\t' || key === '\x1b[Z') {
        const dir = key === '\x1b[D' || key === '\x1b[Z' ? -1 : 1;
        tab = (tab + dir + TABS.length) % TABS.length;
        row = 0;
        status = '';
        render();
        continue;
      }
      if (key === '\x1b[A') {
        row = Math.max(0, row - 1);
        render();
        continue;
      }
      if (key === '\x1b[B') {
        row = Math.min(Math.max(0, screen.selectable.length - 1), row + 1);
        render();
        continue;
      }
      if (key === '\x1bOP' || key === '\x1b[11~' || key === '\x1b[1;2P') {
        helpOpen = true;
        render();
        continue;
      }
      if (key === 'q' || key === 'Q') {
        if (dirty) {
          exitAsk = true;
          tab = TABS.length - 1;
          row = 0;
        } else running = false;
        render();
        continue;
      }
      if (key === '\x1b' || key === '\x03') {
        if (dirty) {
          exitAsk = true;
          tab = TABS.length - 1;
          row = 0;
          render();
        } else running = false;
        continue;
      }
      if (key === '\x1b[15~') {
        busy = true;
        status = 'Running checks...';
        render();
        try {
          const results: CheckResult[] = [];
          for await (const r of env.runChecks()) results.push(r);
          checks = results;
          view = await gather(env);
          status = `Checks finished: ${summarize(results).fail} failed`;
        } catch (e) {
          status = `Checks failed: ${(e as Error).message}`;
        }
        busy = false;
        render();
        continue;
      }
      if (key === '\x1b[20~') {
        pending = { ...DEFAULTS };
        refreshDirty();
        status = 'Setup defaults loaded (press F10 to save).';
        render();
        continue;
      }
      if (key === '\x1b[21~') {
        busy = true;
        try {
          await applyPending();
          status = 'Settings saved.';
          result = { saved: true };
        } catch (e) {
          status = `Could not save: ${(e as Error).message}`;
        }
        busy = false;
        running = false;
        break;
      }
      if (current === 'Boot' && (key === '+' || key === '-' || key === '=')) {
        const item = screen.selectable[row] ?? -1;
        const which = screen.lines[item]?.text ?? '';
        if (which.startsWith('Splash')) cycle('splash', ['on', 'off']);
        else if (which.startsWith('Prompt')) cycle('prompt', ['cmd', 'unix']);
        else if (which.startsWith('Colour')) cycle('theme', ['cmd', 'light', 'amber', 'green']);
        else if (which.startsWith('Sound')) cycle('sound', ['off', 'on']);
        else if (which.startsWith('Font Size')) {
          const step = key === '-' ? -2 : 2;
          pending['font.size'] = Math.max(8, Math.min(40, pending['font.size'] + step));
          refreshDirty();
        }
        render();
        continue;
      }
      if (key === '\r' || key === '\n' || key === ' ') {
        if (current === 'Boot') {
          const item = screen.selectable[row] ?? -1;
          const which = screen.lines[item]?.text ?? '';
          if (which.startsWith('Splash')) cycle('splash', ['on', 'off']);
          else if (which.startsWith('Prompt')) cycle('prompt', ['cmd', 'unix']);
          else if (which.startsWith('Colour')) cycle('theme', ['cmd', 'light', 'amber', 'green']);
          else if (which.startsWith('Sound')) cycle('sound', ['off', 'on']);
          else if (which.startsWith('Font Size')) {
            pending['font.size'] = pending['font.size'] >= 40 ? 8 : pending['font.size'] + 2;
            refreshDirty();
          }
          render();
          continue;
        }
        if (current === 'Storage' || current === 'Security') {
          const action = screen.lines[screen.selectable[row] ?? -1]?.text ?? '';
          if (action.includes('Request Persistence')) {
            busy = true;
            let granted = false;
            try {
              granted = await env.requestPersistence();
            } catch {
              granted = false;
            }
            view = await gather(env);
            busy = false;
            status = granted ? 'Persistence granted.' : 'The browser did not grant persistence. Back up now and then.';
            render();
            continue;
          }
          if (action.includes('Run File System Check')) {
            result = { runAfter: 'fsck' };
            running = false;
            break;
          }
          if (action.includes('Back Up Now')) {
            result = { runAfter: 'backup' };
            running = false;
            break;
          }
        }
        if (current === 'Exit') {
          const action = screen.lines[screen.selectable[row] ?? -1]?.text ?? '';
          if (action.includes('Save Changes')) {
            busy = true;
            try {
              await applyPending();
              result = { saved: true };
            } catch (e) {
              busy = false;
              status = `Could not save: ${(e as Error).message}`;
              render();
              continue;
            }
            busy = false;
            running = false;
            break;
          }
          if (action.includes('Discard')) {
            running = false;
            break;
          }
          if (action.includes('Load Setup Defaults')) {
            pending = { ...DEFAULTS };
            refreshDirty();
            status = 'Setup defaults loaded (press F10 to save).';
            render();
            continue;
          }
        }
      }
    }
  } finally {
    running = false;
    stream.close();
    env.write(ALT_LEAVE);
    restoreFont();
  }
  return result;
}
