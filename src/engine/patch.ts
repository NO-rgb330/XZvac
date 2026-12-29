/** Apply a unified diff (for example, one an AI chat replied with). Exact match only; never guesses. */
export interface ApplyResult {
  ok: boolean;
  lines: string[];
  errors: string[];
}

export function applyPatch(original: string[], diff: string): ApplyResult {
  const rows = diff.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  const errors: string[] = [];
  let taken = 0;
  let seen = 0;
  for (let i = 0; i < rows.length; i++) {
    const head = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(rows[i]!);
    if (!head) continue;
    seen++;
    let oldLeft = Number(head[2] ?? 1);
    let newLeft = Number(head[3] ?? 1);
    const before: string[] = [];
    const after: string[] = [];
    while ((oldLeft > 0 || newLeft > 0) && i + 1 < rows.length) {
      const row = rows[++i]!;
      if (row.startsWith('\\')) continue;
      const sign = row[0] ?? ' ';
      const text = row.slice(1);
      if (sign !== '+') {
        before.push(text);
        oldLeft--;
      }
      if (sign !== '-') {
        after.push(text);
        newLeft--;
      }
    }
    const fits = (at: number): boolean =>
      at >= taken && at + before.length <= original.length && before.every((l, k) => original[at + k] === l);
    const wanted = before.length ? Number(head[1]) - 1 : Number(head[1]);
    let at = fits(wanted) ? wanted : -1;
    if (at < 0 && before.length) {
      const hits: number[] = []; // line numbers from chats are often wrong
      for (let k = taken; k + before.length <= original.length; k++) if (fits(k)) hits.push(k);
      if (hits.length === 1) at = hits[0]!;
    }
    if (at < 0) {
      errors.push(`Hunk ${seen} does not match the file, or matches in several places.`);
      continue;
    }
    out.push(...original.slice(taken, at), ...after);
    taken = at + before.length;
  }
  out.push(...original.slice(taken));
  if (!seen) errors.push('No hunks found.');
  return { ok: errors.length === 0, lines: errors.length ? original : out, errors };
}

// ------------------------------------------------------------------ reply parsing

export interface ParsedPatch {
  /** Workspace-relative new path ('' when the file is deleted and only oldPath is known). */
  path: string;
  oldPath?: string;
  isNew: boolean;
  isDelete: boolean;
  diff: string;
}

