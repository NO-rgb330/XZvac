/**
 * Hex Analyser session files. A session is plain JSON stored as an ordinary
 * file in XZvac, so checkpoints and backups include it. It records the opened
 * file's name, size and SHA-256, bookmarks, notes, base address, architecture,
 * templates and findings — never file bytes or extracted strings.
 */
import type { ByteSource } from './source';
import type { Finding } from './signatures/types';
import { Sha256 } from '../lib/sha256';
import { MAX_BOOKMARKS, validateBookmark, type Bookmark } from './bookmarks';
import { parseTemplate, templateToObject, type StructureTemplate } from './templates';

export const SESSION_FORMAT = 'xzvac-hex-session';
export const SESSION_VERSION = 1;
export const SESSION_EXT = '.hexsession.json';

export const MAX_SESSION_JSON = 16 * 1024 * 1024;
export const MAX_SESSION_NOTES = 100_000;
export const MAX_SESSION_ARCH = 40;
export const MAX_SESSION_TEMPLATES = 100;
export const MAX_SESSION_FINDINGS = 20_000;
export const MAX_SESSION_FILE_NAME = 255;
export const SESSION_CHUNK = 4 * 1024 * 1024;

export interface SessionFileRef {
  name: string;
  size: number;
  /** Lowercase hex SHA-256 of the original file. */
  sha256: string;
}

export interface HexSession {
  format: typeof SESSION_FORMAT;
  version: typeof SESSION_VERSION;
  /** ISO timestamp of when the session was saved. */
  savedAt: string;
  file: SessionFileRef;
  /** Manual base load address, or null when the address map is header-derived / unset. */
  baseAddress: number | null;
  /** Architecture label, e.g. "ARM"; empty when not chosen. */
  architecture: string;
  /** Free-form notes about this file (bookmarks carry their own notes). */
  notes: string;
  bookmarks: Bookmark[];
  templates: StructureTemplate[];
  /** Finding metadata only: no file bytes and no extracted strings. */
  findings: Finding[];
}

export interface SessionInit {
  file: SessionFileRef;
  baseAddress?: number | null;
  architecture?: string;
  notes?: string;
  bookmarks?: readonly Bookmark[];
  templates?: readonly StructureTemplate[];
  findings?: readonly Finding[];
  savedAt?: string;
}

export type SessionParse = { ok: true; session: HexSession } | { ok: false; error: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasControl(text: string, allowNewlines = false): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 0x09 || (allowNewlines && (c === 0x0a || c === 0x0d))) continue;
    if (c < 0x20 || c === 0x7f) return true;
  }
  return false;
}

/** Strip the header-only UI fields and clone a finding for storage. */
export function toSessionFinding(finding: Finding): Finding {
  const meta: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(finding.meta ?? {})) {
    if (typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))) meta[key] = value;
  }
  const out: Finding = {
    offset: finding.offset,
    type: finding.type,
    confidence: finding.confidence,
    reasons: [...finding.reasons],
    meta,
  };
  if (finding.length !== undefined) out.length = finding.length;
  return out;
}

function cleanFileRef(raw: unknown): { ok: true; file: SessionFileRef } | { ok: false; error: string } {
  if (!isPlainObject(raw)) return { ok: false, error: 'file must be an object' };
  for (const key of Object.keys(raw)) {
    if (key !== 'name' && key !== 'size' && key !== 'sha256') return { ok: false, error: `file has an unknown key '${key}'` };
  }
  if (typeof raw.name !== 'string' || raw.name.length < 1 || raw.name.length > MAX_SESSION_FILE_NAME) {
    return { ok: false, error: `file.name must be 1-${MAX_SESSION_FILE_NAME} characters` };
  }
  if (hasControl(raw.name) || raw.name.includes('/') || raw.name.includes('\\')) {
    return { ok: false, error: 'file.name must be a plain file name without control characters or path separators' };
  }
  if (typeof raw.size !== 'number' || !Number.isSafeInteger(raw.size) || raw.size < 0) {
    return { ok: false, error: 'file.size must be a non-negative whole number' };
  }
  if (typeof raw.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(raw.sha256)) {
    return { ok: false, error: 'file.sha256 must be 64 lowercase hex characters' };
  }
  return { ok: true, file: { name: raw.name, size: raw.size, sha256: raw.sha256 } };
}

