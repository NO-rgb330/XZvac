/**
 * Saved builds catalogue. XZvac ships one bundled codebase, but every released
 * build is remembered by version so reports and `version` can target a saved
 * build identity. Use `change version vX.Y.Z` to switch the active build.
 */
export interface SavedBuild {
  version: string;
  label: string;
  date: string;
  commit?: string;
  notes: string;
}

export const BUILD_SETTING = 'build.activeVersion';

export const SAVED_BUILDS: SavedBuild[] = [
  {
    version: '1.0.2',
    label: 'v1.0.2',
    date: '2026-12-30',
    commit: '75518bd',
    notes: 'Saved build: IDE Notepad with Shiki Oniguruma highlighting and deterministic Summariser v3.',
  },
  {
    version: '1.0.6',
    label: 'v1.0.6',
    date: '2026-12-30',
    notes: 'GitHub-style multi-repository IDE and Notepad, saved builds and change version command.',
  },
  {
    version: '1.0.8',
    label: 'v1.0.8',
    date: '2026-12-30',
    notes: 'Deterministic Review and Insights inside the IDE: rule scanner, issue fix evidence, lazy metadata, virtual tree, undo/redo and performance work.',
  },
  {
    version: '1.0.15',
    label: 'v1.0.15',
    date: '2026-12-30',
    notes: 'Inline diagnostics, pre-commit review gate, review filters/bulk actions/history/range, semantic-lite rules, PR merge gate and Summariser review integration.',
  },
  {
    version: '1.0.16',
    label: 'v1.0.16',
    date: '2026-12-31',
    notes: 'Audit release: bug fixes, deterministic engine/review hardening, memory and performance optimisations, nano per-path drafts and verify worker improvements.',
  },
  {
    version: '1.1.0',
    label: 'v1.1.0',
    date: '2027-01-02',
    notes: 'Reverse-engineering Toolkit tab: Info, Containers, Templates, Analyze, Disasm, Diff and Case workspace, plus structured parsers, templates/signatures v2 and instruction-range diff.',
  },
];

export function bundledVersion(): string {
  return typeof __VERSION__ !== 'undefined' ? __VERSION__ : '1.1.0';
}

/** Accept v1.2.3 or 1.2.3 and return the canonical three-part version, or null. */
export function normalizeVersion(input: string): string | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/i.exec((input ?? '').trim());
  if (!m) return null;
  return `${Number(m[1])}.${Number(m[2])}.${Number(m[3])}`;
}

export function findBuild(version: string | null | undefined): SavedBuild | undefined {
  if (!version) return undefined;
  const norm = normalizeVersion(version);
  if (!norm) return undefined;
  return SAVED_BUILDS.find((b) => b.version === norm);
}

export function savedBuildList(): string {
  return SAVED_BUILDS.map((b) => b.label).join(', ');
}

/** Resolve the active build from the persisted setting; unknown/missing falls back to the bundled version. */
export function resolveActiveVersion(setting: unknown, fallback = bundledVersion()): string {
  const build = typeof setting === 'string' ? findBuild(setting) : undefined;
  return build ? build.version : fallback;
}

/** Read the active version from a VFS-like object (only getSetting is needed). */
export function activeVersion(vfs: { getSetting<T>(key: string, fallback: T): T }): string {
  return resolveActiveVersion(vfs.getSetting<string>(BUILD_SETTING, ''));
}
