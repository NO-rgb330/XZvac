/**
 * Recovery box shown when XZvac reports an error. It accepts exactly one command,
 * `launch help`, which runs the independent self-check and shows what to do next.
 * It is loaded lazily and keeps its own styles so the startup page stays small.
 * Every keystroke is trapped here while the box is open, so nothing leaks into the
 * terminal or the splash.
 */

export interface RecoveryOptions {
  message: string;
  /** Fatal errors cannot be dismissed; only Reload (after `launch help`) gets past them. */
  fatal?: boolean;
  runHelp(): Promise<string>;
  onReload?(): void;
  onClose?(): void;
}

const STYLE = `
#recovery { position:fixed; inset:0; z-index:95; display:grid; place-content:center; background:rgba(0,0,0,.78); padding:16px; }
#recovery-box { width:min(680px,94vw); max-height:92vh; overflow:auto; background:#101010; border:1px solid #ffffff; box-shadow:6px 6px 0 #000000; color:#cfcfcf; font:16px/1.35 var(--vga); padding:14px 16px; }
#recovery-title { color:#ffffff; text-transform:uppercase; border-bottom:1px solid #2f2f2f; padding-bottom:6px; margin-bottom:8px; }
#recovery-msg { margin:0 0 10px; white-space:pre-wrap; color:#e6e6e6; }
#recovery-out { margin:0 0 10px; padding:8px 10px; max-height:42vh; overflow:auto; background:#0c0c0c; border:1px solid #2f2f2f; color:#cccccc; white-space:pre-wrap; font:16px/1.3 var(--vga); }
#recovery-row { display:flex; align-items:center; gap:8px; border:1px solid #555555; background:#0c0c0c; padding:4px 8px; }
#recovery-row:focus-within { border-color:#ffffff; }
#recovery-row .rc-prompt { color:#8f8f8f; }
#recovery-input { flex:1; min-width:0; border:0; outline:0; background:transparent; color:#ffffff; font:16px/1.2 var(--vga); padding:2px 0; }
#recovery-err { min-height:1.3em; margin-top:6px; color:#ff8f8f; white-space:pre-wrap; }
#recovery-hint { margin-top:4px; color:#8f8f8f; }
#recovery-actions { display:flex; gap:8px; margin-top:10px; }
#recovery-actions button { border:1px solid #555555; background:#1a1a1a; color:#dddddd; font:16px/1.1 var(--vga); padding:4px 10px; cursor:default; }
#recovery-actions button:hover { background:#2d2d2d; color:#ffffff; }
#recovery-actions button.primary { background:#2b579a; border-color:#3a6db8; color:#ffffff; }
#recovery-actions button.primary:hover { background:#3567b3; }
`;

let open = false;
let current: RecoveryOptions | null = null;
let busy = false;
let generation = 0;
let rootEl: HTMLDivElement | undefined;
let boxEl: HTMLDivElement | undefined;
let msgEl: HTMLPreElement | undefined;
let outEl: HTMLPreElement | undefined;
let errEl: HTMLDivElement | undefined;
let inputEl: HTMLInputElement | undefined;
let actionsEl: HTMLDivElement | undefined;
let reloadBtn: HTMLButtonElement | undefined;
let closeBtn: HTMLButtonElement | undefined;

function setErr(text: string): void {
  if (errEl) errEl.textContent = text;
}

function showActions(showClose: boolean): void {
  if (!actionsEl) return;
  actionsEl.hidden = false;
  if (closeBtn) closeBtn.hidden = !showClose;
}

