/**
 * Structure templates: a small declarative layout applied at a file offset.
 * v2 adds nested/repeated structs, bitfields, pointers, string encodings,
 * enums and simple conditions based on earlier fields. Still strict JSON data:
 * no expressions and no code.
 */

export const TEMPLATE_TYPES = [
  'u8', 'i8', 'u16', 'i16', 'u24', 'i24', 'u32', 'i32', 'u64', 'i64', 'f32', 'f64', 'bytes', 'string',
  'pointer', 'bitfield', 'struct',
] as const;

export type TemplateType = (typeof TEMPLATE_TYPES)[number];
export type StringEncoding = 'ascii' | 'utf-8' | 'utf-16le' | 'utf-16be';

const FIXED_SIZE: Record<Exclude<TemplateType, 'bytes' | 'string' | 'pointer' | 'bitfield' | 'struct'>, number> = {
  u8: 1, i8: 1, u16: 2, i16: 2, u24: 3, i24: 3, u32: 4, i32: 4, u64: 8, i64: 8, f32: 4, f64: 8,
};
const INT_TYPES = new Set<TemplateType>(['u8', 'i8', 'u16', 'i16', 'u24', 'i24', 'u32', 'i32', 'u64', 'i64']);
const ENCODINGS: StringEncoding[] = ['ascii', 'utf-8', 'utf-16le', 'utf-16be'];

export const MAX_TEMPLATE_FIELDS = 256;
export const MAX_TEMPLATE_NESTED_FIELDS = 4096;
export const MAX_TEMPLATE_FIELD_LENGTH = 64 * 1024;
export const MAX_TEMPLATE_BYTES = 1024 * 1024;
export const MAX_TEMPLATE_JSON = 256 * 1024;
export const MAX_TEMPLATE_COUNT = 1024;
export const MAX_TEMPLATE_DEPTH = 8;

export interface TemplateWhen {
  field: string;
  equals?: string | number;
  min?: number;
  max?: number;
}

export interface TemplateBit {
  name: string;
  width: number;
}

export interface TemplateField {
  name: string;
  type: TemplateType;
  length?: number;
  encoding?: StringEncoding;
  count?: number;
  fields?: TemplateField[];
  bits?: TemplateBit[];
  enum?: Record<string, number>;
  when?: TemplateWhen;
  /** For pointer fields: optional base address subtracted from the pointer value when resolving a target. */
  base?: number;
}

export interface StructureTemplate {
  name: string;
  endian: 'little' | 'big';
  fields: TemplateField[];
  /** Maximum declared size in bytes (sum of all fields). */
  size: number;
}

export type TemplateParse = { ok: true; template: StructureTemplate } | { ok: false; error: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function badText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return 'must be a string';
  const s = value.trim();
  if (!s) return 'must not be empty';
  if (s.length > max) return `must be at most ${max} characters`;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return 'must not contain control characters';
  }
  return undefined;
}

function parseWhen(raw: unknown, where: string): { ok: true; when: TemplateWhen } | { ok: false; error: string } {
  if (!isPlainObject(raw)) return { ok: false, error: `${where} when must be an object.` };
  for (const k of Object.keys(raw)) {
    if (k !== 'field' && k !== 'equals' && k !== 'min' && k !== 'max') return { ok: false, error: `${where} when has an unknown key '${k}'.` };
  }
  const fErr = badText(raw.field, 64);
  if (fErr) return { ok: false, error: `${where} when.field ${fErr}.` };
  const when: TemplateWhen = { field: (raw.field as string).trim() };
  if (raw.equals !== undefined) {
    if (typeof raw.equals === 'number') {
      if (!Number.isFinite(raw.equals)) return { ok: false, error: `${where} when.equals must be a finite number or text.` };
      when.equals = raw.equals;
    } else if (typeof raw.equals === 'string') {
      if (raw.equals.length > 80 || /[\u0000-\u001f\u007f]/.test(raw.equals)) return { ok: false, error: `${where} when.equals text is not valid.` };
      when.equals = raw.equals;
    } else return { ok: false, error: `${where} when.equals must be a number or string.` };
  }
  for (const key of ['min', 'max'] as const) {
    const v = raw[key];
    if (v === undefined) continue;
    if (typeof v !== 'number' || !Number.isFinite(v)) return { ok: false, error: `${where} when.${key} must be a finite number.` };
    when[key] = v;
  }
  if (when.equals === undefined && when.min === undefined && when.max === undefined) return { ok: false, error: `${where} when needs equals, min or max.` };
  if (when.min !== undefined && when.max !== undefined && when.min > when.max) return { ok: false, error: `${where} when.min cannot exceed when.max.` };
  return { ok: true, when };
}

