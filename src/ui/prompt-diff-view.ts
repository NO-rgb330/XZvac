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