function validateFinding(raw: unknown, index: number): { ok: true; finding: Finding } | { ok: false; error: string } {
  const where = `findings[${index}]`;
  if (!isPlainObject(raw)) return { ok: false, error: `${where} must be an object` };
  const allowed = new Set(['offset', 'length', 'type', 'confidence', 'reasons', 'meta']);
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) return { ok: false, error: `${where} has an unknown key '${key}'` };
  }
  if (typeof raw.offset !== 'number' || !Number.isSafeInteger(raw.offset) || raw.offset < 0) {
    return { ok: false, error: `${where}.offset must be a non-negative whole number` };
  }
  let length: number | undefined;
  if (raw.length !== undefined) {
    if (typeof raw.length !== 'number' || !Number.isSafeInteger(raw.length) || raw.length < 0) {
      return { ok: false, error: `${where}.length must be a non-negative whole number` };
    }
    length = raw.length;
  }
  if (typeof raw.type !== 'string' || !raw.type.trim() || raw.type.length > 80 || hasControl(raw.type)) {
    return { ok: false, error: `${where}.type must be a non-empty string of at most 80 characters` };
  }
  if (raw.confidence !== 'high' && raw.confidence !== 'medium' && raw.confidence !== 'low') {
    return { ok: false, error: `${where}.confidence must be high, medium or low` };
  }
  const reasons: string[] = [];
  if (raw.reasons !== undefined) {
    if (!Array.isArray(raw.reasons) || raw.reasons.length > 32) return { ok: false, error: `${where}.reasons must be a list of at most 32 strings` };
    for (const reason of raw.reasons) {
      if (typeof reason !== 'string' || reason.length > 500 || hasControl(reason, true)) {
        return { ok: false, error: `${where}.reasons entries must be strings of at most 500 characters` };
      }
      reasons.push(reason);
    }
  }
  const meta: Record<string, string | number> = {};
  if (raw.meta !== undefined) {
    if (!isPlainObject(raw.meta)) return { ok: false, error: `${where}.meta must be an object` };
    const keys = Object.keys(raw.meta);
    if (keys.length > 64) return { ok: false, error: `${where}.meta has too many keys` };
    for (const key of keys) {
      if (!key || key.length > 64 || hasControl(key)) return { ok: false, error: `${where}.meta has an invalid key` };
      const value = raw.meta[key];
      if (typeof value === 'string') {
        if (value.length > 500 || hasControl(value, true)) return { ok: false, error: `${where}.meta.${key} is not a valid string` };
        meta[key] = value;
      } else if (typeof value === 'number' && Number.isFinite(value)) {
        meta[key] = value;
      } else {
        return { ok: false, error: `${where}.meta.${key} must be a string or number` };
      }
    }
  }
  const out: Finding = { offset: raw.offset, type: raw.type.trim(), confidence: raw.confidence, reasons, meta };
  if (length !== undefined) out.length = length;
  return { ok: true, finding: out };
}

/** Build a canonical, validated session object from live editor state. */
export function buildSession(init: SessionInit): HexSession {
  const ref = cleanFileRef(init.file);
  if (!ref.ok) throw new Error(`Cannot save the session: ${ref.error}.`);
  let baseAddress: number | null = null;
  if (init.baseAddress !== undefined && init.baseAddress !== null) {
    if (!Number.isSafeInteger(init.baseAddress) || init.baseAddress < 0) throw new Error('The base address must be a non-negative whole number.');
    baseAddress = init.baseAddress;
  }
  let architecture = (init.architecture ?? '').trim();
  if (architecture.length > MAX_SESSION_ARCH) architecture = architecture.slice(0, MAX_SESSION_ARCH);
  if (hasControl(architecture)) throw new Error('The architecture label cannot contain control characters.');
  let notes = init.notes ?? '';
  if (notes.length > MAX_SESSION_NOTES) notes = notes.slice(0, MAX_SESSION_NOTES);
  const bookmarks: Bookmark[] = [];
  const seenIds = new Set<string>();
  for (const raw of init.bookmarks ?? []) {
    const checked = validateBookmark(raw);
    if (!checked.ok) throw new Error(`Cannot save the session: a bookmark ${checked.error}.`);
    if (seenIds.has(checked.bookmark.id)) continue;
    seenIds.add(checked.bookmark.id);
    bookmarks.push(checked.bookmark);
    if (bookmarks.length >= MAX_BOOKMARKS) break;
  }
  const templates: StructureTemplate[] = [];
  for (const raw of init.templates ?? []) {
    const checked = parseTemplate(templateToObject(raw));
    if (!checked.ok) throw new Error(`Cannot save the session: ${checked.error}`);
    templates.push(checked.template);
    if (templates.length >= MAX_SESSION_TEMPLATES) break;
  }
  const findings: Finding[] = [];
  for (const raw of init.findings ?? []) {
    const clean = toSessionFinding(raw);
    const checked = validateFinding(clean, findings.length);
    if (!checked.ok) throw new Error(`Cannot save the session: ${checked.error}.`);
    findings.push(checked.finding);
    if (findings.length >= MAX_SESSION_FINDINGS) break;
  }
  const savedAt = init.savedAt ?? new Date().toISOString();
  if (Number.isNaN(Date.parse(savedAt))) throw new Error('The session timestamp is not a valid date.');
  return {
    format: SESSION_FORMAT,
    version: SESSION_VERSION,
    savedAt,
    file: ref.file,
    baseAddress,
    architecture,
    notes,
    bookmarks,
    templates,
    findings,
  };
}

