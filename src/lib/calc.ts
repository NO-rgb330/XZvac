/** Tiny recursive-descent calculator. Never uses eval. */
export function calc(src: string): number {
  const tokens = src.match(/\d+(\.\d+)?|\.\d+|\*\*|[+\-*/%()]|\S/g) ?? [];
  let i = 0;
  const peek = () => tokens[i];
  const expr = (): number => {
    let v = term();
    while (peek() === '+' || peek() === '-') {
      const op = tokens[i++];
      const r = term();
      v = op === '+' ? v + r : v - r;
    }
    return v;
  };
  const term = (): number => {
    let v = power();
    while (peek() === '*' || peek() === '/' || peek() === '%') {
      const op = tokens[i++];
      const r = power();
      if ((op === '/' || op === '%') && r === 0) throw new Error("I can't divide by zero.");
      v = op === '*' ? v * r : op === '/' ? v / r : v % r;
    }
    return v;
  };
  const power = (): number => {
    const base = unary();
    if (peek() === '**') {
      i++;
      return base ** power();
    }
    return base;
  };
  const unary = (): number => {
    if (peek() === '-') {
      i++;
      return -unary();
    }
    if (peek() === '+') {
      i++;
      return unary();
    }
    return atom();
  };
  const atom = (): number => {
    const t = tokens[i++];
    if (t === '(') {
      const v = expr();
      if (tokens[i++] !== ')') throw new Error('Missing a closing ).');
      return v;
    }
    if (t === undefined) throw new Error(`I can't calculate '${src}'.`);
    const n = Number(t);
    if (!Number.isFinite(n)) throw new Error(`I can't calculate '${src}'.`);
    return n;
  };
  const result = expr();
  if (i !== tokens.length || !Number.isFinite(result)) throw new Error(`I can't calculate '${src}'.`);
  return result;
}
