/** Word-level text analysis: tokenisation, LCS diff, identifier rename hints and prose deltas. */
import type { TokenEditStats, WordChange } from './model';

export type WordKind = 'word' | 'number' | 'space' | 'newline' | 'punct';

export interface WordToken {
  text: string;
  kind: WordKind;
  line: number;
  index: number;
}

const WORD_RE = /[A-Za-z_$][A-Za-z0-9_$]*|\d+(?:\.\d+)?|\s+|[^\sA-Za-z0-9_$]/g;

export function tokenizeWords(text: string, maxTokens = 120_000): WordToken[] {
  const out: WordToken[] = [];
  let line = 1;
  let index = 0;
  for (const m of text.matchAll(WORD_RE)) {
    if (out.length >= maxTokens) break;
    const raw = m[0];
    let kind: WordKind;
    if (raw === '\n') kind = 'newline';
    else if (/^\s+$/.test(raw)) kind = 'space';
    else if (/^\d/.test(raw)) kind = 'number';
    else if (/^[A-Za-z_$]/.test(raw)) kind = 'word';
    else kind = 'punct';
    out.push({ text: raw, kind, line, index: index++ });
    if (raw === '\n') line++;
  }
  return out;
}

export function wordTokensOnly(text: string): string[] {
  return tokenizeWords(text).filter((t) => t.kind === 'word' || t.kind === 'number').map((t) => t.text);
}

/** Myers-style LCS over sequences with a bounded search so huge files stay fast. */
function lcsMatches<T>(a: readonly T[], b: readonly T[], equals: (x: T, y: T) => boolean, maxCells = 2_000_000): Array<[number, number]> | null {
  const n = a.length;
  const m = b.length;
  if (!n || !m) return [];
  if (n * m > maxCells) return null;
  const dp: Uint32Array[] = [];
  for (let i = 0; i <= n; i++) dp.push(new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i]![j] = equals(a[i]!, b[j]!) ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const out: Array<[number, number]> = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (equals(a[i]!, b[j]!)) {
      out.push([i, j]);
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) i++;
    else j++;
  }
  return out;
}

function trimCommon(oldText: string, newText: string): { oldMid: string; newMid: string; prefix: string; suffix: string } {
  let start = 0;
  const maxStart = Math.min(oldText.length, newText.length);
  while (start < maxStart && oldText.charCodeAt(start) === newText.charCodeAt(start)) start++;
  let oldEnd = oldText.length;
  let newEnd = newText.length;
  while (oldEnd > start && newEnd > start && oldText.charCodeAt(oldEnd - 1) === newText.charCodeAt(newEnd - 1)) {
    oldEnd--;
    newEnd--;
  }
  return { prefix: oldText.slice(0, start), oldMid: oldText.slice(start, oldEnd), newMid: newText.slice(start, newEnd), suffix: oldText.slice(oldEnd) };
}

/** Word diff (ignoring whitespace-only equality details) returning ordered changes. */
export function diffWords(oldText: string, newText: string, maxTokens = 40_000): WordChange[] {
  if (oldText === newText) return oldText ? [{ kind: 'equal', text: oldText, oldStart: 0, oldEnd: 0, newStart: 0, newEnd: 0 }] : [];
  const trimmed = trimCommon(oldText, newText);
  const oldTok = tokenizeWords(trimmed.oldMid, maxTokens).filter((t) => t.kind !== 'space' && t.kind !== 'newline');
  const newTok = tokenizeWords(trimmed.newMid, maxTokens).filter((t) => t.kind !== 'space' && t.kind !== 'newline');
  const out: WordChange[] = [];
  if (trimmed.prefix) out.push({ kind: 'equal', text: trimmed.prefix, oldStart: 0, oldEnd: trimmed.prefix.length, newStart: 0, newEnd: trimmed.prefix.length });
  const matches = lcsMatches(oldTok.map((t) => t.text), newTok.map((t) => t.text), (x, y) => x === y);
  if (!matches) {
    if (trimmed.oldMid) out.push({ kind: 'delete', text: trimmed.oldMid, oldStart: 0, oldEnd: trimmed.oldMid.length, newStart: 0, newEnd: 0 });
    if (trimmed.newMid) out.push({ kind: 'insert', text: trimmed.newMid, oldStart: 0, oldEnd: 0, newStart: 0, newEnd: trimmed.newMid.length });
  } else {
    let oi = 0;
    let ni = 0;
    let delText = '';
    let insText = '';
    const flush = (): void => {
      // Pair a deletion with an insert into a single change for readability.
      if (delText) out.push({ kind: 'delete', text: delText, oldStart: 0, oldEnd: delText.length, newStart: 0, newEnd: 0 });
      if (insText) out.push({ kind: 'insert', text: insText, oldStart: 0, oldEnd: 0, newStart: 0, newEnd: insText.length });
      delText = '';
      insText = '';
    };
    const appendTok = (kind: 'delete' | 'insert', text: string): void => {
      if (kind === 'delete') delText += (delText ? ' ' : '') + text;
      else insText += (insText ? ' ' : '') + text;
    };
    for (const [mi, mj] of matches) {
      while (oi < mi) appendTok('delete', oldTok[oi++]!.text);
      while (ni < mj) appendTok('insert', newTok[ni++]!.text);
      if (delText || insText) flush();
      oi++;
      ni++;
    }
    while (oi < oldTok.length) appendTok('delete', oldTok[oi++]!.text);
    while (ni < newTok.length) appendTok('insert', newTok[ni++]!.text);
    if (delText || insText) flush();
  }
  if (trimmed.suffix) out.push({ kind: 'equal', text: trimmed.suffix, oldStart: 0, oldEnd: trimmed.suffix.length, newStart: 0, newEnd: trimmed.suffix.length });
  return out;
}