function parseEnum(raw: unknown, where: string): { ok: true; map: Record<string, number> } | { ok: false; error: string } {
  if (!isPlainObject(raw)) return { ok: false, error: `${where} enum must be an object mapping labels to integer values.` };
  const entries = Object.entries(raw);
  if (entries.length > 128) return { ok: false, error: `${where} enum can have at most 128 labels.` };
  const map: Record<string, number> = {};
  for (const [label, val] of entries) {
    if (badText(label, 60)) return { ok: false, error: `${where} enum label is not valid.` };
    if (typeof val !== 'number' || !Number.isSafeInteger(val)) return { ok: false, error: `${where} enum value for '${label}' must be an integer.` };
    map[label] = val;
  }
  return { ok: true, map };
}

function parseBits(raw: unknown, length: number, where: string): { ok: true; bits: TemplateBit[] } | { ok: false; error: string } {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 64) return { ok: false, error: `${where} bits must be a list of 1-64 entries.` };
  const bits: TemplateBit[] = [];
  const names = new Set<string>();
  let total = 0;
  for (let i = 0; i < raw.length; i++) {
    const b = raw[i];
    if (!isPlainObject(b)) return { ok: false, error: `${where} bits[${i}] must be an object.` };
    for (const k of Object.keys(b)) if (k !== 'name' && k !== 'width') return { ok: false, error: `${where} bits[${i}] has unknown key '${k}'.` };
    const err = badText(b.name, 64);
    if (err) return { ok: false, error: `${where} bits[${i}] name ${err}.` };
    const name = (b.name as string).trim();
    if (names.has(name)) return { ok: false, error: `${where} bit name '${name}' is used more than once.` };
    names.add(name);
    if (typeof b.width !== 'number' || !Number.isSafeInteger(b.width) || b.width < 1 || b.width > 64) return { ok: false, error: `${where} bits[${i}] width must be 1-64.` };
    total += b.width;
    bits.push({ name, width: b.width });
  }
  if (total > length * 8) return { ok: false, error: `${where} bit widths total ${total}, more than ${length * 8}.` };
  return { ok: true, bits };
}