export function serializeSession(session: HexSession): string {
  // Round-trip through validation so a malformed object can never be written.
  // In-memory templates carry a derived `size`; the wire form stores only name, endian and fields.
  const wire = { ...session, templates: session.templates.map(templateToObject) };
  const checked = parseSession(wire);
  if (!checked.ok) throw new Error(`Cannot write the session: ${checked.error}`);
  const canonical = { ...checked.session, templates: checked.session.templates.map(templateToObject) };
  return JSON.stringify(canonical, null, 2) + '\n';
}

/** Strictly parse a session JSON text (or already-parsed object). */
export function parseSession(input: unknown): SessionParse {
  let value: unknown = input;
  if (typeof input === 'string') {
    if (input.length > MAX_SESSION_JSON) return { ok: false, error: 'The session file is too large.' };
    try {
      value = JSON.parse(input);
    } catch {
      return { ok: false, error: 'The session file is not valid JSON.' };
    }
  }
  if (!isPlainObject(value)) return { ok: false, error: 'A session must be a JSON object.' };
  const allowed = new Set(['format', 'version', 'savedAt', 'file', 'baseAddress', 'architecture', 'notes', 'bookmarks', 'templates', 'findings']);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) return { ok: false, error: `The session has an unknown key '${key}'.` };
  }
  if (value.format !== SESSION_FORMAT) return { ok: false, error: `Not an XZvac Hex Analyser session (format must be "${SESSION_FORMAT}").` };
  if (value.version !== SESSION_VERSION) {
    return { ok: false, error: `Unsupported session version ${JSON.stringify(value.version)}; this build reads version ${SESSION_VERSION}.` };
  }
  if (typeof value.savedAt !== 'string' || value.savedAt.length > 40 || Number.isNaN(Date.parse(value.savedAt))) {
    return { ok: false, error: 'savedAt must be an ISO date string.' };
  }
  const ref = cleanFileRef(value.file);
  if (!ref.ok) return { ok: false, error: ref.error };
  let baseAddress: number | null = null;
  if (value.baseAddress !== null && value.baseAddress !== undefined) {
    if (typeof value.baseAddress !== 'number' || !Number.isSafeInteger(value.baseAddress) || value.baseAddress < 0) {
      return { ok: false, error: 'baseAddress must be null or a non-negative whole number.' };
    }
    baseAddress = value.baseAddress;
  } else if (value.baseAddress === undefined) {
    return { ok: false, error: "The session is missing 'baseAddress'." };
  }
  if (typeof value.architecture !== 'string' || value.architecture.length > MAX_SESSION_ARCH || hasControl(value.architecture)) {
    return { ok: false, error: `architecture must be a string of at most ${MAX_SESSION_ARCH} characters.` };
  }
  if (typeof value.notes !== 'string' || value.notes.length > MAX_SESSION_NOTES) {
    return { ok: false, error: `notes must be a string of at most ${MAX_SESSION_NOTES} characters.` };
  }
  if (!Array.isArray(value.bookmarks) || value.bookmarks.length > MAX_BOOKMARKS) {
    return { ok: false, error: `bookmarks must be a list of at most ${MAX_BOOKMARKS} entries.` };
  }
  const bookmarks: Bookmark[] = [];
  const ids = new Set<string>();
  for (let i = 0; i < value.bookmarks.length; i++) {
    const checked = validateBookmark(value.bookmarks[i]);
    if (!checked.ok) return { ok: false, error: `bookmarks[${i}] ${checked.error}.` };
    if (ids.has(checked.bookmark.id)) return { ok: false, error: `bookmarks[${i}] repeats id '${checked.bookmark.id}'.` };
    ids.add(checked.bookmark.id);
    bookmarks.push(checked.bookmark);
  }
  if (!Array.isArray(value.templates) || value.templates.length > MAX_SESSION_TEMPLATES) {
    return { ok: false, error: `templates must be a list of at most ${MAX_SESSION_TEMPLATES} templates.` };
  }
  const templates: StructureTemplate[] = [];
  for (let i = 0; i < value.templates.length; i++) {
    const checked = parseTemplate(value.templates[i]);
    if (!checked.ok) return { ok: false, error: `templates[${i}]: ${checked.error}` };
    templates.push(checked.template);
  }
  if (!Array.isArray(value.findings) || value.findings.length > MAX_SESSION_FINDINGS) {
    return { ok: false, error: `findings must be a list of at most ${MAX_SESSION_FINDINGS} entries.` };
  }
  const findings: Finding[] = [];
  for (let i = 0; i < value.findings.length; i++) {
    const checked = validateFinding(value.findings[i], i);
    if (!checked.ok) return { ok: false, error: `${checked.error}.` };
    findings.push(checked.finding);
  }
  return {
    ok: true,
    session: {
      format: SESSION_FORMAT,
      version: SESSION_VERSION,
      savedAt: value.savedAt,
      file: ref.file,
      baseAddress,
      architecture: value.architecture,
      notes: value.notes,
      bookmarks,
      templates,
      findings,
    },
  };
}

