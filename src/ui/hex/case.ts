/** Case workspace, report export and allowlisted analysis recipes (lazy Toolkit/Hex page). */
import type { ByteSource } from '../../hex/source';
import type { Bookmark } from '../../hex/bookmarks';
import type { Finding } from '../../hex/signatures/types';
import type { Signature } from '../../hex/signatures/types';
import type { StructureTemplate } from '../../hex/templates';
import {
  caseToHtml,
  caseToMarkdown,
  dedupeFindings,
  emptyCase,
  emptyIocs,
  extractIocs,
  mergeIocs,
  parseHexCase,
  parseRecipe,
  serializeHexCase,
  type CaseAnnotations,
  type CaseFileEntry,
  type CaseIocs,
  type CaseRecipeStep,
  type HexCase,
} from '../../hex/casefile';
import { parseCustomSignatureText, CUSTOM_SIGNATURES_FILE } from '../../hex/signatures/custom';
import { sha256Source } from '../../hex/session';
import { decodeIfEncrypted, encryptCaseText, isEncryptedCaseText } from '../../hex/crypt';
import { RECIPES_FILE, parseRecipeLibrary, serializeRecipeLibrary, type RecipeLibrary, type SavedRecipe } from '../../hex/recipes';

export interface CaseHost {
  root: HTMLElement;
  getFile(): { name: string; length: number; source: ByteSource } | undefined;
  getContext(): { notes: string; bookmarks: Bookmark[]; templates: StructureTemplate[]; findings: Finding[] };
  listCaseFiles(): Promise<Array<{ path: string; name: string; size: number }>>;
  readTextFile(path: string): Promise<string | undefined>;
  writeTextFile(path: string, text: string): Promise<{ ok: boolean; error?: string }>;
  /** Open any VFS file for case-wide scanning (optional for old hosts). */
  openBinary?(path: string): Promise<{ ok: true; name: string; source: ByteSource } | { ok: false; error: string }>;
}

export interface HexCasePage {
  onShow(): void;
  onFileChanged(): void;
  shutdown(): void;
}

const HTML = `
<div class="hx-case">
  <div class="hx-tools-row">
    <label class="hx-field" for="hx-case-name">Case name</label>
    <input id="hx-case-name" class="hx-goto" type="text" value="Untitled case" maxlength="80" spellcheck="false" autocomplete="off">
    <button id="hx-case-new" class="hx-btn" type="button">New case</button>
    <button id="hx-case-save" class="hx-btn hx-primary" type="button">Save case</button>
    <select id="hx-case-load" class="hx-select" aria-label="Saved cases"><option value="">Saved cases...</option></select>
    <button id="hx-case-load-btn" class="hx-btn" type="button">Load</button>
    <input id="hx-case-import-file" type="file" accept=".json,application/json" hidden>
    <button id="hx-case-import" class="hx-btn" type="button">Import PC</button>
  </div>
  <div class="hx-tools-row">
    <label class="hx-field" for="hx-case-password">Password</label>
    <input id="hx-case-password" class="hx-goto hx-edit-small" type="password" placeholder="for encrypted cases" spellcheck="false" autocomplete="off">
    <label class="hx-check"><input id="hx-case-encrypt" type="checkbox"> Encrypt case file</label>
    <span class="hx-meta">Leave blank for plain JSON; encrypted files use PBKDF2-SHA256 + AES-GCM.</span>
  </div>
  <div class="hx-tools-row">
    <button id="hx-case-add" class="hx-btn hx-primary" type="button">Add current file</button>
    <button id="hx-case-analyze-all" class="hx-btn" type="button" title="Scan every case file for signatures, strings, containers, format info and IOCs">Analyze all files</button>
    <button id="hx-case-export-html" class="hx-btn" type="button">Export HTML report</button>
    <button id="hx-case-export-md" class="hx-btn" type="button">Export Markdown</button>
    <span id="hx-case-status" class="hx-meta hx-tools-status" role="status"></span>
  </div>
  <div class="hx-case-grid">
    <section class="hx-case-box">
      <div class="hx-tools-sec">Case notes</div>
      <textarea id="hx-case-notes" class="hx-tools-text" rows="4" spellcheck="false" placeholder="Case summary, hypotheses, next steps..."></textarea>
      <div class="hx-tools-sec">Indicators of compromise</div>
      <div id="hx-case-iocs" class="hx-meta hx-case-iocs"></div>
      <div class="hx-tools-sec">Files</div>
      <div id="hx-case-files" class="hx-an-list"></div>
      <label class="hx-field" for="hx-case-file-notes">Selected file notes</label>
      <textarea id="hx-case-file-notes" class="hx-tools-text" rows="3" spellcheck="false" placeholder="Notes for the selected file"></textarea>
      <div class="hx-tools-row"><button id="hx-case-file-notes-save" class="hx-btn" type="button">Save file notes</button><button id="hx-case-file-remove" class="hx-btn" type="button">Remove selected</button></div>
    </section>
    <section class="hx-case-box">
      <div class="hx-tools-sec">Allowlisted recipe</div>
      <p class="hx-meta">Strict JSON steps; no expressions or code. Ops: hash, info, scan, strings (minLength/max), containers, report. Runs on the current file, all case files or a folder under /home/user.</p>
      <div class="hx-tools-row">
        <label class="hx-field" for="hx-case-recipe-lib">Saved recipes</label>
        <select id="hx-case-recipe-lib" class="hx-select" aria-label="Saved recipes"><option value="">(none)</option></select>
        <input id="hx-case-recipe-name" class="hx-goto hx-edit-small" type="text" placeholder="Recipe name" maxlength="60" spellcheck="false" autocomplete="off">
        <button id="hx-case-recipe-save" class="hx-btn" type="button">Save recipe</button>
        <button id="hx-case-recipe-delete" class="hx-btn" type="button">Delete</button>
        <button id="hx-case-recipe-export" class="hx-btn" type="button">Export library</button>
        <input id="hx-case-recipes-import-file" type="file" accept=".json,application/json" hidden>
        <button id="hx-case-recipes-import" class="hx-btn" type="button">Import library</button>
      </div>
      <textarea id="hx-case-recipe" class="hx-tools-text" rows="7" spellcheck="false">[
  {"op": "hash"},
  {"op": "info"},
  {"op": "scan"},
  {"op": "strings", "minLength": 4, "max": 100},
  {"op": "containers"}
]</textarea>
      <div class="hx-tools-row">
        <label class="hx-field" for="hx-case-recipe-target">Target</label>
        <select id="hx-case-recipe-target" class="hx-select" aria-label="Recipe target">
          <option value="current">current file</option>
          <option value="case">all case files</option>
          <option value="folder">folder...</option>
        </select>
        <input id="hx-case-recipe-folder" class="hx-goto hx-edit-small" type="text" placeholder="folder path" spellcheck="false" autocomplete="off">
        <button id="hx-case-recipe-run" class="hx-btn hx-primary" type="button">Run recipe on current file</button>
        <button id="hx-case-recipe-cancel" class="hx-btn" type="button" hidden>Cancel</button>
        <button id="hx-case-recipe-export-json" class="hx-btn" type="button" disabled>Report JSON</button>
        <button id="hx-case-recipe-export-html" class="hx-btn" type="button" disabled>Report HTML</button>
        <span id="hx-case-recipe-status" class="hx-meta" role="status"></span>
      </div>
      <div id="hx-case-recipe-out" class="hx-meta hx-case-recipe-out"></div>
    </section>
  </div>
  <div id="hx-case-history" class="hx-meta"></div>
</div>`;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}