/** Validate one field, returning a canonical copy. */
export function parseTemplateField(raw: unknown, where: string, depth = 0): { ok: true; field: TemplateField } | { ok: false; error: string } {
  if (depth > MAX_TEMPLATE_DEPTH) return { ok: false, error: `${where} is nested too deeply (limit ${MAX_TEMPLATE_DEPTH}).` };
  if (!isPlainObject(raw)) return { ok: false, error: `${where} must be an object.` };
  const allowed = ['name', 'type', 'length', 'encoding', 'count', 'fields', 'bits', 'enum', 'when', 'base'];
  for (const key of Object.keys(raw)) {
    if (!allowed.includes(key)) return { ok: false, error: `${where} has an unknown key '${key}'. Only ${allowed.join(', ')} are allowed; expressions and code are not supported.` };
  }
  const nameErr = badText(raw.name, 64);
  if (nameErr) return { ok: false, error: `${where} name ${nameErr}.` };
  const name = (raw.name as string).trim();
  if (typeof raw.type !== 'string' || !(TEMPLATE_TYPES as readonly string[]).includes(raw.type)) {
    return { ok: false, error: `${where} type ${JSON.stringify(raw.type)} is not supported. Use one of: ${TEMPLATE_TYPES.join(', ')}.` };
  }
  const type = raw.type as TemplateType;
  const field: TemplateField = { name, type };
  let length: number | undefined;
  if (type === 'bytes' || type === 'string') {
    const len = raw.length;
    if (typeof len !== 'number' || !Number.isSafeInteger(len) || len < 1 || len > MAX_TEMPLATE_FIELD_LENGTH) {
      return { ok: false, error: `${where} (${name}) of type ${type} needs an integer length from 1 to ${MAX_TEMPLATE_FIELD_LENGTH}.` };
    }
    length = len;
  } else if (type === 'pointer') {
    if (raw.length !== 4 && raw.length !== 8) return { ok: false, error: `${where} (${name}) pointer needs length 4 or 8.` };
    length = raw.length;
  } else if (type === 'bitfield') {
    if (typeof raw.length !== 'number' || !Number.isSafeInteger(raw.length) || raw.length < 1 || raw.length > 8) {
      return { ok: false, error: `${where} (${name}) bitfield needs length 1-8 (bytes).` };
    }
    length = raw.length;
  } else if (type === 'struct') {
    if (raw.length !== undefined) return { ok: false, error: `${where} (${name}) of type struct must not have a length.` };
  } else {
    if (raw.length !== undefined) return { ok: false, error: `${where} (${name}) has a fixed-size type (${type}) and must not have a length.` };
  }
  if (length !== undefined) field.length = length;

  if (raw.encoding !== undefined) {
    if (type !== 'string') return { ok: false, error: `${where} (${name}) encoding is only valid for string fields.` };
    if (typeof raw.encoding !== 'string' || !ENCODINGS.includes(raw.encoding as StringEncoding)) {
      return { ok: false, error: `${where} (${name}) encoding must be ascii, utf-8, utf-16le or utf-16be.` };
    }
    field.encoding = raw.encoding as StringEncoding;
  }
  if (raw.count !== undefined) {
    if (type === 'bitfield') return { ok: false, error: `${where} (${name}) bitfield cannot use count; define another bitfield.` };
    if (typeof raw.count !== 'number' || !Number.isSafeInteger(raw.count) || raw.count < 1 || raw.count > MAX_TEMPLATE_COUNT) {
      return { ok: false, error: `${where} (${name}) count must be an integer 1..${MAX_TEMPLATE_COUNT}.` };
    }
    if (raw.count !== 1) field.count = raw.count;
  }
  if (raw.fields !== undefined) {
    if (type !== 'struct') return { ok: false, error: `${where} (${name}) fields is only valid for struct fields.` };
    if (!Array.isArray(raw.fields) || raw.fields.length < 1 || raw.fields.length > MAX_TEMPLATE_NESTED_FIELDS) {
      return { ok: false, error: `${where} (${name}) fields must be a list of 1-${MAX_TEMPLATE_NESTED_FIELDS} fields.` };
    }
    const nested: TemplateField[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < raw.fields.length; i++) {
      const parsed = parseTemplateField(raw.fields[i], `${where} (${name}) field ${i + 1}`, depth + 1);
      if (!parsed.ok) return parsed;
      if (seen.has(parsed.field.name)) return { ok: false, error: `${where} (${name}) field name '${parsed.field.name}' is used more than once.` };
      seen.add(parsed.field.name);
      nested.push(parsed.field);
    }
    field.fields = nested;
  } else if (type === 'struct') {
    return { ok: false, error: `${where} (${name}) of type struct needs a fields list.` };
  }
  if (raw.bits !== undefined) {
    if (type !== 'bitfield') return { ok: false, error: `${where} (${name}) bits is only valid for bitfield fields.` };
    const parsed = parseBits(raw.bits, length!, where);
    if (!parsed.ok) return parsed;
    field.bits = parsed.bits;
  } else if (type === 'bitfield') {
    return { ok: false, error: `${where} (${name}) bitfield needs a bits list.` };
  }
  if (raw.enum !== undefined) {
    if (!INT_TYPES.has(type) && type !== 'bitfield') return { ok: false, error: `${where} (${name}) enum is only valid for integer or bitfield fields.` };
    const parsed = parseEnum(raw.enum, where);
    if (!parsed.ok) return parsed;
    field.enum = parsed.map;
  }
  if (raw.when !== undefined) {
    const parsed = parseWhen(raw.when, where);
    if (!parsed.ok) return parsed;
    field.when = parsed.when;
  }
  if (raw.base !== undefined) {
    if (type !== 'pointer') return { ok: false, error: `${where} (${name}) base is only valid for pointer fields.` };
    if (typeof raw.base !== 'number' || !Number.isSafeInteger(raw.base) || raw.base < 0) return { ok: false, error: `${where} (${name}) base must be a non-negative safe integer.` };
    field.base = raw.base;
  }
  return { ok: true, field };
}

