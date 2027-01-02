/** Keyboard command palette (Ctrl+Shift+P): jump to tabs, toolkit pages, files and commands. */
import type { CoreApi, ToolTabKind } from '../shell/protocol';
import './command-palette.css';

export interface CommandPaletteHost {
  core: CoreApi;
  openTab(kind: ToolTabKind, path?: string): Promise<void>;
  showCmd(): void;
  openToolkitPage(page: string): Promise<void>;
  runCommand(line: string): Promise<void>;
  currentTab(): string;
}

interface PaletteItem {
  kind: string;
  label: string;
  hint: string;
  run: () => Promise<void> | void;
}

const TABS: Array<{ kind: ToolTabKind | 'cmd'; label: string }> = [
  { kind: 'cmd', label: 'Command Prompt' },
  { kind: 'notepad', label: 'IDE' },
  { kind: 'media', label: 'Media player' },
  { kind: 'summariser', label: 'Summariser' },
  { kind: 'hex', label: 'Hex Analyser' },
  { kind: 'toolkit', label: 'Toolkit' },
];
const TOOLKIT_PAGES: Array<[string, string]> = [
  ['info', 'Info (structured formats)'],
  ['containers', 'Containers (archives and firmware)'],
  ['templates', 'Templates (v1/v2 layouts)'],
  ['map', 'Map (firmware entropy / regions)'],
  ['analyze', 'Analyze (pointers, checksums, strings, signatures)'],
  ['disasm', 'Disasm (functions, CFG, pseudocode)'],
  ['diff', 'Diff (binary diff and instruction diff)'],
  ['case', 'Case (workspace, recipes, reports)'],
];

let activeClose: (() => void) | undefined;

export function closeCommandPalette(): void {
  activeClose?.();
}

/** Open (or toggle) the global command palette. Returns false if one is already closing etc. */
export async function openCommandPalette(host: CommandPaletteHost): Promise<void> {
  if (activeClose) {
    activeClose();
    return;
  }
  const overlay = document.createElement('div');
  overlay.id = 'xz-palette';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', 'Command palette');
  const box = document.createElement('div');
  box.className = 'xz-pal-box';
  const head = document.createElement('div');
  head.className = 'xz-pal-head';
  const input = document.createElement('input');
  input.className = 'xz-pal-input';
  input.type = 'search';
  input.placeholder = 'Jump to tab, toolkit page, file or command...';
  input.setAttribute('aria-label', 'Command palette search');
  input.autocomplete = 'off';
  input.spellcheck = false;
  head.append(input);
  const list = document.createElement('div');
  list.className = 'xz-pal-list';
  list.setAttribute('role', 'listbox');
  const foot = document.createElement('div');
  foot.className = 'xz-pal-foot';
  foot.textContent = 'Up/Down move - Enter run - Esc close - Ctrl+Shift+P toggles';
  box.append(head, list, foot);
  overlay.append(box);
  document.body.append(overlay);
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const items: PaletteItem[] = [];
  let shown: PaletteItem[] = [];
  let selected = 0;
  let closed = false;

  const close = (): void => {
    if (closed) return;
    closed = true;
    overlay.remove();
    if (activeClose === close) activeClose = undefined;
    opener?.focus?.();
  };
  activeClose = close;

  const render = (): void => {
    const query = input.value.trim().toLowerCase();
    const tokens = query.split(/\s+/).filter(Boolean);
    shown = !tokens.length
      ? items.slice(0, 250)
      : items.filter((it) => {
          const hay = `${it.kind} ${it.label} ${it.hint}`.toLowerCase();
          return tokens.every((t) => hay.includes(t));
        }).slice(0, 250);
    selected = Math.max(0, Math.min(selected, shown.length - 1));
    list.replaceChildren();
    if (!shown.length) {
      const empty = document.createElement('div');
      empty.className = 'xz-empty';
      empty.textContent = items.length ? 'No matches.' : 'Loading commands and files...';
      list.append(empty);
      return;
    }
    const frag = document.createDocumentFragment();
    shown.forEach((it, i) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'xz-pal-item' + (i === selected ? ' active' : '');
      btn.setAttribute('role', 'option');
      btn.setAttribute('aria-selected', i === selected ? 'true' : 'false');
      const kind = document.createElement('span');
      kind.className = 'xz-pal-kind';
      kind.textContent = it.kind;
      const label = document.createElement('span');
      label.className = 'xz-pal-label';
      label.textContent = it.label;
      const hint = document.createElement('span');
      hint.className = 'xz-pal-hint';
      hint.textContent = it.hint;
      btn.append(kind, label, hint);
      btn.addEventListener('mouseenter', () => {
        selected = i;
        list.querySelectorAll('.xz-pal-item.active').forEach((el) => el.classList.remove('active'));
        btn.classList.add('active');
      });
      btn.addEventListener('click', () => {
        close();
        void Promise.resolve(it.run()).catch(() => undefined);
      });
      frag.append(btn);
    });
    list.append(frag);
    list.querySelector('.xz-pal-item.active')?.scrollIntoView({ block: 'nearest' });
  };

  const choose = (): void => {
    const it = shown[selected];
    if (!it) return;
    close();
    void Promise.resolve(it.run()).catch(() => undefined);
  };

  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowDown' && e.altKey) {
      e.preventDefault();
      selected = Math.min(shown.length - 1, selected + 1);
      render();
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      selected = Math.max(0, selected - 1);
      render();
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      choose();
    }
  };
  input.addEventListener('keydown', onKey);
  overlay.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  });
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });

  input.focus();
  render();

  for (const t of TABS) {
    items.push({
      kind: 'Tab',
      label: t.label,
      hint: t.kind === 'cmd' ? 'command line' : `open ${t.label}`,
      run: () => (t.kind === 'cmd' ? host.showCmd() : host.openTab(t.kind)),
    });
  }

  for (const [page, label] of TOOLKIT_PAGES) {
    items.push({ kind: 'Toolkit', label, hint: `open Toolkit -> ${page}`, run: () => host.openToolkitPage(page) });
  }
  items.push({ kind: 'Action', label: 'Toolkit: Open file picker', hint: 'Open a file in the Toolkit tab', run: () => host.openToolkitPage('pick') });
  items.push({ kind: 'Action', label: 'Hex Analyser: Open file picker', hint: 'Open a file in the Hex Analyser tab', run: () => host.openTab('hex') });

  void (async () => {
    try {
      const [commands, files] = await Promise.all([
        host.core.complete('', 0).catch(() => [] as string[]),
        host.core.tabListFiles().catch(() => []),
      ]);
      if (closed) return;
      const seen = new Set<string>();
      for (const cmd of commands.slice(0, 400)) {
        if (seen.has(cmd)) continue;
        seen.add(cmd);
        items.push({
          kind: 'Command',
          label: cmd,
          hint: 'run in the command prompt',
          run: () => host.runCommand(cmd),
        });
      }
      for (const f of files.slice(0, 600)) {
        items.push({
          kind: 'File',
          label: f.name,
          hint: f.path.replace(/^\/home\/user\//, ''),
          run: () => host.openTab('toolkit', f.path),
        });
      }
      if (!closed) render();
    } catch {
      /* palette still offers tabs and toolkit pages */
    }
  })();
}