export function validateRelPath(raw: string): { ok: true; rel: string } | { ok: false; error: string } {
  let p = raw.trim().replace(/\t.*$/, '').replace(/\\/g, '/');
  if (p.startsWith('a/') || p.startsWith('b/')) p = p.slice(2);
  p = p.replace(/^\.\//, '').replace(/\/+/g, '/');
  if (!p) return { ok: false, error: 'empty path' };
  if (p.startsWith('/') || /^[A-Za-z]:/.test(p)) return { ok: false, error: `absolute path '${raw}' is not allowed` };
  const parts = p.split('/').filter((x) => x.length > 0);
  if (!parts.length) return { ok: false, error: 'empty path' };
  for (const part of parts) {
    if (part === '.' || part === '..') return { ok: false, error: `path '${raw}' escapes the workspace` };
    if (/[\u0000-\u001f\u007f]/.test(part)) return { ok: false, error: `path '${raw}' contains control characters` };
    if (/[<>:"|?*]/.test(part)) return { ok: false, error: `path '${raw}' has characters that are not allowed in file names` };
    if (/[. ]$/.test(part)) return { ok: false, error: `path segment '${part}' ends with a dot or space` };
    if (part.length > 255) return { ok: false, error: `path segment '${part}' is too long` };
  }
  return { ok: true, rel: parts.join('/') };
}

/** Pull fenced diff/patch blocks out of a chat reply (or the raw text if it is a diff). */
export function extractDiffText(reply: string): string {
  const text = reply.replace(/\r\n?/g, '\n');
  const blocks: string[] = [];
  const fenceRe = /^(`{3,}|~{3,})\s*([^\n]*)\n([\s\S]*?)^\1\s*$/gm;
  for (const m of text.matchAll(fenceRe)) {
    const info = (m[2] ?? '').trim().toLowerCase();
    const body = m[3] ?? '';
    if (/(^|\b)(diff|patch)\b/.test(info) || (/^--- /m.test(body) && /^\+\+\+ /m.test(body) && /^@@ /m.test(body))) blocks.push(body);
  }
  if (blocks.length) return blocks.join('\n');
  if (/^--- /m.test(text) && /^\+\+\+ /m.test(text) && /^@@ /m.test(text)) return text;
  return '';
}

interface RawSection {
  oldPath: string;
  newPath: string;
  lines: string[];
}

function splitFileSections(diff: string): RawSection[] {
  const lines = diff.replace(/\r\n?/g, '\n').split('\n');
  const sections: RawSection[] = [];
  let cur: RawSection | undefined;
  let sawHeader = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.startsWith('--- ') && i + 1 < lines.length && lines[i + 1]!.startsWith('+++ ')) {
      const oldPath = line.slice(4).trim();
      const newPath = lines[i + 1]!.slice(4).trim();
      i++;
      sawHeader = true;
      // New section only if we already collected hunks for the previous one.
      cur = { oldPath, newPath, lines: [`--- ${oldPath}`, `+++ ${newPath}`] };
      sections.push(cur);
      continue;
    }
    if (cur && (sawHeader || line.startsWith('@@'))) {
      // Ignore git headers that appear before the first hunk of a section.
      if (line.startsWith('diff --git') || line.startsWith('index ') || line.startsWith('new file mode') || line.startsWith('deleted file mode')) continue;
      cur.lines.push(line);
    }
  }
  return sections;
}

/** Parse a reply into per-file patches with validated workspace-relative paths. */
export function parseReplyPatches(reply: string): { patches: ParsedPatch[]; errors: string[] } {
  const errors: string[] = [];
  const diff = extractDiffText(reply);
  if (!diff) return { patches: [], errors: ['No unified diff found in the reply. Paste a diff block (```diff ... ```) or a plain unified diff.'] };
  const raw = splitFileSections(diff);
  if (!raw.length) return { patches: [], errors: ['No ---/+++ file sections found in the diff.'] };
  const patches: ParsedPatch[] = [];
  for (const sec of raw) {
    const isNew = /^\/dev\/null\b/.test(sec.oldPath);
    const isDelete = /^\/dev\/null\b/.test(sec.newPath);
    const oldV = isNew ? undefined : validateRelPath(sec.oldPath);
    const newV = isDelete ? undefined : validateRelPath(sec.newPath);
    if (oldV && !oldV.ok) errors.push(oldV.error);
    if (newV && !newV.ok) errors.push(newV.error);
    if ((oldV && !oldV.ok) || (newV && !newV.ok)) continue;
    const oldRel = oldV?.ok ? oldV.rel : undefined;
    const newRel = newV?.ok ? newV.rel : undefined;
    if (!oldRel && !newRel) {
      errors.push('a file section has no usable path');
      continue;
    }
    if (oldRel && newRel && oldRel !== newRel) errors.push(`renaming '${oldRel}' to '${newRel}' is not supported by Apply patch (change the file in place instead)`);
    const path = newRel ?? oldRel!;
    const diffText = sec.lines.join('\n') + '\n';
    if (!/^@@ /m.test(diffText)) {
      errors.push(`the section for '${path}' has no hunks`);
      continue;
    }
    patches.push({ path, ...(oldRel && oldRel !== path ? { oldPath: oldRel } : {}), isNew, isDelete, diff: diffText });
  }
  return { patches, errors };
}

export interface ReplyFileResult {
  path: string;
  ok: boolean;
  errors: string[];
  newText?: string;
  added: number;
  removed: number;
  isNew: boolean;
  isDelete: boolean;
}

export interface ReplyPlan {
  ok: boolean;
  files: ReplyFileResult[];
  errors: string[];
  added: number;
  removed: number;
}

function countChanges(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  let inHunk = false;
  for (const line of diff.split('\n')) {
    if (line.startsWith('@@')) inHunk = true;
    else if (line.startsWith('--- ') || line.startsWith('+++ ')) continue;
    else if (inHunk && line.startsWith('+')) added++;
    else if (inHunk && line.startsWith('-')) removed++;
  }
  return { added, removed };
}

function joinLines(lines: string[], finalNewline: boolean): string {
  return lines.length ? lines.join('\n') + (finalNewline ? '\n' : '') : '';
}

/**
 * Plan a reply patch against workspace files (keys are workspace-relative paths,
 * forward slashes). All-or-nothing: when any hunk fails, `ok` is false and nothing
 * should be written.
 */
export function planReplyPatches(reply: string, files: Record<string, string>): ReplyPlan {
  const parsed = parseReplyPatches(reply);
  const errors = [...parsed.errors];
  const results: ReplyFileResult[] = [];
  let totalAdded = 0;
  let totalRemoved = 0;
  for (const patch of parsed.patches) {
    const { added, removed } = countChanges(patch.diff);
    totalAdded += added;
    totalRemoved += removed;
    const existing = files[patch.path];
    if (patch.isNew && existing !== undefined) {
      results.push({ path: patch.path, ok: false, errors: [`'${patch.path}' already exists`], added, removed, isNew: true, isDelete: false });
      continue;
    }
    if (!patch.isNew && existing === undefined) {
      results.push({ path: patch.path, ok: false, errors: [`'${patch.path}' does not exist under home`], added, removed, isNew: patch.isNew, isDelete: patch.isDelete });
      continue;
    }
    const base = patch.isNew ? '' : existing!;
    const oldText = base.replace(/\r\n?/g, '\n');
    const finalNewline = patch.isNew ? true : oldText.endsWith('\n');
    const originalLines = oldText === '' ? [] : oldText.replace(/\n$/, '').split('\n');
    const applied = applyPatch(originalLines, patch.diff);
    if (!applied.ok) {
      results.push({ path: patch.path, ok: false, errors: applied.errors, added, removed, isNew: patch.isNew, isDelete: patch.isDelete });
      continue;
    }
    const newText = patch.isDelete ? '' : joinLines(applied.lines, finalNewline);
    results.push({ path: patch.path, ok: true, errors: [], newText, added, removed, isNew: patch.isNew, isDelete: patch.isDelete });
  }
  for (const r of results) for (const e of r.errors) errors.push(`${r.path}: ${e}`);
  return { ok: errors.length === 0 && results.length > 0 && results.every((r) => r.ok), files: results, errors, added: totalAdded, removed: totalRemoved };
}
