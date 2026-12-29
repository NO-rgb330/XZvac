/** Reading text for a diff: unify line endings but remember what was there. */

export interface Text {
  lines: string[];
  eol: 'lf' | 'crlf' | 'cr' | 'mixed' | 'none';
  bom: boolean;
  finalNewline: boolean;
}

export function readText(raw: string): Text {
  const bom = raw.charCodeAt(0) === 0xfeff;
  const body = bom ? raw.slice(1) : raw;
  const crlf = (body.match(/\r\n/g) ?? []).length;
  const cr = (body.match(/\r(?!\n)/g) ?? []).length;
  const lf = (body.match(/(?<!\r)\n/g) ?? []).length;
  const kinds = [crlf, cr, lf].filter((n) => n > 0).length;
  const eol: Text['eol'] = kinds > 1 ? 'mixed' : crlf ? 'crlf' : cr ? 'cr' : lf ? 'lf' : 'none';
  const unified = body.replace(/\r\n?/g, '\n');
  const finalNewline = unified.endsWith('\n');
  const lines = unified === '' ? [] : unified.split('\n');
  if (finalNewline) lines.pop();
  return { lines, eol, bom, finalNewline };
}

/** Differences that a line diff cannot show. Report these; never call them "renamed". */
export function invisibleChanges(a: Text, b: Text): string[] {
  const out: string[] = [];
  if (a.eol !== b.eol && a.eol !== 'none' && b.eol !== 'none') out.push(`line endings ${a.eol} -> ${b.eol}`);
  if (a.bom !== b.bom) out.push(b.bom ? 'byte order mark added' : 'byte order mark removed');
  if (a.lines.length && b.lines.length && a.finalNewline !== b.finalNewline) {
    out.push(b.finalNewline ? 'final newline added' : 'final newline removed');
  }
  return out;
}
