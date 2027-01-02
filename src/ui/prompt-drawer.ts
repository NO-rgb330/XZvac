/**
 * Context Prompt Builder drawer (Summariser v2). Native <dialog>, lazy-loaded,
 * 100% local: it reads PromptData from the core worker and builds Markdown with the
 * deterministic engine. No request leaves the page while it is open.
 */
import type { CoreApi, PromptBuildOutput, PromptData, PromptInput, PromptOpenRequest, ReplyPreviewResult } from '../shell/protocol';
import type { FileReport } from '../engine/types';
import { revertHunkText, RevertHunkError } from '../engine/revert';
import { CONTEXT_OPTIONS, PRESETS } from '../engine/assemble';
import { renderDiffView, renderSideBySide, renderWordDiff, type DiffViewHandle } from './prompt-diff-view';
import { splitPromptParts } from '../engine/parts';
import { reviewReportHtml } from '../engine/review-report';
import './prompt-drawer.css';

type View = 'split' | 'diff' | 'prompt';
const VIEWS: View[] = ['split', 'diff', 'prompt'];
const TOKENS = ['4k', '8k', '32k', '128k', 'unlimited'];
const PRESET_IDS = PRESETS.map((p) => p.id);

interface DrawerState {
  core: CoreApi;
  input: PromptInput;
  preset: string;
  customObjective: string;
  savedPresetName: string;
  tokens: string;
  view: View;
  diffMode: 'unified' | 'side' | 'word';
  parts: string[];
  partIndex: number;
  context: number; // 1, 3, 5, 10 or 0 for the full file
  includeSymbols: boolean;
  includeTokens: boolean;
  includeFullFile: boolean;
  wrap: boolean;
  redact: boolean;
  narrowPane: 'diff' | 'prompt';
  data?: PromptData | undefined;
  activeFile: number;
  fileInclude: Record<string, boolean>;
  excludedHunks: Record<string, Set<number>>;
  expanded: Set<string>;
  generated: string;
  edited: boolean;
  stale: boolean;
  escAsked: boolean;
  build?: PromptBuildOutput | undefined;
  busyData: boolean;
  busyBuild: boolean;
  seq: number;
  buildSeq: number;
  hunkPos: Record<string, number>;
  customPresets: Array<{ name: string; objective: string }>;
  applyOpen: boolean;
  applyText: string;
  applyConfirm: boolean;
  applyBusy: boolean;
  preview?: ReplyPreviewResult | undefined;
  previewActive: boolean;
  previewIndex: number;
  applyResultText: string;
  applyResultBad: boolean;
  secretConfirm: boolean;
  lastRevert?: { token: string; path: string } | undefined;
  bufferUndo?: { path: string; oldText: string } | undefined;
  diffHandle?: DiffViewHandle | undefined;
  loadError?: string | undefined;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, id?: string, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (id) e.id = id;
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function opt(value: string, label: string): HTMLOptionElement {
  const o = document.createElement('option');
  o.value = value;
  o.textContent = label;
  return o;
}

function errMsg(e: unknown): string {
  const m = (e as { message?: string } | undefined)?.message;
  return m && m.trim() ? m.trim() : String(e);
}

const SKELETON = `
  <div class="xz-head">
    <span id="xz-htitle" class="xz-htitle">XZvac Context Prompt Builder</span>
    <span id="xz-tag" class="xz-tag"></span>
    <button type="button" id="xz-close" class="xz-x" aria-label="Close prompt builder" title="Close (Esc)">x</button>
  </div>
  <div class="xz-bar">
    <span class="xz-lab">Task</span><select id="xz-preset" aria-label="Task preset"></select>
    <input type="text" id="xz-objective" aria-label="Custom objective" placeholder="Custom objective" hidden>
    <span id="xz-save-preset-wrap" hidden><input type="text" id="xz-preset-name" aria-label="Preset name" placeholder="Preset name" style="width:130px"><button type="button" id="xz-save-preset" class="xz-btn">Save preset</button></span>
    <span class="xz-lab">Context</span><select id="xz-context" aria-label="Context lines"></select>
    <label class="xz-chk"><input type="checkbox" id="xz-chk-symbols"> Symbols</label>
    <label class="xz-chk"><input type="checkbox" id="xz-chk-tokens"> Tokens</label>
    <label class="xz-chk"><input type="checkbox" id="xz-chk-full"> Full file</label>
  </div>
  <div class="xz-bar">
    <span class="xz-lab">Compare</span><select id="xz-base" aria-label="Compare with checkpoint"></select>
    <span class="xz-lab" aria-hidden="true">→</span><select id="xz-target" aria-label="Target"></select>
    <span class="xz-lab">View</span>
    <button type="button" class="xz-btn xz-viewbtn" data-view="split">Split</button>
    <button type="button" class="xz-btn xz-viewbtn" data-view="diff">Diff</button>
    <button type="button" class="xz-btn xz-viewbtn" data-view="prompt">Prompt</button>
    <span class="xz-narrow-tabs"><button type="button" class="xz-btn xz-narrow-tab" data-narrow="diff">Diff</button><button type="button" class="xz-btn xz-narrow-tab" data-narrow="prompt">Prompt</button></span>
    <select id="xz-tokens" aria-label="Token budget"></select>
    <button type="button" id="xz-wrap" class="xz-btn" title="Word wrap (Alt+W)">Wrap: off</button>
  </div>
  <div class="xz-stats">
    <span><span id="xz-stat-add" class="xz-add">+0</span> <span id="xz-stat-del" class="xz-del">-0</span></span>
    <span id="xz-stat-hunks">0 hunks</span><span id="xz-stat-churn">churn 0%</span>
    <span id="xz-stat-sym"></span><span style="flex:1"></span>
    <span id="xz-stat-tokens">about 0 tokens · 0 chars</span>
  </div>
  <div id="xz-banner" class="xz-banner"><span>Options changed.</span><button type="button" id="xz-regen" class="xz-btn">Regenerate and lose edits</button><button type="button" id="xz-keep" class="xz-btn">Keep my text</button></div>
  <div id="xz-secret" class="xz-secret"><span id="xz-secret-text"></span><button type="button" id="xz-secret-btn" class="xz-btn"></button></div>
  <div class="xz-body">
    <aside id="xz-rail" class="xz-col-rail" aria-label="Changed files"></aside>
    <section class="xz-panel xz-col-diff" aria-label="Diff">
      <div class="xz-pane-head"><span id="xz-diff-title">Diff</span><span id="xz-preview-note"></span><span class="xz-diffmode-bar" aria-label="Diff display mode"><button type="button" class="xz-diffmode-btn on" data-diffmode="unified">Unified</button><button type="button" class="xz-diffmode-btn" data-diffmode="side">Side-by-side</button><button type="button" class="xz-diffmode-btn" data-diffmode="word">Word diff</button></span><span style="flex:1"></span><button type="button" id="xz-undo-revert" class="xz-btn" hidden title="Undo the last single-hunk revert">Undo revert</button><button type="button" id="xz-preview-prev" class="xz-btn" hidden>&lt;</button><button type="button" id="xz-preview-next" class="xz-btn" hidden>&gt;</button><button type="button" id="xz-preview-back" class="xz-btn" hidden>Back to change diff</button></div>
      <div id="xz-diff-note" class="xz-note" hidden></div>
      <div id="xz-diff-scroll" class="xz-diff-scroll" role="grid" aria-label="Diff rows"></div>
    </section>
    <section class="xz-panel xz-col-prompt" aria-label="Prompt">
      <div class="xz-pane-head"><span>Prompt (editable)</span><span id="xz-prompt-note" style="text-transform:none"></span></div>
      <div class="xz-prompt-wrap"><textarea id="xz-prompt" spellcheck="false" autocomplete="off" autocapitalize="off" aria-label="Generated prompt" placeholder="The prompt appears here."></textarea></div>
    </section>
  </div>
  <div id="xz-apply" class="xz-apply" aria-label="Apply patch">
    <div class="xz-apply-row"><strong>Apply patch</strong><span class="xz-lab" style="color:#8f8f8f">Paste the reply from your AI chat (a fenced diff block or a plain unified diff).</span></div>
    <textarea id="xz-apply-text" spellcheck="false" autocomplete="off" aria-label="Reply with a patch" placeholder="Paste the AI reply here..."></textarea>
    <div class="xz-apply-row"><button type="button" id="xz-apply-preview" class="xz-btn">Preview</button><button type="button" id="xz-apply-go" class="xz-btn primary" disabled>Apply + checkpoint</button><span id="xz-apply-state" class="xz-lab" style="color:#8f8f8f"></span></div>
    <div id="xz-apply-out" class="xz-apply-out" aria-live="polite"></div>
  </div>
  <div class="xz-foot">
    <span id="xz-status" aria-live="polite">Ready</span>
    <span id="xz-parts" class="xz-parts" hidden><button type="button" id="xz-part-prev" class="xz-btn">Prev part</button><span id="xz-part-label" class="xz-lab"></span><button type="button" id="xz-part-next" class="xz-btn">Next part</button></span>
    <button type="button" id="xz-reset" class="xz-btn">Reset edits</button>
    <button type="button" id="xz-apply-toggle" class="xz-btn">Apply patch</button>
    <button type="button" id="xz-export-patch" class="xz-btn" title="Download a unified .patch for the changed files">Download .patch</button>
    <button type="button" id="xz-export-html" class="xz-btn" title="Download a standalone script-free HTML review report">HTML report</button>
    <button type="button" id="xz-download" class="xz-btn">Download .md</button>
    <button type="button" id="xz-copy" class="xz-btn primary">Copy prompt</button>
  </div>
  <div id="xz-keys" class="xz-keys"></div>
`;

const KEYS_HELP = [
  'Keyboard',
  '  Ctrl+Enter   Copy prompt',
  '  Ctrl+S       Download .md',
  '  Alt+1/2/3    Split / Diff / Prompt view',
  '  F7 / Shift+F7  Next / previous hunk',
  '  Alt+J / Alt+K  Next / previous file',
  '  Alt+W        Word wrap',
  '  ?            This list',
  '  Esc          Close (asks first if the prompt was edited)',
].join('\n');

export async function openPromptDrawer(
  core: CoreApi,
  req: PromptOpenRequest,
  hooks?: { setBufferText?: (path: string, text: string) => boolean },
): Promise<void> {
  if (document.querySelector('dialog.xz-pb')) return; // one drawer at a time
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const readPref = async (key: string): Promise<unknown> => {
    try {
      return await core.getSetting(key);
    } catch {
      return undefined;
    }
  };
  const [pPreset, pView, pTokens, pContext, pSym, pTok, pFull, pWrap, pCustom, pCustoms] = await Promise.all([
    readPref('prompt.preset'),
    readPref('prompt.view'),
    readPref('prompt.tokens'),
    readPref('prompt.context'),
    readPref('prompt.symbols'),
    readPref('prompt.includeTokens'),
    readPref('prompt.full'),
    readPref('prompt.wrap'),
    readPref('prompt.customObjective'),
    readPref('prompt.customPresets'),
  ]);
  // A second open may have finished while these preferences were loading.
  if (document.querySelector('dialog.xz-pb')) return;
  const input: PromptInput = { ...req.input };
  const savedContext = typeof pContext === 'string' || typeof pContext === 'number' ? String(pContext) : '3';
  const ctxFromPref = savedContext === 'full' ? 0 : [1, 3, 5, 10].includes(Number(savedContext)) ? Number(savedContext) : 3;
  const context = input.contextLines !== undefined ? (input.contextLines === 0 ? 0 : input.contextLines) : ctxFromPref;
  input.contextLines = context;
  const customPresets: Array<{ name: string; objective: string }> = Array.isArray(pCustoms)
    ? (pCustoms as unknown[]).filter((x): x is { name: string; objective: string } => !!x && typeof x === 'object' && typeof (x as { name?: unknown }).name === 'string' && typeof (x as { objective?: unknown }).objective === 'string').slice(0, 20)
    : [];
  const st: DrawerState = {
    core,
    input,
    preset: req.preset && PRESET_IDS.includes(req.preset) ? req.preset : typeof pPreset === 'string' && PRESET_IDS.includes(pPreset) ? pPreset : 'review',
    customObjective: typeof pCustom === 'string' ? pCustom : '',
    savedPresetName: '',
    tokens: req.tokens && TOKENS.includes(req.tokens) ? req.tokens : typeof pTokens === 'string' && TOKENS.includes(pTokens) ? pTokens : '8k',
    view: req.view && VIEWS.includes(req.view) ? req.view : pView === 'split' || pView === 'diff' || pView === 'prompt' ? pView : 'split',
    diffMode: 'unified',
    parts: [],
    partIndex: 0,
    context,
    includeSymbols: pSym !== false,
    includeTokens: pTok !== false,
    includeFullFile: pFull === true,
    wrap: pWrap === true,
    redact: true,
    narrowPane: 'diff',
    activeFile: 0,
    fileInclude: {},
    excludedHunks: {},
    expanded: new Set<string>(),
    generated: '',
    edited: false,
    stale: false,
    escAsked: false,
    busyData: false,
    busyBuild: false,
    seq: 0,
    buildSeq: 0,
    hunkPos: {},
    customPresets,
    applyOpen: false,
    applyText: '',
    applyConfirm: false,
    applyBusy: false,
    previewActive: false,
    previewIndex: 0,
    applyResultText: '',
    applyResultBad: false,
    secretConfirm: false,
    lastRevert: undefined,
    bufferUndo: undefined,
  };

  const dlg = document.createElement('dialog');
  dlg.className = 'xz-pb';
  dlg.id = 'xz-drawer';
  dlg.setAttribute('aria-label', 'XZvac Context Prompt Builder');
  dlg.innerHTML = SKELETON;
  document.body.append(dlg);
  const $ = <T extends HTMLElement>(id: string): T => dlg.querySelector('#' + id) as T;
  const titleEl = $('xz-htitle');
  const tagEl = $('xz-tag');
  const presetSel = $<HTMLSelectElement>('xz-preset');
  const objectiveInp = $<HTMLInputElement>('xz-objective');
  const saveWrap = $('xz-save-preset-wrap');
  const presetNameInp = $<HTMLInputElement>('xz-preset-name');
  const savePresetBtn = $<HTMLButtonElement>('xz-save-preset');
  const contextSel = $<HTMLSelectElement>('xz-context');
  const chkSymbols = $<HTMLInputElement>('xz-chk-symbols');
  const chkTokens = $<HTMLInputElement>('xz-chk-tokens');
  const chkFull = $<HTMLInputElement>('xz-chk-full');
  const baseSel = $<HTMLSelectElement>('xz-base');
  const targetSel = $<HTMLSelectElement>('xz-target');
  const tokenSel = $<HTMLSelectElement>('xz-tokens');
  const wrapBtn = $<HTMLButtonElement>('xz-wrap');
  const statAdd = $('xz-stat-add');
  const statDel = $('xz-stat-del');
  const statHunks = $('xz-stat-hunks');
  const statChurn = $('xz-stat-churn');
  const statSym = $('xz-stat-sym');
  const statTokens = $('xz-stat-tokens');
  const bannerEl = $('xz-banner');
  const secretEl = $('xz-secret');
  const secretText = $('xz-secret-text');
  const secretBtn = $<HTMLButtonElement>('xz-secret-btn');
  const railEl = $('xz-rail');
  const diffTitle = $('xz-diff-title');
  const previewNote = $('xz-preview-note');
  const previewPrev = $<HTMLButtonElement>('xz-preview-prev');
  const previewNext = $<HTMLButtonElement>('xz-preview-next');
  const previewBack = $<HTMLButtonElement>('xz-preview-back');
  const undoRevertBtn = $<HTMLButtonElement>('xz-undo-revert');
  const diffNote = $('xz-diff-note');
  const diffScroll = $('xz-diff-scroll');
  const promptNote = $('xz-prompt-note');
  const promptEl = $<HTMLTextAreaElement>('xz-prompt');
  const applyEl = $('xz-apply');
  const applyTextEl = $<HTMLTextAreaElement>('xz-apply-text');
  const applyPreviewBtn = $<HTMLButtonElement>('xz-apply-preview');
  const applyGoBtn = $<HTMLButtonElement>('xz-apply-go');
  const applyState = $('xz-apply-state');
  const applyOut = $('xz-apply-out');
  const statusEl = $('xz-status');
  const keysEl = $('xz-keys');
  const partsEl = $('xz-parts');
  const partLabel = $('xz-part-label');
  const partPrev = $<HTMLButtonElement>('xz-part-prev');
  const partNext = $<HTMLButtonElement>('xz-part-next');
  const exportPatchBtn = $<HTMLButtonElement>('xz-export-patch');
  const exportHtmlBtn = $<HTMLButtonElement>('xz-export-html');

  const setStatus = (text: string): void => {
    statusEl.textContent = text;
  };
  const setApplyOut = (text: string, bad = false): void => {
    st.applyResultText = text;
    st.applyResultBad = bad;
    applyOut.textContent = text;
    applyOut.classList.toggle('bad', bad);
  };
  const savePref = (key: string, value: unknown): void => {
    void Promise.resolve(core.setSetting(key, value)).catch(() => undefined);
  };
  const currentReports = (): FileReport[] => {
    if (st.previewActive && st.preview) return st.preview.files.map((f) => f.preview).filter((r): r is FileReport => !!r);
    return st.data?.files ?? [];
  };
  const activeIndex = (): number => {
    const list = currentReports();
    const idx = st.previewActive ? st.previewIndex : st.activeFile;
    return Math.max(0, Math.min(list.length - 1, idx));
  };
  const activeReport = (): FileReport | undefined => currentReports()[activeIndex()];
  const presetLabel = (): string => {
    if (st.savedPresetName) return st.savedPresetName;
    return PRESETS.find((p) => p.id === st.preset)?.label ?? st.preset;
  };

  // ------------------------------------------------------------------ toolbar

  for (const p of PRESETS) presetSel.append(opt(p.id, p.label));
  for (const s of st.customPresets) presetSel.append(opt(`saved:${s.name}`, `Saved: ${s.name}`));
  presetSel.value = st.preset;
  for (const c of CONTEXT_OPTIONS) contextSel.append(opt(c.value === Infinity ? 'full' : String(c.value), c.label));
  contextSel.value = st.context === 0 ? 'full' : String(st.context);
  for (const t of TOKENS) tokenSel.append(opt(t, t === 'unlimited' ? 'unlimited' : `about ${t} tokens`));
  tokenSel.value = st.tokens;

  function updatePartsUi(): void {
    const n = st.parts.length;
    partsEl.hidden = n <= 1;
    if (n > 1) {
      partLabel.textContent = `Part ${st.partIndex + 1} of ${n}`;
      partPrev.disabled = st.partIndex <= 0;
      partNext.disabled = st.partIndex >= n - 1;
    }
  }

  function showPart(index: number): void {
    if (!st.parts.length) return;
    const clamped = Math.max(0, Math.min(st.parts.length - 1, index));
    st.partIndex = clamped;
    st.generated = st.parts[clamped]!;
    promptEl.value = st.generated;
    st.edited = false;
    st.stale = false;
    updatePartsUi();
    updateBanner();
    setStatus(`Showing prompt part ${clamped + 1} of ${st.parts.length}.`);
  }

  function applyViewClasses(): void {
    dlg.classList.remove('xz-view-split', 'xz-view-diff', 'xz-view-prompt', 'xz-narrow-diff', 'xz-narrow-prompt');
    dlg.classList.add(`xz-view-${st.view}`);
    dlg.classList.add(st.narrowPane === 'prompt' ? 'xz-narrow-prompt' : 'xz-narrow-diff');
    for (const b of Array.from(dlg.querySelectorAll<HTMLButtonElement>('.xz-viewbtn'))) b.classList.toggle('on', b.dataset.view === st.view);
    for (const b of Array.from(dlg.querySelectorAll<HTMLButtonElement>('.xz-diffmode-btn'))) b.classList.toggle('on', b.dataset.diffmode === st.diffMode);
    for (const b of Array.from(dlg.querySelectorAll<HTMLButtonElement>('.xz-narrow-tab'))) b.classList.toggle('on', b.dataset.narrow === st.narrowPane);
    wrapBtn.textContent = `Wrap: ${st.wrap ? 'on' : 'off'}`;
    wrapBtn.classList.toggle('on', st.wrap);
    promptEl.classList.toggle('xz-wrap', st.wrap);
    promptEl.wrap = st.wrap ? 'soft' : 'off';
  }

  function renderToolbar(): void {
    presetSel.value = st.savedPresetName ? `saved:${st.savedPresetName}` : st.preset;
    const isCustom = st.preset === 'custom';
    objectiveInp.hidden = !isCustom;
    objectiveInp.value = st.customObjective;
    saveWrap.hidden = !isCustom;
    chkSymbols.checked = st.includeSymbols;
    chkTokens.checked = st.includeTokens;
    chkFull.checked = st.includeFullFile;
    contextSel.value = st.context === 0 ? 'full' : String(st.context);
    tokenSel.value = st.tokens;
    const data = st.data;
    const hasBuffer = st.input.buffer !== undefined;
    targetSel.hidden = !hasBuffer;
    targetSel.innerHTML = '';
    if (hasBuffer) {
      targetSel.append(opt('buffer', 'buffer (unsaved)'), opt('saved', 'saved file'));
      targetSel.value = st.input.target === 'saved' ? 'saved' : 'buffer';
    }
    baseSel.innerHTML = '';
    baseSel.append(opt('', 'last checkpoint'));
    if (data) for (const h of [...data.history].reverse()) baseSel.append(opt(h.id, `${h.id.slice(0, 7)} ${h.message.slice(0, 44)}`));
    baseSel.value = st.input.baseSnapshotId ?? '';
    if (st.input.baseSnapshotId && baseSel.value !== st.input.baseSnapshotId) baseSel.value = '';
    applyViewClasses();
  }

  function updateHeader(): void {
    const data = st.data;
    const r = activeReport();
    const file = st.previewActive ? `preview: ${r?.path ?? ''}` : r?.path || (data?.target === 'workspace' ? 'workspace' : data?.path || '');
    titleEl.textContent = `XZvac Context Prompt Builder${file ? ` - ${file}` : ''}`;
    const type = r?.commit.type ?? 'chore';
    const conf = r?.commit.confidence ?? 'low';
    tagEl.textContent = `${type} (${conf})`;
    tagEl.hidden = !r;
  }

  function updateStats(): void {
    const r = activeReport();
    const add = r?.added ?? 0;
    const rem = r?.removed ?? 0;
    statAdd.textContent = `+${add}`;
    statDel.textContent = `-${rem}`;
    statHunks.textContent = `${r?.hunks.length ?? 0} hunk${(r?.hunks.length ?? 0) === 1 ? '' : 's'}`;
    statChurn.textContent = `churn ${r?.churnPercent ?? 0}%`;
    statSym.textContent = r?.symbolChanges.length ? r.symbolChanges.slice(0, 2).map((c) => c.name).join(', ') + (r.symbolChanges.length > 2 ? ` +${r.symbolChanges.length - 2}` : '') : '';
    const text = promptEl.value;
    statTokens.textContent = `about ${Math.ceil(text.length / 4)} tokens · ${text.length.toLocaleString('en-US')} chars`;
  }

  function updateBanner(): void {
    bannerEl.classList.toggle('show', st.stale);
  }

  function updateSecretBar(): void {
    const b = st.build;
    if (!b || !b.secrets.length) {
      secretEl.classList.remove('show');
      return;
    }
    const kinds = [...new Set(b.secrets.map((s) => s.kind))].join(', ');
    secretEl.classList.add('show');
    secretText.textContent = b.redacted
      ? `${b.secrets.length} secret-like value${b.secrets.length === 1 ? '' : 's'} were redacted (${kinds}).`
      : `${b.secrets.length} secret-like value${b.secrets.length === 1 ? ' is' : 's are'} visible in the prompt (${kinds}).`;
    secretBtn.textContent = st.redact ? 'Show without redaction' : 'Redact again';
  }

  // ------------------------------------------------------------------ data + build

  function buildOptions(): Parameters<CoreApi['promptBuild']>[1] {
    const excluded: Record<string, number[]> = {};
    for (const [p, set] of Object.entries(st.excludedHunks)) {
      if (set.size) excluded[p] = [...set].sort((a, b) => a - b);
    }
    const files: Record<string, boolean> = {};
    for (const r of st.data?.files ?? []) files[r.path] = st.fileInclude[r.path] !== false;
    return {
      preset: st.preset,
      ...(st.preset === 'custom' ? { customObjective: st.customObjective } : {}),
      tokens: st.tokens,
      includeSymbols: st.includeSymbols,
      includeTokens: st.includeTokens,
      includeFullFile: st.includeFullFile,
      files,
      excludedHunks: excluded,
      redactSecrets: st.redact,
    };
  }

  async function regenerate(force: boolean): Promise<void> {
    if (!st.data) return;
    if (st.edited && !force) {
      st.stale = true;
      updateBanner();
      return;
    }
    const seq = ++st.buildSeq;
    st.busyBuild = true;
    setStatus('Building prompt...');
    try {
      const res = await core.promptBuild(st.input, buildOptions());
      if (seq !== st.buildSeq) return;
      st.build = res;
      st.parts = splitPromptParts(res.markdown, 16000, 12);
      st.partIndex = 0;
      st.generated = st.parts[0] ?? res.markdown;
      st.edited = false;
      st.stale = false;
      promptEl.value = st.generated;
      st.escAsked = false;
      updateBanner();
      updatePartsUi();
      updateSecretBar();
      updateStats();
      const notes: string[] = [];
      if (res.trimmed) notes.push('diff trimmed');
      if (res.dropped.length) notes.push(`left out: ${res.dropped.join(', ')}`);
      promptNote.textContent = notes.length ? notes.join(' · ') : '';
      setStatus(`Ready · about ${res.tokens} tokens`);
    } catch (e) {
      if (seq !== st.buildSeq) return;
      setStatus(`Could not build the prompt: ${errMsg(e)}`);
    } finally {
      if (seq === st.buildSeq) st.busyBuild = false;
    }
  }

  function optionsChanged(): void {
    st.secretConfirm = false;
    renderToolbar();
    updateHeader();
    if (st.edited) {
      st.stale = true;
      updateBanner();
    } else {
      void regenerate(false);
    }
  }

  async function refreshData(): Promise<void> {
    const seq = ++st.seq;
    st.busyData = true;
    st.loadError = undefined;
    setStatus('Reading changes...');
    try {
      const data = await core.promptData(st.input);
      if (seq !== st.seq) return;
      st.data = data;
      st.activeFile = 0;
      st.fileInclude = {};
      st.excludedHunks = {};
      st.expanded = new Set<string>();
      st.hunkPos = {};
      st.preview = undefined;
      st.previewActive = false;
      st.previewIndex = 0;
      st.applyConfirm = false;
      applyGoBtn.textContent = 'Apply + checkpoint';
      applyGoBtn.disabled = true;
      applyState.textContent = '';
      renderToolbar();
      renderAll();
      await regenerate(true);
    } catch (e) {
      if (seq !== st.seq) return;
      st.loadError = errMsg(e);
      st.data = undefined;
      renderError(st.loadError);
    } finally {
      if (seq === st.seq) st.busyData = false;
    }
  }

  function renderError(message: string): void {
    railEl.innerHTML = '';
    diffNote.hidden = true;
    diffScroll.innerHTML = '';
    const box = el('div', 'xz-error', 'xz-empty');
    box.append(el('div', undefined, undefined, `The summariser could not read your files:\n${message}`));
    const retry = el('button', 'xz-retry', 'xz-btn primary', 'Retry');
    retry.type = 'button';
    retry.addEventListener('click', () => void refreshData());
    box.append(retry);
    diffScroll.append(box);
    promptEl.value = '';
    updateStats();
    setStatus('Error');
  }

  // ------------------------------------------------------------------ rendering

  function renderRail(): void {
    const data = st.data;
    const files = data?.files ?? [];
    railEl.innerHTML = '';
    if (files.length <= 1) return;
    files.forEach((r, i) => {
      const row = el('div', undefined, `xz-file${i === activeIndex() && !st.previewActive ? ' active' : ''}`);
      const cb = el('input') as HTMLInputElement;
      cb.type = 'checkbox';
      cb.checked = st.fileInclude[r.path] !== false;
      cb.title = 'Include this file in the prompt';
      cb.setAttribute('aria-label', `Include ${r.path}`);
      cb.addEventListener('change', () => {
        st.fileInclude[r.path] = cb.checked;
        optionsChanged();
      });
      const btn = el('button', undefined, 'xz-file-btn');
      btn.type = 'button';
      btn.title = r.path;
      btn.append(el('span', undefined, 'xz-fname', r.path), el('span', undefined, 'xz-fstat', `+${r.added} -${r.removed} · ${r.commit.type} · risk ${r.risk}`));
      btn.addEventListener('click', () => {
        st.previewActive = false;
        st.activeFile = i;
        renderRail();
        renderDiff();
        updateHeader();
        updateStats();
      });
      row.append(cb, btn);
      railEl.append(row);
    });
  }

  function diffNoteFor(r: FileReport | undefined): string {
    if (st.previewActive) return '';
    const data = st.data;
    if (!data) return '';
    if (!data.hasCheckpoint) return 'No checkpoint yet. The full file is included.';
    if (!r) return 'Nothing changed. You can still build a prompt from the file.';
    if (r.binary) return `${r.path} is a binary file${r.note ? ` (${r.note})` : ''}; no diff is shown.`;
    if (r.tooLarge) return `${r.path} is over 2 MB; no diff is shown.`;
    if (!r.hunks.length) {
      if (r.invisible.length) return `Only invisible change${r.invisible.length === 1 ? '' : 's'}: ${r.invisible.join('; ')}.`;
      return 'Nothing changed. You can still build a prompt from the file.';
    }
    return '';
  }

  function renderDiff(): void {
    const data = st.data;
    const r = activeReport();
    if (st.loadError) return;
    const note = diffNoteFor(r);
    diffNote.hidden = !note;
    diffNote.textContent = note;
    undoRevertBtn.hidden = !st.lastRevert && !st.bufferUndo;
    if (st.previewActive && st.preview) {
      const files = st.preview.files;
      previewNote.textContent = `Patch preview (not applied) · ${st.preview.ok ? 'every hunk matches' : 'cannot apply'} · +${st.preview.added} -${st.preview.removed}`;
      previewBack.hidden = false;
      previewPrev.hidden = files.length <= 1;
      previewNext.hidden = files.length <= 1;
      diffTitle.textContent = `Preview: ${r?.path ?? ''}`;
    } else {
      previewNote.textContent = '';
      previewBack.hidden = true;
      previewPrev.hidden = true;
      previewNext.hidden = true;
      diffTitle.textContent = r ? `Diff: ${r.path}` : 'Diff';
    }
    diffScroll.innerHTML = '';
    st.diffHandle = undefined;
    if (!r || st.loadError) return;
    if (r.binary || r.tooLarge) return;
    if (!r.hunks.length) return;
    const keyBase = st.previewActive ? `preview:${r.path}` : r.path;
    const excluded = st.previewActive ? undefined : st.excludedHunks[r.path];
    const canRevert = !st.previewActive && r.kind === 'modified' && (data?.target !== 'buffer' || !!hooks?.setBufferText);
    if (st.diffMode === 'side') {
      st.diffHandle = renderSideBySide(diffScroll, r, {
        ...(excluded ? { excluded } : {}),
        ...(canRevert ? { onRevert: (idx: number) => void revertHunk(r.path, idx) } : {}),
      });
    } else if (st.diffMode === 'word') {
      st.diffHandle = renderWordDiff(diffScroll, r, {
        ...(excluded ? { excluded } : {}),
        ...(canRevert ? { onRevert: (idx: number) => void revertHunk(r.path, idx) } : {}),
      });
    } else {
      st.diffHandle = renderDiffView(diffScroll, r, {
        ...(excluded ? { excluded } : {}),
        expanded: st.expanded,
        onToggle: (key) => {
          if (st.expanded.has(key)) st.expanded.delete(key);
          else st.expanded.add(key);
          st.hunkPos[keyBase] = st.hunkPos[keyBase] ?? 0;
          renderDiff();
        },
        ...(canRevert ? { onRevert: (idx: number) => void revertHunk(r.path, idx) } : {}),
      });
    }
    void data;
  }

  async function revertHunk(path: string, hunkIndex: number): Promise<void> {
    if (!st.data) return;
    const report = st.data.files.find((r) => r.path === path);
    if (!report) return;
    if (st.data.target === 'buffer') {
      if (!hooks?.setBufferText) {
        setStatus('Save or switch the target to the saved file before reverting a hunk.');
        return;
      }
      const hunk = report.hunks[hunkIndex];
      if (!hunk) {
        setStatus('That hunk no longer exists. Refresh the diff and try again.');
        return;
      }
      const oldText = st.data.texts[path]?.newText ?? '';
      try {
        const newText = revertHunkText(oldText, hunk);
        if (newText === oldText) {
          setStatus('That hunk has no net change to revert.');
          return;
        }
        if (!hooks.setBufferText(path, newText)) {
          setStatus('The IDE buffer is not open at that file; save it or open it again.');
          return;
        }
        st.bufferUndo = { path, oldText };
        st.lastRevert = undefined;
        st.input.buffer = newText;
        await refreshData();
        setStatus(`Reverted hunk ${hunkIndex + 1} of ${path} in the IDE buffer. Use Undo revert to restore it.`);
      } catch (e) {
        setStatus(`Revert failed: ${e instanceof RevertHunkError ? e.message : errMsg(e)}`);
      }
      return;
    }
    setStatus(`Reverting hunk ${hunkIndex + 1} of ${path}...`);
    try {
      const res = await core.revertPromptHunk({
        path,
        hunkIndex,
        ...(st.input.baseSnapshotId ? { baseSnapshotId: st.input.baseSnapshotId } : {}),
        ...(st.input.contextLines !== undefined ? { contextLines: st.input.contextLines } : {}),
      });
      if (!res.ok) {
        setStatus(`Revert failed: ${res.error}`);
        return;
      }
      st.lastRevert = { token: res.undoToken, path: res.path };
      st.bufferUndo = undefined;
      await refreshData();
      setStatus(`Reverted hunk ${hunkIndex + 1} of ${res.path} (${res.changed} changed line${res.changed === 1 ? '' : 's'}). Use Undo revert to restore it.`);
    } catch (e) {
      setStatus(`Revert failed: ${errMsg(e)}`);
    }
  }

  async function undoRevert(): Promise<void> {
    if (st.bufferUndo) {
      const undo = st.bufferUndo;
      if (!hooks?.setBufferText?.(undo.path, undo.oldText)) {
        setStatus('Undo failed: the IDE buffer is not open at that file.');
        return;
      }
      st.bufferUndo = undefined;
      st.input.buffer = undo.oldText;
      await refreshData();
      setStatus(`Undid the revert of ${undo.path} in the IDE buffer.`);
      return;
    }
    const last = st.lastRevert;
    if (!last) return;
    setStatus(`Undoing revert of ${last.path}...`);
    try {
      const res = await core.undoPromptRevert(last.token);
      if (!res.ok) {
        setStatus(`Undo failed: ${res.error}`);
        return;
      }
      st.lastRevert = undefined;
      await refreshData();
      setStatus(`Undid the revert of ${res.path}.`);
    } catch (e) {
      setStatus(`Undo failed: ${errMsg(e)}`);
    }
  }

  function renderAll(): void {
    renderToolbar();
    renderRail();
    renderDiff();
    updateHeader();
    updateStats();
    updateBanner();
    updateSecretBar();
  }

  // ------------------------------------------------------------------ actions

  function slug(): string {
    const r = activeReport();
    const base = r?.path ?? 'workspace';
    return base.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'workspace';
  }

  function downloadName(): string {
    const d = new Date();
    const p = (n: number): string => String(n).padStart(2, '0');
    return `prompt-${slug()}-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.md`;
  }

  /** Secrets included in the prompt need an explicit click each time Copy/Download is used. */
  function secretGate(action: string): boolean {
    const b = st.build;
    if (!b || b.redacted || !b.secrets.length) return true;
    if (st.secretConfirm) {
      st.secretConfirm = false;
      return true;
    }
    st.secretConfirm = true;
    setStatus(`${b.secrets.length} secret-like value${b.secrets.length === 1 ? '' : 's'} in the prompt. Click ${action} again to include ${b.secrets.length === 1 ? 'it' : 'them'}.`);
    return false;
  }

  async function copyPrompt(): Promise<void> {
    if (!secretGate('Copy')) return;
    const text = promptEl.value;
    try {
      await navigator.clipboard.writeText(text);
      setStatus(`Copied ${text.length} characters.`);
    } catch {
      promptEl.focus();
      promptEl.select();
      setStatus('Could not use the clipboard. The text is selected: press Ctrl+C.');
    }
  }

  function downloadPrompt(): void {
    if (!secretGate('Download')) return;
    const blob = new Blob([promptEl.value], { type: 'text/markdown' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = downloadName();
    a.style.display = 'none';
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    setStatus(`Saved ${a.download}.`);
  }

  async function exportUnifiedPatch(): Promise<void> {
    const data = st.data;
    if (!data || !data.files.length) {
      setStatus('No changed files to export.');
      return;
    }
    try {
      const { toUnified } = await import('../engine/hunks');
      const chunks: string[] = [];
      for (const r of data.files) {
        if (r.binary || r.tooLarge || !r.hunks.length) continue;
        chunks.push(toUnified(r.path, r.hunks, r.ends, r.kind === 'renamed' ? 'modified' : r.kind));
      }
      if (!chunks.length) {
        setStatus('No text line hunks to export as a .patch.');
        return;
      }
      const name = `${slug()}.patch`;
      const blob = new Blob([chunks.join('\n')], { type: 'text/x-diff' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      a.style.display = 'none';
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setStatus(`Saved ${name} (${chunks.length} changed file${chunks.length === 1 ? '' : 's'}).`);
    } catch (e) {
      setStatus(`Could not export .patch: ${errMsg(e)}`);
    }
  }

  function exportReviewHtml(): void {
    const data = st.data;
    if (!data) {
      setStatus('No review data to export.');
      return;
    }
    const name = `${slug()}.review.html`;
    const html = reviewReportHtml(data, `XZvac review report: ${slug()}`);
    const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.style.display = 'none';
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    setStatus(`Saved ${name} (standalone, script-free HTML report).`);
  }

  function closeDrawer(): void {
    dlg.close();
  }

  // ------------------------------------------------------------------ apply patch

  function renderApplyState(): void {
    applyEl.classList.toggle('show', st.applyOpen);
    applyGoBtn.disabled = !(st.preview?.ok && !st.applyBusy);
    applyPreviewBtn.disabled = st.applyBusy;
    applyEl.setAttribute('aria-hidden', st.applyOpen ? 'false' : 'true');
    if (st.applyResultText) {
      applyOut.textContent = st.applyResultText;
      applyOut.classList.toggle('bad', st.applyResultBad);
    }
  }

  async function previewApply(): Promise<void> {
    if (st.applyBusy) return;
    st.applyText = applyTextEl.value;
    if (!st.applyText.trim()) {
      setApplyOut('Paste the AI reply first.', true);
      return;
    }
    st.applyBusy = true;
    st.applyConfirm = false;
    applyGoBtn.textContent = 'Apply + checkpoint';
    renderApplyState();
    setApplyOut('Checking every hunk...');
    const wantedText = st.applyText;
    try {
      const res = await core.replyPreview(wantedText);
      if (st.applyText !== wantedText) return;
      st.preview = res;
      st.previewActive = false;
      const lines: string[] = [];
      for (const f of res.files) {
        const tag = f.ok ? (f.isNew ? 'new file' : f.isDelete ? 'delete' : 'modify') : 'cannot apply';
        lines.push(`${f.ok ? 'OK  ' : 'FAIL'} ${f.path}  +${f.added} -${f.removed}  ${tag}${f.errors.length ? `: ${f.errors.join('; ')}` : ''}`);
      }
      for (const e of res.errors) lines.push(`error: ${e}`);
      lines.push(res.ok ? 'Every hunk matches. Nothing has been changed yet.' : 'Nothing can be applied until every hunk matches. Nothing was changed.');
      setApplyOut(lines.join('\n'), !res.ok);
      applyState.textContent = res.ok ? `${res.files.length} file(s) ready` : 'not ready';
      if (res.files.some((f) => f.preview)) {
        st.previewActive = true;
        st.previewIndex = 0;
        st.activeFile = Math.max(0, res.files.findIndex((f) => f.preview));
      }
      renderRail();
      renderDiff();
      updateHeader();
      updateStats();
    } catch (e) {
      if (st.applyText !== wantedText) return;
      st.preview = undefined;
      setApplyOut(`Preview failed: ${errMsg(e)}`, true);
    } finally {
      st.applyBusy = false;
      renderApplyState();
    }
  }

  async function confirmApply(): Promise<void> {
    if (st.applyBusy || !st.preview?.ok) return;
    if (!st.applyConfirm) {
      st.applyConfirm = true;
      applyGoBtn.textContent = 'Confirm: save checkpoint + apply';
      applyState.textContent = 'Click again to apply';
      setApplyOut(`${applyOut.textContent ?? ''}\nClick "Confirm: save checkpoint + apply" to save a checkpoint first, then write these changes.`);
      return;
    }
    st.applyBusy = true;
    st.applyConfirm = false;
    applyGoBtn.textContent = 'Apply + checkpoint';
    renderApplyState();
    setApplyOut('Saving a checkpoint and applying...');
    try {
      const res = await core.replyApply(st.applyText);
      const lines: string[] = [];
      if (res.checkpoint) lines.push(`Checkpoint ${res.checkpoint.id.slice(0, 7)}: ${res.checkpoint.message}`);
      for (const e of res.errors) lines.push(`error: ${e}`);
      if (res.ok) lines.push(`Applied ${res.applied.length} file${res.applied.length === 1 ? '' : 's'}: ${res.applied.join(', ')}`);
      else lines.push(`Applied ${res.applied.length} file(s) before an error; the checkpoint has the state before the patch.`);
      setApplyOut(lines.join('\n'), !res.ok);
      applyState.textContent = res.ok ? 'applied' : 'failed';
      if (res.ok) {
        st.preview = undefined;
        st.previewActive = false;
        st.applyText = '';
        applyTextEl.value = '';
        applyGoBtn.disabled = true;
        await refreshData();
        setStatus(`Applied ${res.applied.length} file${res.applied.length === 1 ? '' : 's'} and refreshed the changes.`);
      } else {
        // Never leave an "ok" preview active after a failed or partial apply.
        st.preview = undefined;
        st.previewActive = false;
        st.applyConfirm = false;
        if (res.applied.length) await refreshData();
      }
    } catch (e) {
      setApplyOut(`Apply failed: ${errMsg(e)}`, true);
    } finally {
      st.applyBusy = false;
      renderApplyState();
    }
  }

  // ------------------------------------------------------------------ events

  $('xz-close').addEventListener('click', () => closeDrawer());
  presetSel.addEventListener('change', () => {
    const v = presetSel.value;
    if (v.startsWith('saved:')) {
      const name = v.slice('saved:'.length);
      const saved = st.customPresets.find((s) => s.name === name);
      if (saved) {
        st.preset = 'custom';
        st.savedPresetName = saved.name;
        st.customObjective = saved.objective;
      }
    } else {
      st.preset = v;
      st.savedPresetName = '';
    }
    savePref('prompt.preset', st.preset);
    if (st.preset === 'custom') savePref('prompt.customObjective', st.customObjective);
    optionsChanged();
  });
  let customTimer: ReturnType<typeof setTimeout> | undefined;
  objectiveInp.addEventListener('input', () => {
    st.customObjective = objectiveInp.value;
    savePref('prompt.customObjective', st.customObjective);
    if (customTimer !== undefined) clearTimeout(customTimer);
    customTimer = setTimeout(() => {
      customTimer = undefined;
      optionsChanged();
    }, 300);
  });
  savePresetBtn.addEventListener('click', () => {
    const name = presetNameInp.value.trim().slice(0, 32);
    const objective = st.customObjective.trim();
    if (!name) {
      setStatus('Type a name for the preset first.');
      presetNameInp.focus();
      return;
    }
    if (!objective) {
      setStatus('Type the objective text first.');
      objectiveInp.focus();
      return;
    }
    st.customPresets = [...st.customPresets.filter((s) => s.name !== name), { name, objective }].slice(-8);
    savePref('prompt.customPresets', st.customPresets);
    presetSel.innerHTML = '';
    for (const p of PRESETS) presetSel.append(opt(p.id, p.label));
    for (const s of st.customPresets) presetSel.append(opt(`saved:${s.name}`, `Saved: ${s.name}`));
    st.savedPresetName = name;
    st.preset = 'custom';
    st.customObjective = objective;
    presetSel.value = `saved:${name}`;
    presetNameInp.value = '';
    setStatus(`Saved preset '${name}'.`);
    optionsChanged();
  });
  contextSel.addEventListener('change', () => {
    const v = contextSel.value;
    st.context = v === 'full' ? 0 : Number(v);
    savePref('prompt.context', v);
    void refreshData();
  });
  chkSymbols.addEventListener('change', () => {
    st.includeSymbols = chkSymbols.checked;
    savePref('prompt.symbols', st.includeSymbols);
    optionsChanged();
  });
  chkTokens.addEventListener('change', () => {
    st.includeTokens = chkTokens.checked;
    savePref('prompt.includeTokens', st.includeTokens);
    optionsChanged();
  });
  chkFull.addEventListener('change', () => {
    st.includeFullFile = chkFull.checked;
    savePref('prompt.full', st.includeFullFile);
    optionsChanged();
  });
  baseSel.addEventListener('change', () => {
    const v = baseSel.value;
    if (v) st.input.baseSnapshotId = v;
    else delete st.input.baseSnapshotId;
    void refreshData();
  });
  targetSel.addEventListener('change', () => {
    st.input.target = targetSel.value === 'saved' ? 'saved' : 'buffer';
    void refreshData();
  });
  tokenSel.addEventListener('change', () => {
    st.tokens = tokenSel.value;
    savePref('prompt.tokens', st.tokens);
    optionsChanged();
  });
  for (const b of Array.from(dlg.querySelectorAll<HTMLButtonElement>('.xz-viewbtn'))) {
    b.addEventListener('click', () => {
      st.view = b.dataset.view as View;
      savePref('prompt.view', st.view);
      applyViewClasses();
    });
  }
  for (const b of Array.from(dlg.querySelectorAll<HTMLButtonElement>('.xz-narrow-tab'))) {
    b.addEventListener('click', () => {
      st.narrowPane = b.dataset.narrow === 'prompt' ? 'prompt' : 'diff';
      applyViewClasses();
    });
  }
  wrapBtn.addEventListener('click', () => {
    st.wrap = !st.wrap;
    savePref('prompt.wrap', st.wrap);
    applyViewClasses();
  });
  $('xz-regen').addEventListener('click', () => void regenerate(true));
  $('xz-keep').addEventListener('click', () => {
    st.stale = false;
    updateBanner();
    setStatus('Kept your text. Options are updated without regenerating.');
  });
  secretBtn.addEventListener('click', () => {
    st.redact = !st.redact;
    optionsChanged();
  });
  $('xz-reset').addEventListener('click', () => {
    promptEl.value = st.generated;
    st.edited = false;
    st.stale = false;
    st.escAsked = false;
    updateBanner();
    updateStats();
    setStatus('Prompt edits reset.');
  });
  $('xz-copy').addEventListener('click', () => void copyPrompt());
  $('xz-download').addEventListener('click', () => downloadPrompt());
  for (const b of Array.from(dlg.querySelectorAll<HTMLButtonElement>('.xz-diffmode-btn'))) {
    b.addEventListener('click', () => {
      st.diffMode = b.dataset.diffmode === 'side' ? 'side' : b.dataset.diffmode === 'word' ? 'word' : 'unified';
      applyViewClasses();
      renderDiff();
    });
  }
  partPrev.addEventListener('click', () => showPart(st.partIndex - 1));
  partNext.addEventListener('click', () => showPart(st.partIndex + 1));
  exportPatchBtn.addEventListener('click', () => void exportUnifiedPatch());
  exportHtmlBtn.addEventListener('click', () => exportReviewHtml());
  $('xz-apply-toggle').addEventListener('click', () => {
    st.applyOpen = !st.applyOpen;
    renderApplyState();
    if (st.applyOpen) applyTextEl.focus();
  });
  undoRevertBtn.addEventListener('click', () => void undoRevert());
  previewBack.addEventListener('click', () => {
    st.previewActive = false;
    renderRail();
    renderDiff();
    updateHeader();
    updateStats();
  });
  previewPrev.addEventListener('click', () => {
    const files = st.preview?.files ?? [];
    if (!files.length) return;
    st.previewIndex = (Math.max(0, st.previewIndex) - 1 + files.length) % files.length;
    renderDiff();
    updateHeader();
    updateStats();
  });
  previewNext.addEventListener('click', () => {
    const files = st.preview?.files ?? [];
    if (!files.length) return;
    st.previewIndex = (Math.max(0, st.previewIndex) + 1) % files.length;
    renderDiff();
    updateHeader();
    updateStats();
  });
  applyTextEl.addEventListener('input', () => {
    st.applyText = applyTextEl.value;
    st.preview = undefined;
    st.applyConfirm = false;
    st.previewActive = false;
    applyGoBtn.disabled = true;
    applyGoBtn.textContent = 'Apply + checkpoint';
    applyState.textContent = '';
    setApplyOut('');
  });
  applyPreviewBtn.addEventListener('click', () => void previewApply());
  applyGoBtn.addEventListener('click', () => void confirmApply());

  promptEl.addEventListener('input', () => {
    st.edited = promptEl.value !== st.generated;
    st.escAsked = false;
    st.secretConfirm = false;
    if (!st.edited) st.stale = false;
    updateBanner();
    updateStats();
  });

  dlg.addEventListener('cancel', (e) => {
    if (st.edited && !st.escAsked) {
      e.preventDefault();
      st.escAsked = true;
      setStatus('Unsaved prompt edits. Press Esc again to close without saving them.');
      return;
    }
    // allow the close; the close event finishes cleanup
  });

  dlg.addEventListener('keydown', (e) => {
    const t = e.target as HTMLElement | null;
    const typing = t === promptEl || t === applyTextEl || t === objectiveInp || t === presetNameInp || t?.tagName === 'INPUT' || t?.tagName === 'SELECT';
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key === 'Enter') {
      e.preventDefault();
      void copyPrompt();
      return;
    }
    if (mod && e.key.toLowerCase() === 's') {
      e.preventDefault();
      downloadPrompt();
      return;
    }
    if (e.altKey && ['1', '2', '3'].includes(e.key)) {
      e.preventDefault();
      st.view = VIEWS[Number(e.key) - 1]!;
      savePref('prompt.view', st.view);
      applyViewClasses();
      return;
    }
    if (e.altKey && (e.key.toLowerCase() === 'j' || e.key.toLowerCase() === 'k')) {
      e.preventDefault();
      const files = currentReports();
      if (files.length < 2) return;
      const delta = e.key.toLowerCase() === 'j' ? 1 : -1;
      if (st.previewActive) st.previewIndex = (Math.max(0, st.previewIndex) + delta + files.length) % files.length;
      else st.activeFile = (Math.max(0, st.activeFile) + delta + files.length) % files.length;
      renderRail();
      renderDiff();
      updateHeader();
      updateStats();
      return;
    }
    if (e.altKey && e.key.toLowerCase() === 'w') {
      e.preventDefault();
      st.wrap = !st.wrap;
      savePref('prompt.wrap', st.wrap);
      applyViewClasses();
      return;
    }
    if (e.key === 'F7') {
      e.preventDefault();
      const r = activeReport();
      if (!r || !r.hunks.length) return;
      const key = st.previewActive ? `preview:${r.path}` : r.path;
      const cur = st.hunkPos[key] ?? (e.shiftKey ? 0 : -1);
      const next = (cur + (e.shiftKey ? -1 : 1) + r.hunks.length) % r.hunks.length;
      st.hunkPos[key] = next;
      st.diffHandle?.gotoHunk(next);
      setStatus(`Hunk ${next + 1} of ${r.hunks.length}${r.hunks[next]?.scopes.length ? ` · ${r.hunks[next]!.scopes.join(', ')}` : ''}`);
      return;
    }
    if (e.key === '?' && !typing) {
      e.preventDefault();
      keysEl.classList.toggle('show');
      keysEl.textContent = KEYS_HELP;
      return;
    }
    if (e.key === 'Escape' && keysEl.classList.contains('show')) {
      keysEl.classList.remove('show');
    }
  });
  keysEl.textContent = KEYS_HELP;

  // ------------------------------------------------------------------ open

  dlg.addEventListener('close', () => {
    if (st.seq >= 0) st.seq++;
    st.buildSeq++;
    if (customTimer !== undefined) {
      clearTimeout(customTimer);
      customTimer = undefined;
    }
    dlg.remove();
    if (opener && opener.isConnected) opener.focus();
  });

  dlg.showModal();
  renderToolbar();
  updateStats();
  applyViewClasses();
  await refreshData();
  promptEl.focus();
}
