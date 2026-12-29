export type ErrKind =
  | 'notFound'
  | 'exists'
  | 'notDir'
  | 'isDir'
  | 'notEmpty'
  | 'locked'
  | 'noSpace'
  | 'badName'
  | 'usage';

const TEXT: Record<ErrKind, (name: string) => string> = {
  notFound: (n) => `No file or folder called '${n}' here. Try 'dir' to see what's here.`,
  exists: (n) => `'${n}' already exists.`,
  notDir: (n) => `'${n}' is a file, not a folder.`,
  isDir: (n) => `'${n}' is a folder. Add -r to include everything inside it.`,
  notEmpty: (n) => `That folder isn't empty. Delete what's inside first, or run 'del -r ${n}'.`,
  locked: () => `Can't change C:\\system. That folder is locked.`,
  noSpace: (n) => `Out of space. ${n} left. Delete some files or run 'space'.`,
  badName: (n) => `'${n}' can't be used as a name. Avoid \\ / : * ? " < > |`,
  usage: (n) => `That's not quite right. Type 'help ${n}' to see how to use it.`,
};

const CODE: Record<ErrKind, number> = {
  notFound: 3,
  exists: 1,
  notDir: 1,
  isDir: 1,
  notEmpty: 1,
  locked: 13,
  noSpace: 28,
  badName: 2,
  usage: 2,
};

export class XzError extends Error {
  readonly code: number;
  readonly kind: ErrKind;
  constructor(kind: ErrKind, detail = '') {
    super(TEXT[kind](detail));
    this.name = 'XzError';
    this.kind = kind;
    this.code = CODE[kind];
  }
}

/** A command-specific message that is shown to the user as-is (exit code 1 by default). */
export class CliError extends Error {
  override readonly name = 'CliError';
  constructor(
    message: string,
    readonly code = 1,
  ) {
    super(message);
  }
}

export function fail(message: string, code = 1): never {
  throw new CliError(message, code);
}

export function exitCodeOf(e: unknown): number {
  if (e instanceof XzError) return e.code;
  if (e instanceof CliError) return e.code;
  return 1;
}