function ensureBuilt(): void {
  if (rootEl) return;
  if (!document.getElementById('recovery-style')) {
    const style = document.createElement('style');
    style.id = 'recovery-style';
    style.textContent = STYLE;
    document.head.append(style);
  }
  const root = document.createElement('div');
  root.id = 'recovery';
  root.hidden = true;
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-labelledby', 'recovery-title');

  const box = document.createElement('div');
  box.id = 'recovery-box';
  const title = document.createElement('div');
  title.id = 'recovery-title';
  title.textContent = 'XZvac recovery';
  const msg = document.createElement('pre');
  msg.id = 'recovery-msg';
  const out = document.createElement('pre');
  out.id = 'recovery-out';
  out.hidden = true;

  const row = document.createElement('div');
  row.id = 'recovery-row';
  const prompt = document.createElement('span');
  prompt.className = 'rc-prompt';
  prompt.textContent = '>';
  const input = document.createElement('input');
  input.id = 'recovery-input';
  input.type = 'text';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.setAttribute('autocapitalize', 'off');
  input.setAttribute('aria-label', 'Recovery command');
  row.append(prompt, input);

  const err = document.createElement('div');
  err.id = 'recovery-err';
  const hint = document.createElement('div');
  hint.id = 'recovery-hint';
  hint.textContent = "Only 'launch help' is accepted here.";

  const actions = document.createElement('div');
  actions.id = 'recovery-actions';
  actions.hidden = true;
  const reload = document.createElement('button');
  reload.id = 'recovery-reload';
  reload.type = 'button';
  reload.className = 'primary';
  reload.textContent = 'Reload';
  const close = document.createElement('button');
  close.id = 'recovery-close';
  close.type = 'button';
  close.textContent = 'Close';
  actions.append(reload, close);

  box.append(title, msg, out, row, err, hint, actions);
  root.append(box);
  document.body.append(root);

  rootEl = root;
  boxEl = box;
  msgEl = msg;
  outEl = out;
  errEl = err;
  inputEl = input;
  actionsEl = actions;
  reloadBtn = reload;
  closeBtn = close;

  box.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') {
      e.preventDefault();
      if (!current?.fatal) closeRecovery();
      return;
    }
    if (e.target === input && e.key === 'Enter') {
      e.preventDefault();
      submit();
    }
  });
  input.addEventListener('input', () => {
    if (errEl?.textContent) setErr('');
  });
  reload.addEventListener('click', () => {
    if (current?.onReload) current.onReload();
    else location.reload();
  });
  close.addEventListener('click', () => closeRecovery());
}

function trapKeys(e: KeyboardEvent): void {
  if (!open || !boxEl) return;
  const t = e.target as Node | null;
  if (t && boxEl.contains(t)) return;
  // Keep every key inside the box: the terminal, splash and window shortcuts never see it.
  e.preventDefault();
  e.stopPropagation();
  inputEl?.focus();
}

function trapFocus(e: FocusEvent): void {
  if (!open || !boxEl) return;
  const t = e.target as Node | null;
  if (t && boxEl.contains(t)) return;
  inputEl?.focus();
}

function submit(): void {
  if (!inputEl || busy || !current) return;
  const raw = inputEl.value.trim().replace(/\s+/g, ' ').toLowerCase();
  inputEl.value = '';
  if (raw === 'launch help') {
    void runHelp();
    return;
  }
  setErr(raw ? "'" + raw + "' is not accepted here. The only command is: launch help" : 'Type: launch help');
}

async function runHelp(): Promise<void> {
  const opts = current;
  if (!opts || busy || !outEl) return;
  const gen = ++generation;
  busy = true;
  setErr('');
  outEl.hidden = false;
  outEl.textContent = 'Running help and the independent self-check...';
  if (actionsEl) actionsEl.hidden = true;
  try {
    const text = await opts.runHelp();
    if (!open || gen !== generation) return;
    outEl.textContent = text;
    showActions(!opts.fatal);
  } catch (e) {
    if (!open || gen !== generation) return;
    outEl.textContent = `Help failed: ${(e as { message?: string })?.message ?? String(e)}`;
    showActions(!opts.fatal);
  } finally {
    if (gen === generation) busy = false;
    inputEl?.focus();
  }
}

export function openRecovery(opts: RecoveryOptions): void {
  ensureBuilt();
  if (!rootEl || !boxEl || !inputEl || !msgEl || !outEl || !errEl || !actionsEl) return;
  current = opts;
  generation++;
  busy = false;
  msgEl.textContent = opts.message;
  outEl.hidden = true;
  outEl.textContent = '';
  setErr('');
  inputEl.value = '';
  actionsEl.hidden = true;
  if (closeBtn) closeBtn.hidden = !!opts.fatal;
  if (!open) {
    open = true;
    rootEl.hidden = false;
    window.addEventListener('keydown', trapKeys, true);
    document.addEventListener('focusin', trapFocus, true);
  }
  inputEl.focus();
}

export function closeRecovery(): void {
  if (!open) return;
  open = false;
  busy = false;
  generation++;
  window.removeEventListener('keydown', trapKeys, true);
  document.removeEventListener('focusin', trapFocus, true);
  if (rootEl) rootEl.hidden = true;
  const opts = current;
  current = null;
  opts?.onClose?.();
}