export function changedWordChunks(oldText: string, newText: string, limit = 12): { added: string[]; removed: string[] } {
  const changes = diffWords(oldText, newText);
  const added: string[] = [];
  const removed: string[] = [];
  for (const c of changes) {
    if (c.kind === 'insert') {
      const chunk = c.text.replace(/\s+/g, ' ').trim();
      if (chunk && !added.includes(chunk) && added.length < limit) added.push(chunk);
    } else if (c.kind === 'delete') {
      const chunk = c.text.replace(/\s+/g, ' ').trim();
      if (chunk && !removed.includes(chunk) && removed.length < limit) removed.push(chunk);
    }
  }
  return { added, removed };
}

export function tokenEditStats(oldText: string, newText: string): TokenEditStats {
  const oldWords = wordTokensOnly(oldText);
  const newWords = wordTokensOnly(newText);
  const matches = lcsMatches(oldWords, newWords, (a, b) => a === b, 1_000_000);
  let common = 0;
  if (matches) common = matches.length;
  else {
    const counts = new Map<string, number>();
    for (const w of oldWords) counts.set(w, (counts.get(w) ?? 0) + 1);
    for (const w of newWords) {
      const c = counts.get(w) ?? 0;
      if (c > 0) {
        common++;
        counts.set(w, c - 1);
      }
    }
  }
  const inserted = Math.max(0, newWords.length - common);
  const deleted = Math.max(0, oldWords.length - common);
  const ratio = Math.min(oldWords.length, newWords.length) ? Math.round((common / Math.max(oldWords.length, newWords.length)) * 1000) / 1000 : 1;
  let reordered = false;
  if (matches && matches.length > 1) {
    // Check whether a long deleted and inserted run are reorderings of each other.
    const oldSeen = new Set(matches.map((m) => m[0]));
    const newSeen = new Set(matches.map((m) => m[1]));
    const del = oldWords.filter((_, i) => !oldSeen.has(i));
    const ins = newWords.filter((_, i) => !newSeen.has(i));
    if (del.length >= 3 && del.length === ins.length) {
      const a = [...del].sort().join('\u0001');
      const b = [...ins].sort().join('\u0001');
      reordered = a === b;
      if (!reordered && del.length <= 200) {
        const setA = new Set(del);
        const sameMultiset = ins.every((w) => setA.has(w)) && del.every((w) => ins.includes(w));
        reordered = sameMultiset;
      }
    }
  }
  return { oldWords: oldWords.length, newWords: newWords.length, inserted, deleted, ratio, similarity: Math.round((common / Math.max(1, oldWords.length + newWords.length - common)) * 1000) / 1000, reordered };
}

/** Words that appear more often in one side of a change (candidate rename/feature terms). */
export function frequencyDelta(oldText: string, newText: string, limit = 16): { gained: Array<{ word: string; delta: number }>; lost: Array<{ word: string; delta: number }> } {
  const oldCounts = new Map<string, number>();
  const newCounts = new Map<string, number>();
  for (const w of wordTokensOnly(oldText)) oldCounts.set(w, (oldCounts.get(w) ?? 0) + 1);
  for (const w of wordTokensOnly(newText)) newCounts.set(w, (newCounts.get(w) ?? 0) + 1);
  const gained: Array<{ word: string; delta: number }> = [];
  const lost: Array<{ word: string; delta: number }> = [];
  for (const [w, c] of newCounts) {
    if (w.length < 3) continue;
    const delta = c - (oldCounts.get(w) ?? 0);
    if (delta > 0) gained.push({ word: w, delta });
  }
  for (const [w, c] of oldCounts) {
    if (w.length < 3) continue;
    const delta = c - (newCounts.get(w) ?? 0);
    if (delta > 0) lost.push({ word: w, delta });
  }
  gained.sort((a, b) => b.delta - a.delta || b.word.length - a.word.length || a.word.localeCompare(b.word));
  lost.sort((a, b) => b.delta - a.delta || b.word.length - a.word.length || a.word.localeCompare(b.word));
  return { gained: gained.slice(0, limit), lost: lost.slice(0, limit) };
}