/** The default session file name for an opened file: `<name>.hexsession.json`. */
export function sessionFileNameFor(name: string): string {
  const clean = (name || 'file').replace(/[/\\:*?"<>|\u0000-\u001f\u007f]/g, '_').trim() || 'file';
  const room = MAX_SESSION_FILE_NAME - SESSION_EXT.length;
  return (clean.length > room ? clean.slice(0, room) : clean) + SESSION_EXT;
}

/** Incremental SHA-256 over a ByteSource in fixed-size chunks. */
export async function sha256Source(source: ByteSource, chunkSize = SESSION_CHUNK, onProgress?: (done: number, total: number) => void): Promise<string> {
  const hash = new Sha256();
  const total = source.length;
  const step = Math.max(64, Math.min(SESSION_CHUNK, Math.floor(chunkSize) || SESSION_CHUNK));
  let at = 0;
  while (at < total) {
    const end = Math.min(total, at + step);
    const bytes = await source.read(at, end);
    if (bytes.length === 0) throw new Error('The file could not be read completely.');
    hash.update(bytes);
    at += bytes.length;
    if (onProgress) onProgress(at, total);
  }
  return hash.hex();
}

export interface SessionCheck {
  /** True when both size and SHA-256 match the recorded values. */
  matches: boolean;
  sizeMatches: boolean;
  hashMatches: boolean;
  actualSize: number;
  actualSha256: string;
  /** Plain-language warning to show the user when the file differs. */
  warning?: string;
}

export async function verifySessionFile(session: Pick<HexSession, 'file'>, source: ByteSource, onProgress?: (done: number, total: number) => void): Promise<SessionCheck> {
  const actualSize = source.length;
  const actualSha256 = await sha256Source(source, SESSION_CHUNK, onProgress);
  const sizeMatches = actualSize === session.file.size;
  const hashMatches = actualSha256 === session.file.sha256;
  const matches = sizeMatches && hashMatches;
  const check: SessionCheck = { matches, sizeMatches, hashMatches, actualSize, actualSha256 };
  if (!matches) {
    check.warning = `This session was saved for a different file: it recorded ${session.file.size} bytes with SHA-256 ${session.file.sha256.slice(0, 12)}…, but the open file is ${actualSize} bytes with SHA-256 ${actualSha256.slice(0, 12)}…. Bookmarks, notes, templates and findings were loaded, but offsets and addresses may not match.`;
  }
  return check;
}

export { templateToObject };
