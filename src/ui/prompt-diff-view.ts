/** Diff viewer for the Context Prompt Builder: highlighted rows, collapsed runs, virtualised when huge. */
import type { FileReport, Hunk, Op } from '../engine/types';
import { highlight, escapeHTML } from '../engine/highlight';

const ROW_H = 19;
const COLLAPSE_OVER = 24;
const VIRTUAL_OVER = 2500;
let renderToken = 0;

type Desc =
  | { kind: 'hunk'; index: number; hunk: Hunk; excluded: boolean }
  | { kind: 'op'; op: Op }
  | { kind: 'collapse'; count: number; key: string };

export interface DiffViewHandle {
  gotoHunk(index: number): void;
  hunkCount: number;
}

function hunkHeaderText(index: number, h: Hunk, excluded: boolean): string {
  const scope = h.scopes.length ? ` ${escapeHTML(h.scopes.join(', '))}` : '';
  const out = excluded ? ' <span class="xz-out">[left out of prompt]</span>' : '';
  return `@@ -${h.oldStart},${h.oldCount} +${h.newStart},${h.newCount} @@${scope}${out}`;
}

function opRowHTML(op: Op): string {
  const cls = op.type === 'insert' ? 'ins' : op.type === 'delete' ? 'del' : 'eq';
  const sign = op.type === 'insert' ? '+' : op.type === 'delete' ? '-' : ' ';
  const label = op.type === 'insert' ? 'added line' : op.type === 'delete' ? 'removed line' : 'context line';
  const mark = op.type === 'delete' ? 'xz-tok-del' : 'xz-tok-add';
  const code = highlight(op.text, op.spans, mark);
  return (
    `<div class="xz-row ${cls}" role="row" aria-label="${label}"><span class="xz-gutter">${op.oldLine ?? ''}</span>` +
    `<span class="xz-gutter">${op.newLine ?? ''}</span><span class="xz-sign">${sign}</span><code>${code}</code></div>`
  );
}

function hunkHTML(d: Extract<Desc, { kind: 'hunk' }>, canRevert: boolean): string {
  const btn = canRevert
    ? `<button type="button" class="xz-revert" data-revert="${d.index}" title="Revert this hunk in the saved file">Revert hunk</button>`
    : '';
  return `<div class="xz-hunk${d.excluded ? ' xz-hunk-out' : ''}" data-hunk="${d.index}" role="row" aria-label="hunk header">${hunkHeaderText(d.index, d.hunk, d.excluded)}${btn}</div>`;
}

function collapseHTML(d: Extract<Desc, { kind: 'collapse' }>): string {
  return `<button type="button" class="xz-collapse" data-key="${escapeHTML(d.key)}">â†• show ${d.count} unchanged lines</button>`;
}

/**
 * Render one file report into `host` (a scroll container). Excluded hunks are shown
 * dimmed with a label. Large diffs are windowed; everything is plain DOM (no script).
 */
