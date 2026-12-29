/**
 * Heuristic source masking: blank the CONTENTS of strings, comments, template
 * literals and regex literals while keeping length and newlines, so braces and
 * names in code can be counted without being fooled by text.
 */

export type MaskLang = 'js' | 'python' | 'css' | 'html' | 'hash' | 'plain';

export function maskLanguage(lang: string): MaskLang {
  switch (lang) {
    case 'typescript':
    case 'javascript':
      return 'js';
    case 'python':
      return 'python';
    case 'css':
      return 'css';
    case 'html':
      return 'html';
    case 'shell':
    case 'yaml':
    case 'toml':
    case 'ruby':
      return 'hash';
    default:
      return 'plain';
  }
}

export interface MaskResult {
  masked: string;
  unterminated: boolean;
  openKind?: string;
}

type State =
  | { t: 'code'; exprDepth?: number }
  | { t: 'tmpl' }
  | { t: 'str'; q: string; triple: boolean }
  | { t: 'line' }
  | { t: 'block' }
  | { t: 'html' };

const REGEX_BEFORE_CHAR = new Set(['', '(', '[', '{', ',', ';', ':', '=', '!', '&', '|', '?', '+', '-', '*', '%', '^', '~', '<', '>']);
const REGEX_BEFORE_WORD = new Set(['return', 'typeof', 'case', 'in', 'of', 'instanceof', 'new', 'delete', 'void', 'throw', 'yield', 'await', 'else', 'do']);

export function maskSource(src: string, lang = 'text'): MaskResult {
  const kind = maskLanguage(lang);
  const n = src.length;
  const out = new Array<string>(n);
  for (let i = 0; i < n; i++) {
    const c = src[i]!;
    out[i] = c === '\n' || c === '\r' ? c : ' ';
  }
  const stack: State[] = [{ t: 'code' }];
  let hitUnterminated = false;
  let hitKind: string | undefined;
  let i = 0;
  // In normal code: last significant char / word for regex-literal detection.
  let lastSig = '';
  let lastWord = '';
  const regexAllowed = (): boolean => (lastSig === '' || REGEX_BEFORE_CHAR.has(lastSig) || REGEX_BEFORE_WORD.has(lastWord));

  while (i < n) {
    const top = stack[stack.length - 1]!;
    const c = src[i]!;
    const d = src[i + 1] ?? '';
    if (top.t === 'code') {
      if (c === '\n' || c === '\r') {
        out[i] = c;
        i++;
        continue;
      }
      if (kind === 'js' && c === '/' && d === '/') {
        stack.push({ t: 'line' });
        i += 2;
        continue;
      }
      if ((kind === 'js' || kind === 'css' || kind === 'plain') && c === '/' && d === '*') {
        stack.push({ t: 'block' });
        i += 2;
        continue;
      }
      if ((kind === 'html' || kind === 'plain' || kind === 'js') && c === '<' && src.startsWith('<!--', i)) {
        stack.push({ t: 'html' });
        i += 4;
        continue;
      }
      if (c === '#' && (kind === 'hash' || kind === 'python')) {
        stack.push({ t: 'line' });
        i++;
        continue;
      }
      if (c === '"' || c === "'") {
        if (kind === 'python' && src.startsWith(c.repeat(3), i)) {
          stack.push({ t: 'str', q: c, triple: true });
          i += 3;
          continue;
        }
        if (kind !== 'hash') {
          stack.push({ t: 'str', q: c, triple: false });
          i++;
          continue;
        }
      }
      if (c === '`' && kind === 'js') {
        stack.push({ t: 'tmpl' });
        i++;
        continue;
      }
      if (kind === 'js' && c === '/' && regexAllowed()) {
        let j = i + 1;
        let inClass = false;
        let closed = false;
        while (j < n) {
          const ch = src[j]!;
          if (ch === '\n' || ch === '\r') break;
          if (ch === '\\') {
            j += 2;
            continue;
          }
          if (ch === '[') inClass = true;
          else if (ch === ']') inClass = false;
          else if (ch === '/' && !inClass) {
            closed = true;
            break;
          }
          j++;
        }
        if (closed) {
          i = j + 1;
          while (i < n && /[a-z]/i.test(src[i]!)) i++;
          lastSig = '/';
          lastWord = '';
          continue;
        }
      }
      // Normal code character: copy it and remember what it was.
      out[i] = c;
      if (c === '}' && top.exprDepth !== undefined) {
        if (top.exprDepth === 0) {
          stack.pop();
          out[i] = ' ';
          i++;
          lastSig = '}';
          lastWord = '';
          continue;
        }
        top.exprDepth--;
      } else if (c === '{' && top.exprDepth !== undefined) {
        top.exprDepth++;
      }
      if (/[A-Za-z_$]/.test(c)) {
        lastWord += c;
        lastSig = c;
      } else if (/\s/.test(c)) {
        // keep the previous token
      } else {
        lastWord = '';
        lastSig = c;
      }
      i++;
      continue;
    }
    if (top.t === 'tmpl') {
      if (c === '\\') {
        i += 2;
        continue;
      }
      if (c === '`') {
        stack.pop();
        i++;
        lastSig = '`';
        lastWord = '';
        continue;
      }
      if (c === '$' && d === '{') {
        stack.push({ t: 'code', exprDepth: 0 });
        i += 2;
        continue;
      }
      i++;
      continue;
    }
    if (top.t === 'str') {
      if (c === '\\') {
        i += 2;
        continue;
      }
      if (top.triple) {
        if (src.startsWith(top.q.repeat(3), i)) {
          stack.pop();
          i += 3;
          lastSig = '"';
          lastWord = '';
          continue;
        }
        i++;
        continue;
      }
      if (c === top.q) {
        stack.pop();
        i++;
        lastSig = '"';
        lastWord = '';
        continue;
      }
      if (c === '\n' || c === '\r') {
        // A single-line string cannot span lines: that is an unterminated string.
        hitUnterminated = true;
        hitKind = hitKind ?? 'string';
        stack.pop();
        continue;
      }
      i++;
      continue;
    }
    if (top.t === 'line') {
      if (c === '\n' || c === '\r') {
        stack.pop();
        continue;
      }
      i++;
      continue;
    }
    if (top.t === 'block') {
      if (c === '*' && d === '/') {
        stack.pop();
        i += 2;
        continue;
      }
      i++;
      continue;
    }
    // html comment
    if (c === '-' && src.startsWith('-->', i)) {
      stack.pop();
      i += 3;
      continue;
    }
    i++;
  }

  let unterminated = hitUnterminated;
  let openKind: string | undefined = hitKind;
  const top = stack[stack.length - 1]!;
  if (top.t === 'str') {
    unterminated = true;
    openKind = top.triple ? 'triple-quoted string' : 'string';
  } else if (top.t === 'block') {
    unterminated = true;
    openKind = 'block comment';
  } else if (top.t === 'html') {
    unterminated = true;
    openKind = 'HTML comment';
  } else if (top.t === 'tmpl') {
    unterminated = true;
    openKind = 'template literal';
  } else if (top.t === 'code' && top.exprDepth !== undefined) {
    unterminated = true;
    openKind = 'template expression';
  }
  return { masked: out.join(''), unterminated, ...(openKind ? { openKind } : {}) };
}

/** Small starter masker kept for callers that only need basic strings/comments. */
export function maskBasic(src: string): string {
  return maskSource(src, 'javascript').masked;
}