function fieldSizes(field: TemplateField): number {
  const count = field.count ?? 1;
  if (field.type === 'struct') return count * (field.fields ?? []).reduce((n, f) => n + fieldSizes(f), 0);
  const unit = field.length ?? FIXED_SIZE[field.type as Exclude<TemplateType, 'bytes' | 'string' | 'pointer' | 'bitfield' | 'struct'>] ?? 0;
  return unit * count;
}

export function templateFieldSize(field: TemplateField): number {
  return fieldSizes(field);
}

/** Parse and strictly validate a template object or its JSON text. */
export function parseTemplate(input: unknown): TemplateParse {
  let value: unknown = input;
  if (typeof input === 'string') {
    if (input.length > MAX_TEMPLATE_JSON) return { ok: false, error: 'The template JSON is too large.' };
    try {
      value = JSON.parse(input);
    } catch {
      return { ok: false, error: 'The template is not valid JSON.' };
    }
  }
  if (!isPlainObject(value)) return { ok: false, error: 'A template must be a JSON object with name, endian and fields.' };
  for (const key of Object.keys(value)) {
    if (key !== 'name' && key !== 'endian' && key !== 'fields') {
      return { ok: false, error: `Template has an unknown key '${key}'. Only name, endian and fields are allowed; expressions and code are not supported.` };
    }
  }
  const nameErr = badText(value.name, 80);
  if (nameErr) return { ok: false, error: `Template name ${nameErr}.` };
  const name = (value.name as string).trim();
  if (value.endian !== 'little' && value.endian !== 'big') return { ok: false, error: 'Template endian must be "little" or "big".' };
  const endian = value.endian;
  if (!Array.isArray(value.fields)) return { ok: false, error: 'Template fields must be a list.' };
  if (value.fields.length < 1) return { ok: false, error: 'A template needs at least one field.' };
  if (value.fields.length > MAX_TEMPLATE_FIELDS) return { ok: false, error: `A template can have at most ${MAX_TEMPLATE_FIELDS} fields.` };
  const fields: TemplateField[] = [];
  const seen = new Set<string>();
  let size = 0;
  let nestedBudget = 0;
  for (let i = 0; i < value.fields.length; i++) {
    const parsed = parseTemplateField(value.fields[i], `Field ${i + 1}`);
    if (!parsed.ok) return parsed;
    const field = parsed.field;
    if (seen.has(field.name)) return { ok: false, error: `Field name '${field.name}' is used more than once.` };
    seen.add(field.name);
    const len = fieldSizes(field);
    if (!Number.isSafeInteger(len) || len < 1) return { ok: false, error: `Field '${field.name}' has no size.` };
    size += len;
    if (size > MAX_TEMPLATE_BYTES) return { ok: false, error: `The template is larger than ${MAX_TEMPLATE_BYTES} bytes.` };
    const countLeaves = (f: TemplateField): number => f.type === 'struct' ? (f.fields ?? []).reduce((n, x) => n + countLeaves(x), 0) * (f.count ?? 1) : (f.count ?? 1) * (f.type === 'bitfield' ? Math.max(1, f.bits?.length ?? 1) : 1);
    nestedBudget += countLeaves(field);
    if (nestedBudget > MAX_TEMPLATE_NESTED_FIELDS) return { ok: false, error: `A template can expand to at most ${MAX_TEMPLATE_NESTED_FIELDS} fields.` };
    fields.push(field);
  }
  // Validate that every conditional refers to a previously declared field/bit.
  const declared = new Set<string>();
  const visit = (list: TemplateField[], prefix: string): string | undefined => {
    for (const f of list) {
      const path = prefix ? `${prefix}.${f.name}` : f.name;
      if (f.when && !declared.has(f.when.field)) {
        return `Field '${path}' uses condition on '${f.when.field}', which is not a previously declared field.`;
      }
      if (f.type === 'struct') {
        declared.add(f.name);
        declared.add(path);
        const err = visit(f.fields ?? [], path);
        if (err) return err;
      } else if (f.type === 'bitfield') {
        declared.add(f.name);
        declared.add(path);
        for (const bit of f.bits ?? []) {
          declared.add(bit.name);
          declared.add(`${path}.${bit.name}`);
        }
      } else {
        declared.add(f.name);
        declared.add(path);
      }
    }
    return undefined;
  };
  const whenErr = visit(fields, '');
  if (whenErr) return { ok: false, error: whenErr };
  return { ok: true, template: { name, endian, fields, size } };
}