export function renderDiffView(
  host: HTMLElement,
  report: FileReport,
  opts: {
    excluded?: ReadonlySet<number>;
    expanded?: ReadonlySet<string>;
    onToggle?: (key: string) => void;
    onRevert?: (hunkIndex: number) => void;
  } = {},
): DiffViewHandle {
  const excluded = opts.excluded ?? new Set<number>();
  const expanded = opts.expanded ?? new Set<string>();
  const onToggle = opts.onToggle ?? (() => undefined);
  const onRevert = opts.onRevert;
  const canRevert = !!onRevert;
  const descs: Desc[] = [];
  report.hunks.forEach((hunk, index) => {
    descs.push({ kind: 'hunk', index, hunk, excluded: excluded.has(index) });
    let i = 0;
    let run = 0;
    const flushEqual = (): void => {
      if (run > COLLAPSE_OVER) {
        const key = `${index}:${i - run}`;
        if (!expanded.has(key)) {
          descs.push({ kind: 'collapse', count: run, key });
          run = 0;
          return;
        }
      }
      run = 0;
    };
    for (i = 0; i < hunk.ops.length; i++) {
      const op = hunk.ops[i]!;
      if (op.type === 'equal') {
        run++;
        // Decide when the run ends; if it stays short, emit the rows lazily.
        const next = hunk.ops[i + 1];
        if (!next || next.type !== 'equal') {
          if (run > COLLAPSE_OVER) {
            const key = `${index}:${i - run + 1}`;
            if (!expanded.has(key)) {
              descs.push({ kind: 'collapse', count: run, key });
              run = 0;
              continue;
            }
          }
          for (let k = i - run + 1; k <= i; k++) descs.push({ kind: 'op', op: hunk.ops[k]! });
          run = 0;
        }
        continue;
      }
      run = 0;
      descs.push({ kind: 'op', op });
    }
  });

  host.onclick = (e) => {
    const rev = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('.xz-revert');
    if (rev && onRevert) {
      const idx = Number(rev.dataset.revert);
      if (Number.isInteger(idx)) onRevert(idx);
      return;
    }
    const btn = (e.target as HTMLElement | null)?.closest<HTMLElement>('.xz-collapse');
    if (btn?.dataset.key) onToggle(btn.dataset.key);
  };

  const token = ++renderToken;
  if (descs.length <= VIRTUAL_OVER) {
    let html = '';
    for (const d of descs) {
      if (d.kind === 'hunk') html += hunkHTML(d, canRevert);
      else if (d.kind === 'op') html += opRowHTML(d.op);
      else html += collapseHTML(d);
    }
    host.onscroll = null;
    host.classList.remove('xz-virtual');
    host.innerHTML = html;
  } else {
    const my = token;
    host.classList.add('xz-virtual');
    host.innerHTML = '<div class="xz-vp-inner"><div class="xz-vp-window"></div></div>';
    const inner = host.firstElementChild as HTMLElement;
    const win = inner.firstElementChild as HTMLElement;
    inner.style.height = `${descs.length * ROW_H}px`;
    const draw = (): void => {
      if (my !== token) return;
      const top = host.scrollTop;
      const start = Math.max(0, Math.floor(top / ROW_H) - 12);
      const end = Math.min(descs.length, start + Math.ceil((host.clientHeight || 400) / ROW_H) + 24);
      let html = '';
      for (let i = start; i < end; i++) {
        const d = descs[i]!;
        if (d.kind === 'hunk') html += hunkHTML(d, canRevert);
        else if (d.kind === 'op') html += opRowHTML(d.op);
        else html += collapseHTML(d);
      }
      win.style.transform = `translateY(${start * ROW_H}px)`;
      win.innerHTML = html;
    };
    let raf = 0;
    host.onscroll = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        draw();
      });
    };
    draw();
  }

  return {
    hunkCount: report.hunks.length,
    gotoHunk(index: number): void {
      const clamped = Math.max(0, Math.min(report.hunks.length - 1, index));
      const pos = descs.findIndex((d) => d.kind === 'hunk' && d.index === clamped);
      const row = Math.max(0, pos);
      host.scrollTop = Math.max(0, row * ROW_H - ROW_H * 2);
      host.querySelectorAll('.xz-hunk-cur').forEach((el) => el.classList.remove('xz-hunk-cur'));
      const el = host.querySelector<HTMLElement>(`.xz-hunk[data-hunk="${clamped}"]`);
      if (el) {
        el.classList.add('xz-hunk-cur');
        if (descs.length <= VIRTUAL_OVER) el.scrollIntoView({ block: 'nearest' });
      }
    },
  };
}

function bindRevert(host: HTMLElement, onRevert?: (hunkIndex: number) => void): void {
  host.onclick = (e) => {
    const rev = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('.xz-revert');
    if (!rev || !onRevert) return;
    const idx = Number(rev.dataset.revert);
    if (Number.isInteger(idx)) onRevert(idx);
  };
}

function hunkBarHTML(index: number, h: Hunk, excluded: boolean, canRevert: boolean): string {
  const btn = canRevert ? `<button type="button" class="xz-revert" data-revert="${index}" title="Revert this hunk in the saved file">Revert hunk</button>` : '';
  return `<div class="xz-hunk${excluded ? ' xz-hunk-out' : ''}" data-hunk="${index}" role="row" aria-label="hunk header">${hunkHeaderText(index, h, excluded)}${btn}</div>`;
}

