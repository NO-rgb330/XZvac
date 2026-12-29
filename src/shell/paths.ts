export const HOME = '/home/user';
export const ROOT = '/';
export const SYSTEM = '/system';

function normalizeSlashes(input: string): string {
  return input.replaceAll('\\', '/');
}

/** Internal absolute path (Unix-style, rooted at /) → cmd-style display path. */
export function toDisplay(path: string): string {
  return 'C:' + (path === '/' ? '\\' : path.replaceAll('/', '\\'));
}

/** Resolve user input against a current folder. Accepts / and \, C: prefix and ~. */
export function resolve(cwd: string, input: string): string {
  let p = normalizeSlashes(input).replace(/^[cC]:/, '');
  if (p === '~' || p.startsWith('~/')) p = HOME + p.slice(1);
  if (!p.startsWith('/')) p = `${cwd}/${p}`;
  const out: string[] = [];
  for (const part of p.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return '/' + out.join('/');
}

export function dirname(path: string): string {
  if (path === '/') return '/';
  const i = path.lastIndexOf('/');
  return i <= 0 ? '/' : path.slice(0, i);
}

export function basename(path: string): string {
  if (path === '/') return '';
  const i = path.lastIndexOf('/');
  return i < 0 ? path : path.slice(i + 1);
}

export function joinPath(dir: string, name: string): string {
  return dir === '/' ? `/${name}` : `${dir}/${name}`;
}

export function isInsidePath(child: string, ancestor: string): boolean {
  if (ancestor === '/') return true;
  return child === ancestor || child.startsWith(ancestor + '/');
}

/** Display a folder for "at <folder>" style messages. */
export function displayDir(path: string): string {
  return toDisplay(path);
}

/** `user/documents` in download commands means C:\home\user\documents from anywhere. */
export function resolveUserAlias(folder: string): string {
  return folder.replace(/^user(?=$|[\\/])/i, '/home/user');
}