/** Canonical plain-JSON form stored in session files. */
export function templateToObject(template: StructureTemplate): { name: string; endian: 'little' | 'big'; fields: TemplateField[] } {
  const clean = (f: TemplateField): TemplateField => {
    const out: TemplateField = { name: f.name, type: f.type };
    if (f.length !== undefined) out.length = f.length;
    if (f.encoding !== undefined) out.encoding = f.encoding;
    if (f.count !== undefined) out.count = f.count;
    if (f.fields !== undefined) out.fields = f.fields.map(clean);
    if (f.bits !== undefined) out.bits = f.bits.map((b) => ({ name: b.name, width: b.width }));
    if (f.enum !== undefined) out.enum = { ...f.enum };
    if (f.when !== undefined) out.when = { ...f.when };
    if (f.base !== undefined) out.base = f.base;
    return out;
  };
  return { name: template.name, endian: template.endian, fields: template.fields.map(clean) };
}

export function templateToJson(template: StructureTemplate, pretty = true): string {
  return JSON.stringify(templateToObject(template), null, pretty ? 2 : 0);
}

export interface TemplateValue {
  name: string;
  type: TemplateType;
  /** Absolute file offset of the first byte of this field. */
  offset: number;
  /** Declared byte size of the field. */
  size: number;
  /** Display text, or an em dash when the field runs past the end of the file. */
  display: string;
  /** Uppercase hex of the raw bytes for bytes/string fields (absent when it does not fit). */
  hex?: string;
  /** Resolved target offset for pointer fields, when known. */
  targetOffset?: number;
  /** Enum label when a value matched. */
  enumLabel?: string;
}

export interface TemplateApplication {
  template: string;
  endian: 'little' | 'big';
  /** File offset the template was applied at. */
  offset: number;
  /** Actual bytes consumed by fields whose conditions matched. */
  size: number;
  /** True when any field (or part of it) lies beyond the end of the bytes supplied. */
  truncated: boolean;
  fields: TemplateValue[];
}

function spaced(bytes: Uint8Array, cap: number): string {
  const n = Math.min(bytes.length, cap);
  const parts: string[] = [];
  for (let i = 0; i < n; i++) parts.push(bytes[i]!.toString(16).toUpperCase().padStart(2, '0'));
  if (bytes.length > cap) parts.push(`\u2026 (${bytes.length} bytes)`);
  return parts.join(' ');
}

