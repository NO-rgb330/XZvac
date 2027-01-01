/** Case workspace, report export and allowlisted analysis recipes (lazy Tools page). */
import type { ByteSource } from '../../hex/source';
import type { Bookmark } from '../../hex/bookmarks';
import type { Finding } from '../../hex/signatures/types';
import type { StructureTemplate } from '../../hex/templates';
import {
  caseToHtml,
  caseToMarkdown,
  emptyCase,
  parseHexCase,
  parseRecipe,
  serializeHexCase,
  type CaseAnnotations,
  type CaseFileEntry,
  type HexCase,
} from '../../hex/casefile';
import { parseCustomSignatureText, CUSTOM_SIGNATURES_FILE } from '../../hex/signatures/custom';
import { sha256Source } from '../../hex/session';

export interface CaseHost {
  root: HTMLElement;
  getFile(): { name: string; length: number; source: ByteSource } | undefined;
  getContext(): { notes: string; bookmarks: Bookmark[]; templates: StructureTemplate[]; findings: Finding[] };
  listCaseFiles(): Promise<Array<{ path: string; name: string; size: number }>>;
  readTextFile(path: string): Promise<string | undefined>;
  writeTextFile(path: string, text: string): Promise<{ ok: boolean; error?: string }>;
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
    <button id="hx-case-add" class="hx-btn hx-primary" type="button">Add current file</button>
    <button id="hx-case-export-html" class="hx-btn" type="button">Export HTML report</button>
    <button id="hx-case-export-md" class="hx-btn" type="button">Export Markdown</button>
    <span id="hx-case-status" class="hx-meta hx-tools-status" role="status"></span>
  </div>
  <div class="hx-case-grid">
    <section class="hx-case-box">
      <div class="hx-tools-sec">Case notes</div>
      <textarea id="hx-case-notes" class="hx-tools-text" rows="4" spellcheck="false" placeholder="Case summary, hypotheses, IOCs, next steps..."></textarea>
      <div class="hx-tools-sec">Files</div>
      <div id="hx-case-files" class="hx-an-list"></div>
      <label class="hx-field" for="hx-case-file-notes">Selected file notes</label>
      <textarea id="hx-case-file-notes" class="hx-tools-text" rows="3" spellcheck="false" placeholder="Notes for the selected file"></textarea>
      <div class="hx-tools-row"><button id="hx-case-file-notes-save" class="hx-btn" type="button">Save file notes</button><button id="hx-case-file-remove" class="hx-btn" type="button">Remove selected</button></div>
    </section>
    <section class="hx-case-box">
      <div class="hx-tools-sec">Allowlisted recipe</div>
      <p class="hx-meta">Strict JSON steps; no expressions or code. Ops: hash, info, scan, strings (minLength/max), containers, report. Runs on the current file and adds the file to the case if needed.</p>
      <textarea id="hx-case-recipe" class="hx-tools-text" rows="7" spellcheck="false">[
  {"op": "hash"},
  {"op": "info"},
  {"op": "scan"},
  {"op": "strings", "minLength": 4, "max": 100},
  {"op": "containers"}
]</textarea>
      <div class="hx-tools-row"><button id="hx-case-recipe-run" class="hx-btn hx-primary" type="button">Run recipe on current file</button><span id="hx-case-recipe-status" class="hx-meta" role="status"></span></div>
      <div id="hx-case-recipe-out" class="hx-meta"></div>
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

export function createCasePage(host: CaseHost): HexCasePage {
  let seq = 0;
  let busy = false;
  let caseData: HexCase = emptyCase('Untitled case');
  let selectedFile = -1;
  let savedCases: Array<{ path: string; name: string; size: number }> = [];
  host.root.innerHTML = HTML;
  const q = <T extends HTMLElement>(id: string): T => host.root.querySelector('#' + id) as T;
  const nameEl = q<HTMLInputElement>('hx-case-name');
  const notesEl = q<HTMLTextAreaElement>('hx-case-notes');
  const filesEl = q('hx-case-files');
  const fileNotesEl = q<HTMLTextAreaElement>('hx-case-file-notes');
  const statusEl = q('hx-case-status');
  const loadSel = q<HTMLSelectElement>('hx-case-load');
  const recipeEl = q<HTMLTextAreaElement>('hx-case-recipe');
  const recipeStatus = q('hx-case-recipe-status');
  const recipeOut = q('hx-case-recipe-out');
  const historyEl = q('hx-case-history');
  const importInput = q<HTMLInputElement>('hx-case-import-file');

  const setStatus = (text: string, err = false): void => {
    statusEl.textContent = text;
    statusEl.classList.toggle('err', err);
  };
  const touch = (action: string, detail: string): void => {
    caseData.updatedAt = Date.now();
    caseData.history.push({ at: Date.now(), action, detail });
    if (caseData.history.length > 500) caseData.history = caseData.history.slice(-500);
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

  q('hx-case-new').addEventListener('click', () => {
    caseData = emptyCase(nameEl.value);
    selectedFile = -1;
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
    touch('save-case', fileName);
    busy = true;
    try {
      const res = await host.writeTextFile(fileName, serializeHexCase(caseData));
      if (!res.ok) {
        setStatus(`Could not save case: ${res.error ?? 'write failed'}`, true);
        return;
      }
      setStatus(`Saved case ${fileName} to /home/user.`);
      await refreshSaved();
    } finally {
      busy = false;
      render();
    }
  })());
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
    const parsed = parseHexCase(text);
    if (!parsed.ok) {
      setStatus(`Case file error: ${parsed.error}`, true);
      return;
    }
    caseData = parsed.value;
    selectedFile = caseData.files.length ? 0 : -1;
    render();
    setStatus(`Loaded case '${caseData.name}' (${caseData.files.length} file${caseData.files.length === 1 ? '' : 's'}).`);
  })());
  q('hx-case-import').addEventListener('click', () => importInput.click());
  importInput.addEventListener('change', () => {
    const file = importInput.files?.[0];
    importInput.value = '';
    if (!file) return;
    if (file.size > 16 * 1024 * 1024) {
      setStatus('Case file is too large (limit 16 MB).', true);
      return;
    }
    void file.text().then((text) => {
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
    const f = host.getFile();
    if (!f) {
      recipeStatus.textContent = 'Open a file first.';
      recipeStatus.classList.add('err');
      return;
    }
    busy = true;
    recipeOut.replaceChildren();
    const lines: string[] = [];
    try {
      const entry = await ensureCurrentEntry();
      if (!entry) return;
      if (!entry.evidence) entry.evidence = [];
      let customSigs: import('../../hex/signatures/types').Signature[] | undefined;
      const sigText = await host.readTextFile(`/home/user/${CUSTOM_SIGNATURES_FILE}`);
      if (sigText) {
        const p = parseCustomSignatureText(sigText);
        if (p.ok) customSigs = p.signatures;
      }
      for (const step of parsed.steps) {
        recipeStatus.textContent = `Running ${step.op}...`;
        const at = Date.now();
        if (step.op === 'hash') {
          const sha = await currentHash(f.source);
          entry.sha256 = sha;
          const summary = `SHA-256 ${sha}`;
          lines.push(summary);
          entry.evidence?.push({ kind: 'hash', at, summary });
        } else if (step.op === 'info') {
          const { inspectBinary } = await import('../../hex/formats');
          const report = await inspectBinary(f.source);
          const summary = report ? `${report.title}: ${report.sections.length} section(s), ${report.tables.reduce((n, t) => n + t.rows.length, 0)} row(s), ${report.hints?.length ?? 0} hint(s)` : 'No structured format recognised';
          lines.push(summary);
          entry.evidence?.push({ kind: 'info', at, summary, ...(report ? { data: { format: report.format, title: report.title, summary: report.summary, hints: report.hints ?? [] } } : {}) });
        } else if (step.op === 'scan') {
          const { scanSignatures } = await import('../../hex/signatures/scan');
          const res = await scanSignatures(f.source, { ...(customSigs ? { extraSignatures: customSigs } : {}) });
          entry.findings = res.findings.slice(0, 10000);
          const summary = `${res.findings.length} finding(s)${res.truncated ? ' (limit reached)' : ''}`;
          lines.push(summary);
          entry.evidence?.push({ kind: 'scan', at, summary, data: { count: res.findings.length, truncated: res.truncated, types: [...new Set(res.findings.map((x) => x.type))].slice(0, 30) } });
        } else if (step.op === 'strings') {
          const { scanStrings } = await import('../../hex/strings');
          const res = await scanStrings(f.source, { minLength: step.minLength ?? 4, maxStrings: step.max ?? 200 });
          const sample = res.strings.slice(0, 20).map((s) => `${s.offset.toString(16)}: ${s.text.slice(0, 80)}`);
          const summary = `${res.strings.length} string(s)${res.truncated ? ' (limit reached)' : ''}`;
          lines.push(summary);
          entry.evidence?.push({ kind: 'strings', at, summary, data: { count: res.strings.length, truncated: res.truncated, sample } });
        } else if (step.op === 'containers') {
          const { listContainer } = await import('../../hex/containers');
          const listing = await listContainer(f.source);
          const summary = listing ? `${listing.label}: ${listing.entries.length} entr${listing.entries.length === 1 ? 'y' : 'ies'}` : 'No container recognised';
          lines.push(summary);
          entry.evidence?.push({ kind: 'containers', at, summary, ...(listing ? { data: { kind: listing.kind, label: listing.label, entries: listing.entries.slice(0, 100) } } : {}) });
        } else if (step.op === 'report') {
          lines.push(`Case '${caseData.name}' has ${caseData.files.length} file(s) and ${caseData.files.reduce((n, x) => n + (x.evidence?.length ?? 0), 0)} evidence item(s).`);
        }
        if ((entry.evidence?.length ?? 0) > 200) entry.evidence = entry.evidence!.slice(-200);
        touch('recipe', `${step.op} on ${f.name}`);
      }
      render();
      recipeOut.textContent = lines.join('\n');
      recipeStatus.textContent = `Recipe finished (${parsed.steps.length} step${parsed.steps.length === 1 ? '' : 's'}).`;
      setStatus(`Recipe finished on ${f.name}; evidence saved in the case.`);
    } catch (e) {
      recipeStatus.textContent = `Recipe failed: ${(e as Error)?.message ?? String(e)}`;
      recipeStatus.classList.add('err');
    } finally {
      busy = false;
      render();
    }
  })());

  const appendEvidence = (entry: CaseFileEntry | undefined, kind: string, at: number, summary: string, data?: unknown): void => {
    if (!entry) return;
    if (!entry.evidence) entry.evidence = [];
    entry.evidence.push({ kind, at, summary, ...(data !== undefined ? { data } : {}) });
    if (entry.evidence.length > 200) entry.evidence = entry.evidence.slice(-200);
  };
  void appendEvidence;

  return {
    onShow() {
      const f = host.getFile();
      if (f && !nameEl.value.trim()) nameEl.value = caseData.name;
      render();
      void refreshSaved();
    },
    onFileChanged() {
      seq++;
      /* the case persists across file changes */
    },
    shutdown() {
      seq++;
    },
  };
}