function annKey(name: string, len: number): string {
  return `xzvac:hex:disasm:${name}:${len}`;
}

function parseAnnotations(raw: string | null): CaseAnnotations | undefined {
  if (!raw) return undefined;
  try {
    const p = JSON.parse(raw) as Partial<CaseAnnotations>;
    const clean = (o: unknown): Record<string, string> => {
      const out: Record<string, string> = {};
      if (!o || typeof o !== 'object' || Array.isArray(o)) return out;
      for (const [k, v] of Object.entries(o as Record<string, unknown>).slice(0, 20000)) if (typeof v === 'string') out[k] = v.slice(0, 200);
      return out;
    };
    const a = { labels: clean(p.labels), comments: clean(p.comments), functions: clean(p.functions), symbols: clean(p.symbols) };
    if (!Object.keys(a.labels).length && !Object.keys(a.comments).length && !Object.keys(a.functions).length && !Object.keys(a.symbols).length) return undefined;
    return a;
  } catch {
    return undefined;
  }
}

interface RecipeReportFile {
  name: string;
  sha256: string;
  lines: string[];
}

interface RecipeRunReport {
  format: 'xzvac-hex-recipe-report';
  version: 1;
  recipe: { name: string; steps: CaseRecipeStep[] };
  target: string;
  generatedAt: string;
  files: RecipeReportFile[];
  cancelled: boolean;
}