function stringDisplay(bytes: Uint8Array): string {
  let end = bytes.length;
  while (end > 0 && bytes[end - 1] === 0) end--;
  const body = bytes.subarray(0, end);
  let text = '';
  try {
    text = new TextDecoder('utf-8', { fatal: false }).decode(body);
  } catch {
    text = '';
    for (const b of body) text += String.fromCharCode(b);
  }
  let out = '';
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    out += c < 0x20 || c === 0x7f ? '\u00b7' : ch;
    if (out.length > 80) {
      out = out.slice(0, 80) + '\u2026';
      break;
    }
  }
  return out || '(empty)';
}

function decodeString(bytes: Uint8Array, encoding: StringEncoding | undefined): string {
  if (!encoding || encoding === 'utf-8') return stringDisplay(bytes);
  if (encoding === 'ascii') {
    let end = bytes.length;
    while (end > 0 && bytes[end - 1] === 0) end--;
    let out = '';
    for (let i = 0; i < end; i++) {
      const c = bytes[i]!;
      out += c >= 0x20 && c < 0x7f ? String.fromCharCode(c) : c < 0x20 ? '\u00b7' : '\uFFFD';
    }
    return out || '(empty)';
  }
  const le = encoding === 'utf-16le';
  let end = bytes.length;
  while (end >= 2 && bytes[end - 1] === 0 && bytes[end - 2] === 0) end -= 2;
  let out = '';
  for (let i = 0; i + 2 <= end; i += 2) {
    const c = le ? bytes[i]! | (bytes[i + 1]! << 8) : (bytes[i]! << 8) | bytes[i + 1]!;
    out += c === 0 ? '\u00b7' : c >= 0x20 && c !== 0x7f ? String.fromCharCode(c) : '\uFFFD';
  }
  return out || '(empty)';
}

function enumLabelFor(field: TemplateField, value: number): string | undefined {
  if (!field.enum) return undefined;
  for (const [label, val] of Object.entries(field.enum)) if (val === value) return label;
  return undefined;
}

function whenMatches(when: TemplateWhen | undefined, values: Map<string, number | string>): boolean {
  if (!when) return true;
  const raw = values.get(when.field);
  if (raw === undefined) return false;
  if (when.equals !== undefined) {
    if (typeof when.equals === 'number') {
      if (typeof raw !== 'number' || raw !== when.equals) return false;
    } else if (String(raw) !== when.equals) return false;
  }
  if (when.min !== undefined && (typeof raw !== 'number' || raw < when.min)) return false;
  if (when.max !== undefined && (typeof raw !== 'number' || raw > when.max)) return false;
  return true;
}

function unsignedLE(bytes: Uint8Array, at: number, size: number, little: boolean): bigint {
  let v = 0n;
  if (little) for (let i = size - 1; i >= 0; i--) v = (v << 8n) | BigInt(bytes[at + i]!);
  else for (let i = 0; i < size; i++) v = (v << 8n) | BigInt(bytes[at + i]!);
  return v;
}

interface ApplyCtx {
  bytes: Uint8Array;
  lazy: boolean;
  fileOffset: number;
  cursor: number;
  truncated: boolean;
  fields: TemplateValue[];
  values: Map<string, number | string>;
  depth: number;
}

