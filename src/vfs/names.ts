/** Case-preserving, case-insensitive, NFC-normalised lookup key (shared with Tree). */
export const key = (name: string): string => name.normalize('NFC').toLowerCase();

const BAD = /[\\/:*?"<>|\u0000-\u001f\u007f]/;

/** Case-preserving, case-insensitive names like Windows. */
export function validName(name: string): boolean {
  return (
    name.length > 0 &&
    name.length <= 255 &&
    name.trim() !== '' &&
    name !== '.' &&
    name !== '..' &&
    !BAD.test(name)
  );
}

/** Pick a free name: "name (2).ext", "name (3).ext", ... */
export function freeName(wanted: string, taken: (n: string) => boolean): string {
  if (!taken(wanted)) return wanted;
  const dot = wanted.lastIndexOf('.');
  const [stem, ext] = dot > 0 ? [wanted.slice(0, dot), wanted.slice(dot)] : [wanted, ''];
  for (let i = 2; ; i++) {
    const candidate = `${stem} (${i})${ext}`;
    if (!taken(candidate)) return candidate;
  }
}

/** Make an imported or dropped file name safe without ever refusing the file. */
export function cleanName(raw: string): string {
  let name = raw.normalize('NFC').replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_');
  if (name.length > 255) {
    const dot = name.lastIndexOf('.');
    const ext = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : '';
    name = name.slice(0, 255 - ext.length) + ext;
  }
  return name.trim() === '' || name === '.' || name === '..' ? 'file' : name;
}

/** Normalise a typed file/folder name; throws-like result for callers to reject. */
export function normaliseName(input: string): string | undefined {
  const name = input.normalize('NFC');
  return validName(name) ? name : undefined;
}