function recipeReportHtml(report: RecipeRunReport): string {
  const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const files = report.files.map((f) => `<section><h2>${esc(f.name)}</h2><p class="meta">SHA-256 <code>${esc(f.sha256)}</code></p><pre>${esc(f.lines.join('\n'))}</pre></section>`).join('\n');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>XZvac recipe report: ${esc(report.recipe.name || 'recipe')}</title>
<style>:root{color-scheme:dark}body{margin:0;padding:24px;background:#0b0b0b;color:#d4d4d4;font:15px/1.45 system-ui,sans-serif}h1{font-size:22px}h2{font-size:17px;border-bottom:1px solid #2a2a2a;padding-bottom:4px}.meta{color:#9a9a9a}section{border:1px solid #2a2a2a;border-radius:6px;padding:8px 12px;margin:12px 0;background:#111}pre{white-space:pre-wrap;word-break:break-word;font:13px/1.4 ui-monospace,Consolas,monospace;color:#cfcfcf}</style></head><body>
<h1>XZvac recipe report: ${esc(report.recipe.name || 'recipe')}</h1>
<p class="meta">Target ${esc(report.target)} &middot; ${report.files.length} file(s) &middot; ${esc(report.generatedAt)}${report.cancelled ? ' &middot; cancelled' : ''}</p>
<p class="meta">Steps: ${report.recipe.steps.map((s) => esc(s.op)).join(', ')}</p>
${files || '<p class="meta">No files were processed.</p>'}
<p class="meta">Standalone script-free report generated by XZvac.</p>
</body></html>
`;
}

export function createCasePage(host: CaseHost): HexCasePage {
  let seq = 0;
  let busy = false;
  let recipeRunning = false;
  let recipeCancelled = false;
  let lastRecipeReport: RecipeRunReport | undefined;
  let caseData: HexCase = emptyCase('Untitled case');
  let selectedFile = -1;
  let savedCases: Array<{ path: string; name: string; size: number }> = [];
  let library: RecipeLibrary = { format: 'xzvac-hex-recipes', version: 1, recipes: [] };
  let libraryLoaded = false;
  host.root.innerHTML = HTML;
  const q = <T extends HTMLElement>(id: string): T => host.root.querySelector('#' + id) as T;
  const nameEl = q<HTMLInputElement>('hx-case-name');
  const notesEl = q<HTMLTextAreaElement>('hx-case-notes');
  const filesEl = q('hx-case-files');
  const iocsEl = q('hx-case-iocs');
  const fileNotesEl = q<HTMLTextAreaElement>('hx-case-file-notes');
  const statusEl = q('hx-case-status');
  const loadSel = q<HTMLSelectElement>('hx-case-load');
  const passwordEl = q<HTMLInputElement>('hx-case-password');
  const encryptEl = q<HTMLInputElement>('hx-case-encrypt');
  const recipeEl = q<HTMLTextAreaElement>('hx-case-recipe');
  const recipeNameEl = q<HTMLInputElement>('hx-case-recipe-name');
  const recipeLibSel = q<HTMLSelectElement>('hx-case-recipe-lib');
  const recipeTargetSel = q<HTMLSelectElement>('hx-case-recipe-target');
  const recipeFolderEl = q<HTMLInputElement>('hx-case-recipe-folder');
  const recipeStatus = q('hx-case-recipe-status');
  const recipeOut = q('hx-case-recipe-out');
  const recipeCancelBtn = q<HTMLButtonElement>('hx-case-recipe-cancel');
  const recipeExportJsonBtn = q<HTMLButtonElement>('hx-case-recipe-export-json');
  const recipeExportHtmlBtn = q<HTMLButtonElement>('hx-case-recipe-export-html');
  const historyEl = q('hx-case-history');
  const importInput = q<HTMLInputElement>('hx-case-import-file');
  const recipesImportInput = q<HTMLInputElement>('hx-case-recipes-import-file');

  const setStatus = (text: string, err = false): void => {
    statusEl.textContent = text;
    statusEl.classList.toggle('err', err);
  };
  const touch = (action: string, detail: string): void => {
    caseData.updatedAt = Date.now();
    caseData.history.push({ at: Date.now(), action, detail });
    if (caseData.history.length > 500) caseData.history = caseData.history.slice(-500);
  };
  const iocTotal = (i: CaseIocs | undefined): number => i ? i.urls.length + i.ips.length + i.hashes.length + i.emails.length : 0;
  const renderIocs = (): void => {
    iocsEl.replaceChildren();
    const i = caseData.iocs;
    if (!i || iocTotal(i) === 0) {
      iocsEl.append(el('div', 'hx-meta', 'No IOCs yet. Run Analyze all files or a strings recipe.'));
      return;
    }
    const overview = `URLs ${i.urls.length} | IPs ${i.ips.length} | Hashes ${i.hashes.length} | Emails ${i.emails.length}`;
    iocsEl.append(el('div', 'hx-meta', overview));
    const groups: Array<[string, string[]]> = [['URL', i.urls], ['IP', i.ips], ['Hash', i.hashes], ['Email', i.emails]];
    for (const [label, list] of groups) {
      if (!list.length) continue;
      const row = el('div', 'hx-case-ioc-row');
      row.append(el('strong', undefined, `${label}: `), el('span', undefined, list.slice(0, 12).join(', ') + (list.length > 12 ? `, ... (+${list.length - 12})` : '')));
      iocsEl.append(row);
    }
  };
  const render = (): void => {
    nameEl.value = caseData.name;
    notesEl.value = caseData.notes;
    filesEl.replaceChildren();
    caseData.files.forEach((f, i) => {
      const btn = el('button', 'hx-an-row' + (i === selectedFile ? ' active' : ''));
      btn.type = 'button';
      btn.textContent = `${f.name}  (${f.size.toLocaleString('en-US')} B, sha256 ${f.sha256.slice(0, 12)}...)${f.findings?.length ? `  findings ${f.findings.length}` : ''}${f.evidence?.length ? `  evidence ${f.evidence.length}` : ''}`;
      btn.addEventListener('click', () => {
        selectedFile = i;
        fileNotesEl.value = caseData.files[i]?.notes ?? '';
        render();
      });
      filesEl.append(btn);
    });
    if (!caseData.files.length) filesEl.append(el('div', 'hx-meta', 'No files in this case yet. Add the open file or run a recipe.'));
    const sel = caseData.files[selectedFile];
    fileNotesEl.value = sel?.notes ?? '';
    renderIocs();
    historyEl.replaceChildren();
    const h = el('div', 'hx-case-history');
    h.textContent = `History: ${caseData.history.length} event${caseData.history.length === 1 ? '' : 's'}` + (caseData.history.length ? ` | last: ${caseData.history[caseData.history.length - 1]!.action} - ${caseData.history[caseData.history.length - 1]!.detail}` : '');
    historyEl.append(h);
  };
  const refreshSaved = async (): Promise<void> => {
    try {
      const files = await host.listCaseFiles();
      savedCases = files.filter((f) => f.name.toLowerCase().endsWith('.hexcase.json'));
      const keep = loadSel.value;
      loadSel.replaceChildren(el('option', undefined, savedCases.length ? 'Saved cases...' : 'No saved cases'));
      loadSel.options[0]!.value = '';
      for (const f of savedCases) {
        const o = el('option', undefined, `${f.name} (${f.size.toLocaleString('en-US')} B)`);
        o.value = f.path;
        loadSel.append(o);
      }
      if (keep && savedCases.some((f) => f.path === keep)) loadSel.value = keep;
    } catch {
      savedCases = [];
    }
  };

  const currentHash = async (source: ByteSource): Promise<string> => sha256Source(source, 1024 * 1024);

  const newEntryForSource = (name: string, source: ByteSource, sha: string): CaseFileEntry => {
    const existing = caseData.files.find((x) => x.name === name && x.sha256 === sha);
    if (existing) return existing;
    const entry: CaseFileEntry = { name, size: source.length, sha256: sha, findings: [], evidence: [] };
    caseData.files.push(entry);
    return entry;
  };

  const addCurrentToCase = async (quiet = false): Promise<CaseFileEntry | undefined> => {
    const f = host.getFile();
    if (!f) {
      setStatus('Open a file first.', true);
      return undefined;
    }
    setStatus(`Hashing ${f.name}...`);
    const sha = await currentHash(f.source);
    const ctx = host.getContext();
    let ann: CaseAnnotations | undefined;
    try {
      ann = parseAnnotations(localStorage.getItem(annKey(f.name, f.length)));
    } catch {
      ann = undefined;
    }
    const existing = caseData.files.findIndex((x) => x.name === f.name && x.sha256 === sha);
    const old = existing >= 0 ? caseData.files[existing] : undefined;
    const entry: CaseFileEntry = {
      name: f.name,
      size: f.length,
      sha256: sha,
      ...(old?.notes || ctx.notes ? { notes: old?.notes ?? ctx.notes } : {}),
      bookmarks: ctx.bookmarks.map((b) => ({ ...b })),
      templates: ctx.templates.map((t) => ({ ...t })),
      findings: ctx.findings.map((x) => ({ ...x })),
      ...(ann ? { annotations: ann } : {}),
      ...(old?.evidence ? { evidence: old.evidence } : {}),
    };
    if (existing >= 0) {
      caseData.files[existing] = entry;
      selectedFile = existing;
      touch('update-file', `${f.name} (${f.length} B, sha256 ${sha.slice(0, 12)}...)`);
    } else {
      if (caseData.files.length >= 200) {
        setStatus('A case can hold at most 200 files.', true);
        return undefined;
      }
      caseData.files.push(entry);
      selectedFile = caseData.files.length - 1;
      touch('add-file', `${f.name} (${f.length} B, sha256 ${sha.slice(0, 12)}...)`);
    }
    render();
    if (!quiet) setStatus(`Added ${f.name} to case (SHA-256 ${sha.slice(0, 16)}...).`);
    return entry;
  };

  const ensureCurrentEntry = async (): Promise<CaseFileEntry | undefined> => {
    const f = host.getFile();
    if (!f) return undefined;
    const sel = caseData.files[selectedFile];
    if (sel && sel.name === f.name && sel.size === f.length) return sel;
    return await addCurrentToCase(true);
  };

  const refreshRecipeSelect = (keepName?: string): void => {
    const keep = keepName ?? recipeLibSel.value;
    recipeLibSel.replaceChildren(el('option', undefined, library.recipes.length ? 'Saved recipes...' : 'No saved recipes'));
    recipeLibSel.options[0]!.value = '';
    for (const r of library.recipes) {
      const o = el('option', undefined, r.name);
      o.value = r.name;
      recipeLibSel.append(o);
    }
    if (keep && library.recipes.some((r) => r.name === keep)) recipeLibSel.value = keep;
  };
  const loadLibrary = async (): Promise<void> => {
    if (libraryLoaded) return;
    libraryLoaded = true;
    try {
      const text = await host.readTextFile(`/home/user/${RECIPES_FILE}`);
      if (text) {
        const parsed = parseRecipeLibrary(text);
        if (parsed.ok) library = parsed.library;
      }
    } catch {
      /* optional library */
    }
    refreshRecipeSelect();
  };
  const saveLibrary = async (): Promise<boolean> => {
    const res = await host.writeTextFile(RECIPES_FILE, serializeRecipeLibrary(library));
    if (!res.ok) {
      setStatus(`Could not save recipe library: ${res.error ?? 'write failed'}`, true);
      return false;
    }
    return true;
  };

  const downloadText = (name: string, text: string, mime: string): void => {
    const url = URL.createObjectURL(new Blob([text], { type: mime }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.style.display = 'none';
    document.body.append(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
  };
  const downloadBlob = (name: string, blob: Blob): void => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.style.display = 'none';
    document.body.append(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  const loadCustomSignatures = async (): Promise<Signature[] | undefined> => {
    const sigText = await host.readTextFile(`/home/user/${CUSTOM_SIGNATURES_FILE}`);
    if (!sigText) return undefined;
    const p = parseCustomSignatureText(sigText);
    return p.ok ? p.signatures : undefined;
  };

  const runRecipeSteps = async (
    entry: CaseFileEntry,
    source: ByteSource,
    steps: CaseRecipeStep[],
    customSigs: Signature[] | undefined,
    taskName: string,
    cancelled: () => boolean,
  ): Promise<{ lines: string[]; cancelled: boolean }> => {
    const lines: string[] = [];
    if (!entry.evidence) entry.evidence = [];
    for (const step of steps) {
      if (cancelled()) return { lines, cancelled: true };
      const at = Date.now();
      if (step.op === 'hash') {
        const sha = await currentHash(source);
        entry.sha256 = sha;
        const summary = `SHA-256 ${sha}`;
        lines.push(summary);
        entry.evidence.push({ kind: 'hash', at, summary });
      } else if (step.op === 'info') {
        const { inspectBinary } = await import('../../hex/formats');
        const report = await inspectBinary(source);
        const summary = report ? `${report.title}: ${report.sections.length} section(s), ${report.tables.reduce((n, t) => n + t.rows.length, 0)} row(s), ${report.hints?.length ?? 0} hint(s)` : 'No structured format recognised';
        lines.push(summary);
        entry.evidence.push({ kind: 'info', at, summary, ...(report ? { data: { format: report.format, title: report.title, summary: report.summary, hints: report.hints ?? [] } } : {}) });
      } else if (step.op === 'scan') {
        const { scanSignatures } = await import('../../hex/signatures/scan');
        const res = await scanSignatures(source, { ...(customSigs ? { extraSignatures: customSigs } : {}) });
        entry.findings = res.findings.slice(0, 10000);
        const summary = `${res.findings.length} finding(s)${res.truncated ? ' (limit reached)' : ''}`;
        lines.push(summary);
        entry.evidence.push({ kind: 'scan', at, summary, data: { count: res.findings.length, truncated: res.truncated, types: [...new Set(res.findings.map((x) => x.type))].slice(0, 30) } });
      } else if (step.op === 'strings') {
        const { scanStrings } = await import('../../hex/strings');
        const res = await scanStrings(source, { minLength: step.minLength ?? 4, maxStrings: step.max ?? 200 });
        const sample = res.strings.slice(0, 20).map((s) => `${s.offset.toString(16)}: ${s.text.slice(0, 80)}`);
        const summary = `${res.strings.length} string(s)${res.truncated ? ' (limit reached)' : ''}`;
        lines.push(summary);
        entry.evidence.push({ kind: 'strings', at, summary, data: { count: res.strings.length, truncated: res.truncated, sample } });
        const iocs = extractIocs(res.strings.map((s) => s.text), caseData.iocs ?? emptyIocs());
        caseData.iocs = iocs;
      } else if (step.op === 'containers') {
        const { listContainer } = await import('../../hex/containers');
        const listing = await listContainer(source);
        const summary = listing ? `${listing.label}: ${listing.entries.length} entr${listing.entries.length === 1 ? 'y' : 'ies'}` : 'No container recognised';
        lines.push(summary);
        entry.evidence.push({ kind: 'containers', at, summary, ...(listing ? { data: { kind: listing.kind, label: listing.label, entries: listing.entries.slice(0, 100) } } : {}) });
      } else if (step.op === 'report') {
        lines.push(`Case '${caseData.name}' has ${caseData.files.length} file(s) and ${caseData.files.reduce((n, x) => n + (x.evidence?.length ?? 0), 0)} evidence item(s).`);
      }
      if (entry.evidence.length > 200) entry.evidence = entry.evidence.slice(-200);
      touch('recipe', `${step.op} on ${taskName}`);
    }
    return { lines, cancelled: false };
  };

  const recipeTargets = async (target: string): Promise<{ targets: Array<{ entry: CaseFileEntry; source: ByteSource; name: string }>; notes: string[] }> => {
    const notes: string[] = [];
    const targets: Array<{ entry: CaseFileEntry; source: ByteSource; name: string }> = [];
    if (target === 'case') {
      const files = await host.listCaseFiles();
      for (const entry of caseData.files.slice(0, 200)) {
        const found = files.find((f) => f.name === entry.name) ?? files.find((f) => f.path.endsWith('/' + entry.name));
        if (!found) {
          notes.push(`${entry.name}: file is not present in XZvac`);
          continue;
        }
        if (!host.openBinary) {
          notes.push(`${entry.name}: binary file access is unavailable`);
          continue;
        }
        const opened = await host.openBinary(found.path);
        if (!opened.ok) {
          notes.push(`${entry.name}: ${opened.error}`);
          continue;
        }
        targets.push({ entry, source: opened.source, name: entry.name });
      }
      return { targets, notes };
    }
    if (target === 'folder') {
      if (!host.openBinary) throw new Error('Binary file access is unavailable in this host.');
      let folder = recipeFolderEl.value.trim().replace(/\\/g, '/');
      if (folder.startsWith('/home/user/')) folder = folder.slice('/home/user/'.length);
      else if (folder.startsWith('/home/user')) folder = '';
      folder = folder.replace(/^\/+|\/+$/g, '');
      if (folder.includes('..')) throw new Error('The folder path must stay inside /home/user.');
      if (!folder && !recipeFolderEl.value.trim()) throw new Error('Type a folder under /home/user (or leave it as the home folder explicitly).');
      const files = await host.listCaseFiles();
      const matched = files.filter((f) => {
        const rel = f.path.replace(/^\/home\/user\/?/, '');
        return folder ? rel.startsWith(folder + '/') : true;
      }).slice(0, 200);
      if (!matched.length) notes.push(`No files found under /home/user/${folder}`);
      for (const f of matched) {
        const opened = await host.openBinary(f.path);
        if (!opened.ok) {
          notes.push(`${f.name}: ${opened.error}`);
          continue;
        }
        const sha = await currentHash(opened.source);
        const entry = newEntryForSource(f.name, opened.source, sha);
        if (!entry.evidence) entry.evidence = [];
        targets.push({ entry, source: opened.source, name: f.path.replace(/^\/home\/user\/?/, '') });
      }
      return { targets, notes };
    }
    return { targets, notes };
  };

  q('hx-case-new').addEventListener('click', () => {
    caseData = emptyCase(nameEl.value);
    selectedFile = -1;
    lastRecipeReport = undefined;
    recipeExportJsonBtn.disabled = true;
    recipeExportHtmlBtn.disabled = true;
    recipeOut.replaceChildren();
    touch('new-case', caseData.name);
    render();
    setStatus('Started a new case.');
  });
  q('hx-case-save').addEventListener('click', () => void (async () => {
    if (busy) return;
    const name = nameEl.value.trim() || 'Untitled case';
    caseData.name = name;
    caseData.notes = notesEl.value;
    const base = name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').replace(/\.+$/, '').slice(0, 80) || 'case';
    const fileName = base.toLowerCase().endsWith('.hexcase.json') ? base : `${base}.hexcase.json`;
    const sel = selectedFile >= 0 ? caseData.files[selectedFile] : undefined;
    if (sel) sel.notes = fileNotesEl.value;
    let text = serializeHexCase(caseData);
    if (encryptEl.checked) {
      const password = passwordEl.value;
      if (!password) {
        setStatus('Type a password or untick Encrypt case file.', true);
        return;
      }
      try {
        text = await encryptCaseText(text, password);
      } catch (e) {
        setStatus(`Could not encrypt the case: ${(e as Error)?.message ?? String(e)}`, true);
        return;
      }
    }
    touch('save-case', fileName);
    busy = true;
    try {
      const res = await host.writeTextFile(fileName, text);
      if (!res.ok) {
        setStatus(`Could not save case: ${res.error ?? 'write failed'}`, true);
        return;
      }
      setStatus(encryptEl.checked ? `Saved encrypted case ${fileName} to /home/user.` : `Saved case ${fileName} to /home/user.`);
      await refreshSaved();
    } finally {
      busy = false;
      render();
    }
  })());
  const loadCaseText = async (text: string, sourceName: string): Promise<boolean> => {
    if (isEncryptedCaseText(text)) {
      const dec = await decodeIfEncrypted(text, passwordEl.value);
      if (!dec.ok) {
        setStatus(`Case file error: ${dec.error}`, true);
        return false;
      }
      text = dec.text;
    }
    const parsed = parseHexCase(text);
    if (!parsed.ok) {
      setStatus(`Case file error: ${parsed.error}`, true);
      return false;
    }
    caseData = parsed.value;
    selectedFile = caseData.files.length ? 0 : -1;
    render();
    setStatus(`Loaded case '${caseData.name}' (${caseData.files.length} file${caseData.files.length === 1 ? '' : 's'})${sourceName ? ` from ${sourceName}` : ''}.`);
    return true;
  };
  q('hx-case-load-btn').addEventListener('click', () => void (async () => {
    const path = loadSel.value;
    if (!path) {
      setStatus('Choose a saved case first.', true);
      return;
    }
    setStatus('Loading case...');
    const text = await host.readTextFile(path);
    if (text === undefined) {
      setStatus('Could not read that case file.', true);
      return;
    }
    await loadCaseText(text, '');
  })());
  q('hx-case-import').addEventListener('click', () => importInput.click());
  importInput.addEventListener('change', () => {
    const file = importInput.files?.[0];
    importInput.value = '';
    if (!file) return;
    if (file.size > 16 * 1024 * 1024 && !passwordEl.value) {
      setStatus('Case file is too large (limit 16 MB).', true);
      return;
    }
    void file.text().then(async (text) => {
      if (isEncryptedCaseText(text)) {
        const dec = await decodeIfEncrypted(text, passwordEl.value);
        if (!dec.ok) {
          setStatus(`Case file error: ${dec.error}`, true);
          return;
        }
        text = dec.text;
      }
      const parsed = parseHexCase(text);
      if (!parsed.ok) {
        setStatus(`Case file error: ${parsed.error}`, true);
        return;
      }
      caseData = parsed.value;
      selectedFile = caseData.files.length ? 0 : -1;
      render();
      setStatus(`Imported case '${caseData.name}' from ${file.name}.`);
    });
  });
  q('hx-case-add').addEventListener('click', () => void addCurrentToCase(false).catch((e) => setStatus(`Could not add file: ${(e as Error)?.message ?? String(e)}`, true)));
  q('hx-case-analyze-all').addEventListener('click', () => void (async () => {
    if (busy) return;
    if (!caseData.files.length) {
      setStatus('Add at least one file to the case first.', true);
      return;
    }
    if (!host.openBinary) {
      setStatus('Binary file access is unavailable in this host.', true);
      return;
    }
    busy = true;
    lastRecipeReport = undefined;
    recipeExportJsonBtn.disabled = true;
    recipeExportHtmlBtn.disabled = true;
    try {
      const files = await host.listCaseFiles();
      const customSigs = await loadCustomSignatures();
      const iocs = caseData.iocs ?? emptyIocs();
      let scanned = 0;
      let missing = 0;
      let totalFindings = 0;
      for (let i = 0; i < caseData.files.length; i++) {
        const entry = caseData.files[i]!;
        setStatus(`Analyzing ${i + 1}/${caseData.files.length}: ${entry.name}...`);
        const found = files.find((f) => f.name === entry.name) ?? files.find((f) => f.path.endsWith('/' + entry.name));
        if (!found) {
          missing++;
          entry.evidence = entry.evidence ?? [];
          entry.evidence.push({ kind: 'case-scan', at: Date.now(), summary: 'File is listed in the case but missing from XZvac.' });
          continue;
        }
        const opened = await host.openBinary(found.path);
        if (!opened.ok) {
          missing++;
          continue;
        }
        const src = opened.source;
        const sha = await currentHash(src);
        entry.sha256 = sha;
        entry.size = src.length;
        const { scanSignatures } = await import('../../hex/signatures/scan');
        const sigRes = await scanSignatures(src, { ...(customSigs ? { extraSignatures: customSigs } : {}) });
        entry.findings = dedupeFindings(sigRes.findings).slice(0, 10000);
        totalFindings += entry.findings.length;
        const { scanStrings } = await import('../../hex/strings');
        const strRes = await scanStrings(src, { minLength: 4, maxStrings: 2000 });
        extractIocs(strRes.strings.map((s) => s.text), iocs);
        const { listContainer } = await import('../../hex/containers');
        let listing: Awaited<ReturnType<typeof listContainer>>;
        try { listing = await listContainer(src); } catch { listing = undefined; }
        const { inspectBinary } = await import('../../hex/formats');
        let report: Awaited<ReturnType<typeof inspectBinary>>;
        try { report = await inspectBinary(src); } catch { report = undefined; }
        entry.evidence = entry.evidence ?? [];
        const at = Date.now();
        entry.evidence.push({
          kind: 'case-scan',
          at,
          summary: `Case scan: ${entry.findings.length} finding(s), ${strRes.strings.length} string(s)${listing ? `, ${listing.label}` : ''}${report ? `, ${report.title}` : ''}`,
          data: {
            findings: entry.findings.length,
            strings: strRes.strings.length,
            container: listing ? { kind: listing.kind, label: listing.label, entries: listing.entries.length } : null,
            format: report ? { format: report.format, title: report.title, sections: report.sections.length } : null,
            sampleStrings: strRes.strings.slice(0, 10).map((s) => `${s.offset.toString(16)}: ${s.text.slice(0, 80)}`),
          },
        });
        if (entry.evidence.length > 200) entry.evidence = entry.evidence.slice(-200);
        touch('case-scan', `${entry.name}: ${entry.findings.length} findings, ${strRes.strings.length} strings`);
        scanned++;
      }
      caseData.iocs = mergeIocs(caseData.iocs, iocs);
      render();
      setStatus(
        `Case-wide analysis finished: ${scanned} file(s) scanned, ${totalFindings} unique finding(s), ${iocTotal(caseData.iocs)} IOC(s)${missing ? `, ${missing} file(s) missing` : ''}.`,
      );
    } catch (e) {
      setStatus(`Case-wide analysis failed: ${(e as Error)?.message ?? String(e)}`, true);
    } finally {
      busy = false;
      render();
    }
  })());
  q('hx-case-file-notes-save').addEventListener('click', () => {
    const sel = caseData.files[selectedFile];
    if (!sel) {
      setStatus('Select a file in the case first.', true);
      return;
    }
    sel.notes = fileNotesEl.value.slice(0, 20000);
    touch('file-notes', sel.name);
    render();
    setStatus(`Saved notes for ${sel.name}.`);
  });
  q('hx-case-file-remove').addEventListener('click', () => {
    const sel = caseData.files[selectedFile];
    if (!sel) {
      setStatus('Select a file in the case first.', true);
      return;
    }
    const name = sel.name;
    caseData.files.splice(selectedFile, 1);
    selectedFile = caseData.files.length ? Math.min(selectedFile, caseData.files.length - 1) : -1;
    touch('remove-file', name);
    render();
    setStatus(`Removed ${name} from the case.`);
  });
  notesEl.addEventListener('input', () => {
    caseData.notes = notesEl.value;
  });
  nameEl.addEventListener('input', () => {
    caseData.name = nameEl.value.trim() || 'Untitled case';
  });
  q('hx-case-export-html').addEventListener('click', () => {
    caseData.name = nameEl.value.trim() || caseData.name;
    caseData.notes = notesEl.value;
    const base = caseData.name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_') || 'case';
    downloadText(`${base}.report.html`, caseToHtml(caseData), 'text/html');
    setStatus(`Exported ${base}.report.html (${caseData.files.length} file${caseData.files.length === 1 ? '' : 's'}).`);
  });
  q('hx-case-export-md').addEventListener('click', () => {
    caseData.name = nameEl.value.trim() || caseData.name;
    caseData.notes = notesEl.value;
    const base = caseData.name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_') || 'case';
    downloadText(`${base}.report.md`, caseToMarkdown(caseData), 'text/markdown');
    setStatus(`Exported ${base}.report.md.`);
  });

  // ------------------------------------------------------------------ recipe library
  recipeLibSel.addEventListener('change', () => {
    const rec = library.recipes.find((r) => r.name === recipeLibSel.value);
    if (recipeNameEl && rec) {
      recipeNameEl.value = rec.name;
      recipeEl.value = JSON.stringify(rec.steps, null, 2);
      recipeStatus.classList.remove('err');
      recipeStatus.textContent = `Loaded recipe '${rec.name}' (${rec.steps.length} step${rec.steps.length === 1 ? '' : 's'}).`;
    }
  });
  q('hx-case-recipe-save').addEventListener('click', () => void (async () => {
    const name = recipeNameEl.value.trim();
    if (!name || name.length > 60 || /[\u0000-\u001f\u007f]/.test(name)) {
      recipeStatus.textContent = 'Type a recipe name (1-60 printable characters).';
      recipeStatus.classList.add('err');
      return;
    }
    const parsed = parseRecipe(recipeEl.value);
    if (!parsed.ok) {
      recipeStatus.textContent = parsed.error;
      recipeStatus.classList.add('err');
      return;
    }
    const updated: SavedRecipe = { name, steps: parsed.steps };
    const idx = library.recipes.findIndex((r) => r.name.toLowerCase() === name.toLowerCase());
    if (idx >= 0) library.recipes[idx] = updated;
    else {
      if (library.recipes.length >= 100) {
        recipeStatus.textContent = 'Recipe library limit reached (100).';
        recipeStatus.classList.add('err');
        return;
      }
      library.recipes.push(updated);
    }
    if (await saveLibrary()) {
      refreshRecipeSelect(name);
      recipeStatus.textContent = `Saved recipe '${name}' (${parsed.steps.length} step${parsed.steps.length === 1 ? '' : 's'}).`;
      recipeStatus.classList.remove('err');
    }
  })());
  q('hx-case-recipe-delete').addEventListener('click', () => void (async () => {
    const name = recipeLibSel.value || recipeNameEl.value.trim();
    const idx = library.recipes.findIndex((r) => r.name.toLowerCase() === name.toLowerCase());
    if (idx < 0) {
      recipeStatus.textContent = 'Choose a saved recipe first.';
      recipeStatus.classList.add('err');
      return;
    }
    library.recipes.splice(idx, 1);
    if (await saveLibrary()) {
      refreshRecipeSelect('');
      recipeStatus.textContent = `Deleted recipe '${name}'.`;
      recipeStatus.classList.remove('err');
    }
  })());
  q('hx-case-recipe-export').addEventListener('click', () => {
    downloadText(RECIPES_FILE, serializeRecipeLibrary(library), 'application/json');
    recipeStatus.textContent = `Exported ${RECIPES_FILE} (${library.recipes.length} recipe${library.recipes.length === 1 ? '' : 's'}).`;
  });
  q('hx-case-recipes-import').addEventListener('click', () => recipesImportInput.click());
  recipesImportInput.addEventListener('change', () => {
    const file = recipesImportInput.files?.[0];
    recipesImportInput.value = '';
    if (!file) return;
    if (file.size > 512 * 1024) {
      recipeStatus.textContent = 'Recipe library is too large (limit 512 KB).';
      recipeStatus.classList.add('err');
      return;
    }
    void file.text().then(async (text) => {
      const parsed = parseRecipeLibrary(text);
      if (!parsed.ok) {
        recipeStatus.textContent = `Recipe library error: ${parsed.error}`;
        recipeStatus.classList.add('err');
        return;
      }
      const incoming = parsed.library.recipes.slice(0, 100);
      for (const r of incoming) {
        const idx = library.recipes.findIndex((x) => x.name.toLowerCase() === r.name.toLowerCase());
        if (idx >= 0) library.recipes[idx] = r;
        else if (library.recipes.length < 100) library.recipes.push(r);
      }
      if (await saveLibrary()) {
        refreshRecipeSelect();
        recipeStatus.textContent = `Imported ${incoming.length} recipe(s) from ${file.name}.`;
        recipeStatus.classList.remove('err');
      }
    });
  });

  // ------------------------------------------------------------------ recipes run / export
  q('hx-case-recipe-cancel').addEventListener('click', () => {
    if (recipeRunning) {
      recipeCancelled = true;
      recipeStatus.textContent = 'Cancelling after the current step...';
    }
  });
  q('hx-case-recipe-run').addEventListener('click', () => void (async () => {
    if (busy) return;
    recipeStatus.textContent = '';
    recipeStatus.classList.remove('err');
    const parsed = parseRecipe(recipeEl.value);
    if (!parsed.ok) {
      recipeStatus.textContent = parsed.error;
      recipeStatus.classList.add('err');
      return;
    }
    const targetKind = recipeTargetSel.value;
    let targets: Array<{ entry: CaseFileEntry; source: ByteSource; name: string }> = [];
    const notes: string[] = [];
    if (targetKind === 'current') {
      const f = host.getFile();
      if (!f) {
        recipeStatus.textContent = 'Open a file first.';
        recipeStatus.classList.add('err');
        return;
      }
      busy = true;
      try {
        const entry = await ensureCurrentEntry();
        if (entry) targets = [{ entry, source: f.source, name: f.name }];
      } finally {
        busy = false;
      }
    } else {
      busy = true;
      try {
        const res = await recipeTargets(targetKind);
        targets = res.targets;
        notes.push(...res.notes);
      } catch (e) {
        recipeStatus.textContent = (e as Error)?.message ?? String(e);
        recipeStatus.classList.add('err');
        busy = false;
        return;
      } finally {
        busy = false;
      }
      if (!targets.length) {
        recipeStatus.textContent = notes[0] ?? 'No target files were found.';
        recipeStatus.classList.add('err');
        return;
      }
    }
    busy = true;
    recipeRunning = true;
    recipeCancelled = false;
    recipeCancelBtn.hidden = false;
    recipeExportJsonBtn.disabled = true;
    recipeExportHtmlBtn.disabled = true;
    recipeOut.replaceChildren();
    const overallLines: string[] = [...notes];
    const report: RecipeRunReport = {
      format: 'xzvac-hex-recipe-report',
      version: 1,
      recipe: { name: recipeNameEl.value.trim() || 'inline recipe', steps: parsed.steps },
      target: targetKind,
      generatedAt: new Date().toISOString(),
      files: [],
      cancelled: false,
    };
    try {
      const customSigs = await loadCustomSignatures();
      let cancelled = false;
      for (let i = 0; i < targets.length; i++) {
        if (recipeCancelled) {
          cancelled = true;
          break;
        }
        const t = targets[i]!;
        recipeStatus.textContent = `Running ${i + 1}/${targets.length}: ${t.name}...`;
        const res = await runRecipeSteps(t.entry, t.source, parsed.steps, customSigs, t.name, () => recipeCancelled);
        report.files.push({ name: t.name, sha256: t.entry.sha256, lines: res.lines });
        if (targets.length > 1) overallLines.push(`== ${t.name} ==`, ...res.lines);
        else overallLines.push(...res.lines);
        if (res.cancelled) {
          cancelled = true;
          break;
        }
      }
      report.cancelled = cancelled;
      lastRecipeReport = report;
      recipeExportJsonBtn.disabled = false;
      recipeExportHtmlBtn.disabled = false;
      render();
      recipeOut.textContent = overallLines.join('\n') || '(no output)';
      if (targets.length === 1 && targetKind === 'current') {
        recipeStatus.textContent = `Recipe finished (${parsed.steps.length} step${parsed.steps.length === 1 ? '' : 's'}).`;
        setStatus(`Recipe finished on ${targets[0]!.name}; evidence saved in the case.`);
      } else {
        recipeStatus.textContent = `Recipe ${cancelled ? 'cancelled' : 'finished'} on ${report.files.length} file${report.files.length === 1 ? '' : 's'} (${parsed.steps.length} step${parsed.steps.length === 1 ? '' : 's'}).`;
        setStatus(`Recipe ${cancelled ? 'cancelled' : 'finished'} on ${report.files.length} file${report.files.length === 1 ? '' : 's'}; evidence saved in the case.`);
      }
      if (recipeStatus.textContent.includes('cancelled')) recipeStatus.classList.remove('err');
    } catch (e) {
      recipeStatus.textContent = `Recipe failed: ${(e as Error)?.message ?? String(e)}`;
      recipeStatus.classList.add('err');
    } finally {
      busy = false;
      recipeRunning = false;
      recipeCancelBtn.hidden = true;
      render();
    }
  })());
  recipeExportJsonBtn.addEventListener('click', () => {
    const r = lastRecipeReport;
    if (!r) return;
    const base = (r.recipe.name || 'recipe').replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 50) || 'recipe';
    downloadText(`${base}.recipe-report.json`, JSON.stringify(r, null, 2) + '\n', 'application/json');
    recipeStatus.textContent = `Exported ${base}.recipe-report.json.`;
  });
  recipeExportHtmlBtn.addEventListener('click', () => {
    const r = lastRecipeReport;
    if (!r) return;
    const base = (r.recipe.name || 'recipe').replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 50) || 'recipe';
    downloadBlob(`${base}.recipe-report.html`, new Blob([recipeReportHtml(r)], { type: 'text/html' }));
    recipeStatus.textContent = `Exported ${base}.recipe-report.html.`;
  });

  return {
    onShow() {
      const f = host.getFile();
      if (f && !nameEl.value.trim()) nameEl.value = caseData.name;
      render();
      void refreshSaved();
      void loadLibrary();
    },
    onFileChanged() {
      seq++;
      /* the case persists across file changes */
    },
    shutdown() {
      seq++;
      recipeCancelled = true;
    },
  };
}