function applyField(ctx: ApplyCtx, field: TemplateField, name: string, recordName?: string): void {
  if (ctx.depth > MAX_TEMPLATE_DEPTH + 2) return;
  if (!whenMatches(field.when, ctx.values)) return;
  const little = ctx.lazy;
  const count = field.count ?? 1;
  if (field.type === 'struct') {
    ctx.depth++;
    for (let c = 0; c < count; c++) {
      const prefix = count > 1 ? `${name}[${c}]` : name;
      for (const sub of field.fields ?? []) {
        applyField(ctx, sub, `${prefix}.${sub.name}`, `${(recordName ? recordName + '.' : '')}${sub.name}`);
      }
    }
    ctx.depth--;
    return;
  }
  for (let c = 0; c < count; c++) {
    const outName = count > 1 ? `${name}[${c}]` : name;
    const size = field.length ?? FIXED_SIZE[field.type as Exclude<TemplateType, 'bytes' | 'string' | 'pointer' | 'bitfield' | 'struct'>] ?? 0;
    const at = ctx.cursor;
    if (size < 1) continue;
    if (at + size > ctx.bytes.length) {
      ctx.truncated = true;
      ctx.cursor += size;
      ctx.fields.push({ name: outName, type: field.type, offset: ctx.fileOffset + at, size, display: '\u2014' });
      continue;
    }
    ctx.cursor += size;
    const abs = ctx.fileOffset + at;
    const bytes = ctx.bytes.subarray(at, at + size);
    const view = new DataView(ctx.bytes.buffer, ctx.bytes.byteOffset, ctx.bytes.byteLength);
    const setVal = (v: number | string): void => {
      if (recordName) ctx.values.set(recordName, v);
      ctx.values.set(field.name, v);
      ctx.values.set(outName, v);
    };
    const pushInt = (v: number, width: number, signedHex = false): void => {
      const label = field.type === 'bitfield' ? undefined : enumLabelFor(field, v);
      const rawHex = signedHex ? BigInt.asUintN(size * 8, BigInt(v)).toString(16).toUpperCase().padStart(width, '0') : (v >>> 0).toString(16).toUpperCase().padStart(width, '0');
      const value: TemplateValue = { name: outName, type: field.type, offset: abs, size, display: `${signedHex ? `${v} (0x${rawHex})` : `0x${rawHex} (${v})`}${label ? ` [${label}]` : ''}` };
      if (label) value.enumLabel = label;
      setVal(v);
      ctx.fields.push(value);
    };
    switch (field.type) {
      case 'u8': pushInt(view.getUint8(at), 2); break;
      case 'i8': { const v = view.getInt8(at); pushInt(v, 2, true); break; }
      case 'u16': { const v = view.getUint16(at, little); pushInt(v, 4); break; }
      case 'i16': { const v = view.getInt16(at, little); pushInt(v, 4, true); break; }
      case 'u32': { const v = view.getUint32(at, little); pushInt(v, 8); break; }
      case 'i32': { const v = view.getInt32(at, little); pushInt(v, 8, true); break; }
      case 'u24': {
        const v = little ? view.getUint8(at) | (view.getUint8(at + 1) << 8) | (view.getUint8(at + 2) << 16) : (view.getUint8(at) << 16) | (view.getUint8(at + 1) << 8) | view.getUint8(at + 2);
        pushInt(v >>> 0, 6);
        break;
      }
      case 'i24': {
        let raw = little ? view.getUint8(at) | (view.getUint8(at + 1) << 8) | (view.getUint8(at + 2) << 16) : (view.getUint8(at) << 16) | (view.getUint8(at + 1) << 8) | view.getUint8(at + 2);
        raw >>>= 0;
        const v = raw & 0x800000 ? raw - 0x1000000 : raw;
        pushInt(v, 6, true);
        break;
      }
      case 'u64': {
        const v = view.getBigUint64(at, little);
        const safe = v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : undefined;
        const label = field.enum ? enumLabelFor(field, safe ?? Number.MAX_SAFE_INTEGER + 1) : undefined;
        if (safe !== undefined) setVal(safe);
        ctx.fields.push({ name: outName, type: field.type, offset: abs, size, display: `0x${v.toString(16).toUpperCase().padStart(16, '0')} (${v.toString()})${label ? ` [${label}]` : ''}` });
        break;
      }
      case 'i64': {
        const v = view.getBigInt64(at, little);
        const raw = BigInt.asUintN(64, v).toString(16).toUpperCase().padStart(16, '0');
        const safe = v >= BigInt(Number.MIN_SAFE_INTEGER) && v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : undefined;
        if (safe !== undefined) setVal(safe);
        ctx.fields.push({ name: outName, type: field.type, offset: abs, size, display: `${v.toString()} (0x${raw})` });
        break;
      }
      case 'f32': {
        const v = view.getFloat32(at, little);
        setVal(Number.isFinite(v) ? v : String(v));
        ctx.fields.push({ name: outName, type: field.type, offset: abs, size, display: String(v) });
        break;
      }
      case 'f64': {
        const v = view.getFloat64(at, little);
        setVal(Number.isFinite(v) ? v : String(v));
        ctx.fields.push({ name: outName, type: field.type, offset: abs, size, display: String(v) });
        break;
      }
      case 'bytes': {
        const value: TemplateValue = { name: outName, type: field.type, offset: abs, size, display: spaced(bytes, 64) };
        if (bytes.length <= 1024) value.hex = spaced(bytes, bytes.length);
        setVal(bytes.length <= 8 ? `0x${spaced(bytes, bytes.length).replace(/ /g, '')}` : spaced(bytes, 16));
        ctx.fields.push(value);
        break;
      }
      case 'string': {
        const value: TemplateValue = { name: outName, type: field.type, offset: abs, size, display: decodeString(bytes, field.encoding) };
        if (bytes.length <= 1024) value.hex = spaced(bytes, bytes.length);
        setVal(decodeString(bytes, field.encoding));
        ctx.fields.push(value);
        break;
      }
      case 'pointer': {
        const big = size === 8 ? view.getBigUint64(at, little) : BigInt(view.getUint32(at, little));
        const safe = big <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(big) : undefined;
        let targetOffset: number | undefined;
        if (safe !== undefined) {
          if (field.base !== undefined && safe >= field.base) targetOffset = safe - field.base;
          else if (field.base === undefined && safe < ctx.bytes.length) targetOffset = ctx.fileOffset + safe;
        }
        const hexText = '0x' + big.toString(16).toUpperCase().padStart(size * 2, '0');
        const value: TemplateValue = { name: outName, type: field.type, offset: abs, size, display: `${hexText}${targetOffset !== undefined ? ` -> 0x${targetOffset.toString(16).toUpperCase()}` : ' (unresolved)'}` };
        if (targetOffset !== undefined) value.targetOffset = targetOffset;
        if (safe !== undefined) setVal(safe);
        ctx.fields.push(value);
        break;
      }
      case 'bitfield': {
        const big = unsignedLE(ctx.bytes, at, size, little);
        const totalBits = size * 8;
        let bitPos = little ? 0 : totalBits - 1;
        for (const bit of field.bits ?? []) {
          const rawBits = (big >> BigInt(bitPos)) & ((1n << BigInt(bit.width)) - 1n);
          const v = Number(rawBits);
          const value: TemplateValue = { name: `${outName}.${bit.name}`, type: 'bitfield', offset: abs, size, display: `0x${v.toString(16).toUpperCase()} (${v})` };
          const enumVal = field.enum ? enumLabelFor(field, v) : undefined;
          if (enumVal) {
            value.display += ` [${enumVal}]`;
            value.enumLabel = enumVal;
          }
          setVal(v);
          ctx.values.set(`${outName}.${bit.name}`, v);
          if (recordName) ctx.values.set(`${recordName}.${bit.name}`, v);
          ctx.fields.push(value);
          bitPos += little ? bit.width : -bit.width;
        }
        break;
      }
    }
  }
}

/**
 * Apply a validated template. `bytesAtOffset` must begin at the application
 * offset and contain as many bytes as are available there; `fileOffset` is
 * echoed in the result and added to each field offset.
 */
export function applyTemplate(bytesAtOffset: Uint8Array, template: StructureTemplate, fileOffset = 0): TemplateApplication {
  if (!Number.isSafeInteger(fileOffset) || fileOffset < 0) throw new Error('Template offset must be a non-negative whole number.');
  const ctx: ApplyCtx = {
    bytes: bytesAtOffset,
    lazy: template.endian === 'little',
    fileOffset,
    cursor: 0,
    truncated: false,
    fields: [],
    values: new Map<string, number | string>(),
    depth: 0,
  };
  for (const field of template.fields) applyField(ctx, field, field.name, field.name);
  return { template: template.name, endian: template.endian, offset: fileOffset, size: ctx.cursor, truncated: ctx.truncated, fields: ctx.fields };
}