/** Side-by-side old/new view for one file report. */
export function renderSideBySide(
  host: HTMLElement,
  report: FileReport,
  opts: { excluded?: ReadonlySet<number>; onRevert?: (hunkIndex: number) => void } = {},
): DiffViewHandle {
  const excluded = opts.excluded ?? new Set<number>();
  const canRevert = !!opts.onRevert;
  bindRevert(host, opts.onRevert);
  host.onscroll = null;
  host.classList.remove('xz-virtual');
  let html = '<table class="xz-sbs-table" role="grid" aria-label="Side-by-side diff"><colgroup><col class="xz-sbs-num"><col><col class="xz-sbs-num"><col></colgroup><thead><tr><th>Old</th><th>Old file</th><th>New</th><th>New file</th></tr></thead><tbody>';
  report.hunks.forEach((h, index) => {
    html += `<tr class="xz-sbs-hunkrow"><td colspan="4">${hunkBarHTML(index, h, excluded.has(index), canRevert)}</td></tr>`;
    let dels: Op[] = [];
    let ins: Op[] = [];
    const flush = (): void => {
      const n = Math.max(dels.length, ins.length);
      for (let i = 0; i < n; i++) {
        const d = dels[i];
        const a = ins[i];
        const left = d
          ? `<td class="xz-sbs-num xz-sbs-del">${d.oldLine ?? ''}</td><td class="xz-sbs-del-line"><span class="xz-sbs-sign">-</span><code>${highlight(d.text, d.spans, 'xz-tok-del')}</code></td>`
          : '<td class="xz-sbs-num xz-sbs-empty"></td><td class="xz-sbs-empty"></td>';
        const right = a
          ? `<td class="xz-sbs-num xz-sbs-ins">${a.newLine ?? ''}</td><td class="xz-sbs-ins-line"><span class="xz-sbs-sign">+</span><code>${highlight(a.text, a.spans, 'xz-tok-add')}</code></td>`
          : '<td class="xz-sbs-num xz-sbs-empty"></td><td class="xz-sbs-empty"></td>';
        html += `<tr class="xz-sbs-row">${left}${right}</tr>`;
      }
      dels = [];
      ins = [];
    };
    for (const op of h.ops) {
      if (op.type === 'delete') dels.push(op);
      else if (op.type === 'insert') ins.push(op);
      else {
        flush();
        html += `<tr class="xz-sbs-row xz-sbs-eq"><td class="xz-sbs-num">${op.oldLine ?? ''}</td><td class="xz-sbs-eq-line"><span class="xz-sbs-sign"> </span><code>${highlight(op.text, op.spans, 'xz-tok-add')}</code></td><td class="xz-sbs-num">${op.newLine ?? ''}</td><td class="xz-sbs-eq-line"><span class="xz-sbs-sign"> </span><code>${highlight(op.text, op.spans, 'xz-tok-add')}</code></td></tr>`;
      }
    }
    flush();
  });
  if (!report.hunks.length) html += '<tr><td colspan="4" class="xz-empty">No line changes.</td></tr>';
  html += '</tbody></table>';
  host.innerHTML = html;
  return {
    hunkCount: report.hunks.length,
    gotoHunk(index: number): void {
      const clamped = Math.max(0, Math.min(report.hunks.length - 1, index));
      host.querySelectorAll('.xz-hunk-cur').forEach((el) => el.classList.remove('xz-hunk-cur'));
      const row = host.querySelector<HTMLElement>(`.xz-sbs-hunkrow [data-hunk="${clamped}"]`);
      if (row) {
        row.classList.add('xz-hunk-cur');
        row.scrollIntoView({ block: 'nearest' });
      }
    },
  };
}

/** Word-level focused view: only changed lines, with changed tokens marked. */
export function renderWordDiff(
  host: HTMLElement,
  report: FileReport,
  opts: { excluded?: ReadonlySet<number>; onRevert?: (hunkIndex: number) => void } = {},
): DiffViewHandle {
  const excluded = opts.excluded ?? new Set<number>();
  const canRevert = !!opts.onRevert;
  bindRevert(host, opts.onRevert);
  host.onscroll = null;
  host.classList.remove('xz-virtual');
  let html = '';
  report.hunks.forEach((h, index) => {
    html += hunkBarHTML(index, h, excluded.has(index), canRevert);
    let shown = 0;
    for (const op of h.ops) {
      if (op.type === 'equal') continue;
      const cls = op.type === 'insert' ? 'ins' : 'del';
      const sign = op.type === 'insert' ? '+' : '-';
      const lineNo = op.type === 'insert' ? op.newLine : op.oldLine;
      html += `<div class="xz-wd-row xz-wd-${cls}" role="row" aria-label="${cls === 'ins' ? 'added words' : 'removed words'}"><span class="xz-wd-gutter">${lineNo ?? ''}</span><span class="xz-wd-sign">${sign}</span><code>${highlight(op.text, op.spans, cls === 'ins' ? 'xz-tok-add' : 'xz-tok-del')}</code></div>`;
      shown++;
    }
    if (!shown) html += '<div class="xz-empty">No changed lines in this hunk.</div>';
  });
  if (!report.hunks.length) html = '<div class="xz-empty">No line changes.</div>';
  host.innerHTML = html;
  return {
    hunkCount: report.hunks.length,
    gotoHunk(index: number): void {
      const clamped = Math.max(0, Math.min(report.hunks.length - 1, index));
      host.querySelectorAll('.xz-hunk-cur').forEach((el) => el.classList.remove('xz-hunk-cur'));
      const el = host.querySelector<HTMLElement>(`.xz-hunk[data-hunk="${clamped}"]`);
      if (el) {
        el.classList.add('xz-hunk-cur');
        el.scrollIntoView({ block: 'nearest' });
      }
    },
  };
}
