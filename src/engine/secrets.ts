export interface Secret {
  line: number;
  kind: string;
}

/** Best-effort patterns for things that look like credentials. */
export const SECRET_RULES: Array<[string, RegExp]> = [
  ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g],
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})\b/g],
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/g],
  ['API key', /\bsk-[A-Za-z0-9_-]{20,}\b/g],
  ['JSON web token', /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g],
  [
    'password or secret',
    /((?:password|passwd|secret|token|api[_-]?key)["']?\s*[:=]\s*["'])[^"'\n]{6,}(?=["'])/gi,
  ],
];

/**
 * Replace secret-looking values. Best-effort only: it reduces accidents; it
 * cannot prove a text is safe to share.
 */
export function redact(text: string): { text: string; found: Secret[] } {
  const found: Secret[] = [];
  let out = text;
  for (const [kind, re] of SECRET_RULES) {
    out = out.replace(re, (match: string, ...rest: unknown[]) => {
      const offset = rest[rest.length - 2] as number;
      const whole = rest[rest.length - 1] as string;
      found.push({ line: whole.slice(0, offset).split('\n').length, kind });
      const keep = rest.length > 2 && typeof rest[0] === 'string' ? (rest[0] as string) : '';
      return `${keep}[REDACTED ${kind}]${'\n'.repeat(match.split('\n').length - 1)}`;
    });
  }
  return { text: out, found };
}
