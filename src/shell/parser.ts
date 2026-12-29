export interface Token {
  value: string;
  quoted: boolean;
}
export class ParseError extends Error {
  override readonly name = 'ParseError';
}

/**
 * XZvac command line grammar:
 *   line    := ws* (command (ws+ arg)*)? ws*
 *   escape  := ^ followed by any character
 *   comment := # at the start of a word, to end of line
 * No pipes, redirection, globbing, variables or &&.
 */
export function tokenize(line: string): Token[] {
  const out: Token[] = [];
  let cur = '';
  let quoted = false;
  let started = false;
  let quote = '';
  const push = () => {
    if (started) out.push({ value: cur, quoted });
    cur = '';
    quoted = false;
    started = false;
  };

  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quote) {
      if (c === quote) quote = '';
      else cur += c;
    } else if (c === '^' && i + 1 < line.length) {
      cur += line[++i]!;
      started = true;
      quoted = true;
    } else if (c === '"' || c === "'") {
      // An apostrophe inside a word is just a character: don't.txt
      if (c === "'" && started) cur += c;
      else {
        quote = c;
        started = true;
        quoted = true;
      }
    } else if (/\s/.test(c)) {
      push();
    } else if (c === '#' && !started) {
      break;
    } else {
      cur += c;
      started = true;
    }
  }
  if (quote) throw new ParseError(`You opened a ${quote} quote but didn't close it.`);
  push();
  return out;
}

/**
 * The text after the first word, exactly as typed (quotes and spacing kept).
 * Commands like `eval` and `trace <command>` need the original source, while
 * `rawTokens` deliberately contains unquoted words for everything else.
 */
export function rawTail(line: string): string {
  const n = line.length;
  let i = 0;
  while (i < n && /\s/.test(line[i]!)) i++;
  let quote = '';
  let started = false;
  for (; i < n; i++) {
    const c = line[i]!;
    if (quote) {
      if (c === quote) quote = '';
      continue;
    }
    if (c === '^' && i + 1 < n) {
      i++;
      started = true;
      continue;
    }
    if (c === '"' || c === "'") {
      if (c === "'" && started) continue; // apostrophe inside a word
      quote = c;
      started = true;
      continue;
    }
    if (/\s/.test(c)) break;
    if (c === '#' && !started) break;
    started = true;
  }
  return line.slice(i).trim();
}

export interface FlagSpec {
  [name: string]: 'bool' | 'string' | 'number';
}
export interface Args {
  flags: Record<string, string | number | boolean>;
  rest: string[];
}

export function parseArgs(tokens: Token[], spec: FlagSpec, alias: Record<string, string> = {}): Args {
  const flags: Args['flags'] = {};
  const rest: string[] = [];
  let literal = false;

  for (let i = 0; i < tokens.length; i++) {
    const { value, quoted } = tokens[i]!;
    if (literal || quoted || !value.startsWith('-') || value === '-') {
      rest.push(value);
      continue;
    }
    if (value === '--') {
      literal = true;
      continue;
    }

    const long = value.startsWith('--');
    const body = value.slice(long ? 2 : 1);
    const eq = body.indexOf('=');
    const rawName = eq >= 0 ? body.slice(0, eq) : body;
    const inline = eq >= 0 ? body.slice(eq + 1) : undefined;
    const names = long ? [rawName] : Array.from(rawName);

    for (const short of names) {
      const name = alias[short] ?? short;
      const type = spec[name];
      if (!type) throw new ParseError(`I don't understand the option '${long ? '--' : '-'}${short}'.`);
      if (type === 'bool') {
        flags[name] = true;
        continue;
      }
      const raw = inline ?? tokens[++i]?.value;
      if (raw === undefined) throw new ParseError(`The option '${short}' needs a value.`);
      if (type === 'number' && (raw.trim() === '' || !Number.isFinite(Number(raw)))) {
        throw new ParseError(`'${raw}' is not a number.`);
      }
      flags[name] = type === 'number' ? Number(raw) : raw;
    }
  }
  return { flags, rest };
}

/** cmd-style switches (/a, /q ...) translated to our flags when no such file exists. */
const SWITCHES: Record<string, Record<string, string>> = {
  dir: { '/a': '-a', '/b': '-1', '/s': '-r' },
  del: { '/q': '-y', '/s': '-r' },
  tree: { '/f': '--files' },
  findstr: { '/i': '-i' },
  sort: { '/r': '-r' },
};

export function translateSwitches(command: string, tokens: Token[], exists: (p: string) => boolean): Token[] {
  const table = SWITCHES[command];
  if (!table) return tokens;
  return tokens.map((t) => {
    const flag = table[t.value.toLowerCase()];
    return flag && !t.quoted && !exists(t.value) ? { value: flag, quoted: false } : t;
  });
}

/** Build the explanatory message for shell operators v1 does not support. */
export function unsupportedOperator(tokens: Token[]): string | undefined {
  for (const t of tokens) {
    if (t.quoted) continue;
    if (t.value === '|' || t.value.startsWith('|')) {
      return "XZvac doesn't support pipes '|' yet. Run one command at a time.";
    }
    if (t.value === '>' || t.value === '>>' || t.value.startsWith('>')) {
      return "XZvac doesn't support '>' yet. To save a file to your computer, use 'download'.";
    }
    if (t.value.startsWith('<')) {
      return "XZvac doesn't support '<' yet. Give the file name to the command instead.";
    }
    if (t.value.startsWith('&&') || t.value === '&') {
      return "XZvac doesn't support '&&' yet. Run one command at a time.";
    }
    if (t.value.startsWith('%') && t.value.length > 1) {
      return "Variables like '%name%' aren't supported yet. Type names directly.";
    }
  }
  return undefined;
}