/** Identify identifiers that probably got renamed: one lost, one gained, similar shape. */
export function renameCandidates(oldText: string, newText: string, limit = 8): Array<{ from: string; to: string; score: number }> {
  const delta = frequencyDelta(oldText, newText, 40);
  const declaredOld = new Set<string>();
  const declaredNew = new Set<string>();
  for (const m of oldText.matchAll(/\b(?:function|class|interface|type|const|let|var|def|fn|func|struct|enum|trait)\s+([A-Za-z_$][\w$]*)/g)) declaredOld.add(m[1]!);
  for (const m of newText.matchAll(/\b(?:function|class|interface|type|const|let|var|def|fn|func|struct|enum|trait)\s+([A-Za-z_$][\w$]*)/g)) declaredNew.add(m[1]!);
  const lostDecl = [...declaredOld].filter((n) => !declaredNew.has(n) && !newText.includes(n));
  const gainedDecl = [...declaredNew].filter((n) => !declaredOld.has(n) && !oldText.includes(n));
  const out: Array<{ from: string; to: string; score: number }> = [];
  const split = (s: string): string[] => s.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase().split(/\s+/).filter(Boolean);
  for (const from of lostDecl) {
    for (const to of gainedDecl) {
      const a = split(from);
      const b = split(to);
      if (!a.length || !b.length) continue;
      const shared = a.filter((x) => b.includes(x)).length;
      const score = shared / Math.max(a.length, b.length);
      if (score >= 0.34) out.push({ from, to, score: Math.round(score * 100) / 100 });
    }
  }
  void delta;
  return out.sort((x, y) => y.score - x.score || x.from.localeCompare(y.from)).slice(0, limit);
}

/** Markdown heading changes for documentation files. */
export function headingDelta(oldText: string, newText: string): { added: string[]; removed: string[]; changed: string[] } {
  const parse = (t: string): string[] => t.split(/\r?\n/).filter((l) => /^#{1,6}\s+/.test(l)).map((l) => l.replace(/^#{1,6}\s+/, '').trim());
  const a = parse(oldText);
  const b = parse(newText);
  const setA = new Set(a);
  const setB = new Set(b);
  return {
    added: b.filter((h) => !setA.has(h)),
    removed: a.filter((h) => !setB.has(h)),
    changed: b.filter((h) => !setA.has(h)),
  };
}

/** Code-style assignment changes: `name = value` lines that switched on/off. */
export function assignmentDelta(oldText: string, newText: string, limit = 12): { set: Array<{ name: string; value: string }>; unset: Array<{ name: string; value: string }> } {
  const parse = (t: string): Map<string, string> => {
    const m = new Map<string, string>();
    for (const line of t.split(/\r?\n/)) {
      const hit = /^\s*(?:export\s+)?(?:const\s+|let\s+|var\s+)?([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(.+?);?\s*$/.exec(line);
      if (hit && hit[2]!.length <= 120) m.set(hit[1]!, hit[2]!.trim());
    }
    return m;
  };
  const a = parse(oldText);
  const b = parse(newText);
  const set: Array<{ name: string; value: string }> = [];
  const unset: Array<{ name: string; value: string }> = [];
  for (const [name, value] of b) {
    if (!a.has(name)) set.push({ name, value });
    else if (a.get(name) !== value) set.push({ name, value });
  }
  for (const [name, value] of a) {
    if (!b.has(name)) unset.push({ name, value });
  }
  return { set: set.slice(0, limit), unset: unset.slice(0, limit) };
}

/** Choose a human-friendly key phrase for docs changes from added headings or changed lines. */
export function proseChangeHint(oldText: string, newText: string): string | undefined {
  const heads = headingDelta(oldText, newText);
  if (heads.added.length) return `add ${heads.added.length === 1 ? `section "${heads.added[0]}"` : `${heads.added.length} sections`}`;
  if (heads.removed.length) return `remove section "${heads.removed[0]}"`;
  const chunks = changedWordChunks(oldText, newText, 3);
  if (chunks.added.length) {
    const first = chunks.added[0]!.split(' ').slice(0, 7).join(' ');
    return first ? `update wording ("${first}")` : undefined;
  }
  return undefined;
}

/** Simple readability metric used to temper long doc summaries. */
export function averageWordsPerSentence(text: string): number {
  const clean = text.replace(/```[\s\S]*?```/g, ' ').replace(/[#>*_`-]/g, ' ');
  const sentences = clean.split(/[.!?]+(?:\s|$)/).map((s) => s.trim()).filter((s) => s.length > 8);
  if (!sentences.length) return 0;
  const words = sentences.reduce((n, s) => n + s.split(/\s+/).length, 0);
  return Math.round((words / sentences.length) * 10) / 10;
}

/** Detect if a file changed only in whitespace or only in comments at word level. */
export function whitespaceOnlyChange(oldText: string, newText: string): boolean {
  return oldText.replace(/\s+/g, '') === newText.replace(/\s+/g, '') && oldText !== newText;
}

/** Truncate extracted phrase without cutting a word when possible. */
export function phraseSnippet(text: string, max = 64): string {
  const flat = text.replace(/\s+/g, ' ').trim().replace(/^["'`]+|["'`]+$/g, '');
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max - 1);
  const at = cut.lastIndexOf(' ');
  return (at > max * 0.6 ? cut.slice(0, at) : cut).replace(/[,;:.\-]+$/, '') + '...';
}
