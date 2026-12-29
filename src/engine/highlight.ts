import type { Span } from './types';

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHTML = (s: string): string => s.replace(/[&<>"']/g, (c) => ESC[c]!);

const LEX =
  /(\/\/.*$)|("(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*'?|`(?:\\.|[^`\\])*`?)|\b(const|let|var|function|return|if|else|for|while|class|import|export|from|async|await|def|new|try|catch|throw)\b|\b(\d+(?:\.\d+)?)\b/g;
const CLASS = ['xz-com', 'xz-str', 'xz-kw', 'xz-num'];

/**
 * The only function allowed to produce HTML from user text. It lexes the RAW line,
 * then escapes each piece, so digits inside &#39; or "class" inside <mark> are
 * never touched.
 */
export function highlight(line: string, spans: Span[] | undefined, mark: 'xz-tok-add' | 'xz-tok-del'): string {
  const colors: Array<[number, number, string]> = [];
  for (const m of line.matchAll(LEX)) {
    const groups = m.slice(1);
    const gi = groups.findIndex((g) => g !== undefined);
    if (gi < 0) continue;
    const start = m.index ?? 0;
    colors.push([start, start + m[0].length, CLASS[gi]!]);
  }
  const changed: Array<[number, number]> = [];
  let pos = 0;
  for (const s of spans ?? []) {
    if (s.changed) changed.push([pos, pos + s.text.length]);
    pos += s.text.length;
  }
  const cuts = [...new Set([0, line.length, ...colors.flatMap((c) => [c[0], c[1]]), ...changed.flat()])].sort((x, y) => x - y);

  let out = '';
  let open = false;
  let ci = 0;
  let mi = 0;
  for (let i = 0; i + 1 < cuts.length; i++) {
    const from = cuts[i]!;
    const to = cuts[i + 1]!;
    while (colors[ci] && colors[ci]![1] <= from) ci++;
    while (changed[mi] && changed[mi]![1] <= from) mi++;
    const inMark = !!changed[mi] && changed[mi]![0] <= from;
    if (inMark !== open) {
      out += inMark ? `<mark class="${mark}">` : '</mark>';
      open = inMark;
    }
    const color = colors[ci] && colors[ci]![0] <= from ? colors[ci]![2] : '';
    const piece = escapeHTML(line.slice(from, to));
    out += color ? `<span class="${color}">${piece}</span>` : piece;
  }
  return open ? out + '</mark>' : out;
}
