/**
 * Structure templates: a tiny declared layout applied at a file offset.
 * Templates are strict JSON data — no expressions, no code — and every field
 * has a fixed size (bytes/string lengths are explicit integers).
 */

export const TEMPLATE_TYPES = [
  'u8', 'i8', 'u16', 'i16', 'u24', 'i24', 'u32', 'i32', 'u64', 'i64', 'f32', 'f64', 'bytes', 'string',
] as const;

export type TemplateType = (typeof TEMPLATE_TYPES)[number];

const FIXED_SIZE: Record<Exclude<TemplateType, 'bytes' | 'string'>, number> = {
  u8: 1, i8: 1, u16: 2, i16: 2, u24: 3, i24: 3, u32: 4, i32: 4, u64: 8, i64: 8, f32: 4, f64: 8,
};

export const MAX_TEMPLATE_FIELDS = 256;
export const MAX_TEMPLATE_FIELD_LENGTH = 64 * 1024;
export const MAX_TEMPLATE_BYTES = 1024 * 1024;
export const MAX_TEMPLATE_JSON = 256 * 1024;

export interface TemplateField {
  name: string;
  type: TemplateType;
  length?: number;
}

export interface StructureTemplate {
  name: string;
  endian: 'little' | 'big';
  fields: TemplateField[];
  /** Total declared size in bytes (sum of all fields). */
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

/** Validate one field, returning a canonical copy. */
export function parseTemplateField(raw: unknown, where: string): { ok: true; field: TemplateField } | { ok: false; error: string } {
  if (!isPlainObject(raw)) return { ok: false, error: `${where} must be an object.` };
  for (const key of Object.keys(raw)) {
    if (key !== 'name' && key !== 'type' && key !== 'length') {
      return { ok: false, error: `${where} has an unknown key '${key}'. Only name, type and length are allowed; expressions and code are not supported.` };
    }
  }
  const nameErr = badText(raw.name, 64);
  if (nameErr) return { ok: false, error: `${where} name ${nameErr}.` };
  const name = (raw.name as string).trim();
  if (typeof raw.type !== 'string' || !(TEMPLATE_TYPES as readonly string[]).includes(raw.type)) {
    return { ok: false, error: `${where} type ${JSON.stringify(raw.type)} is not supported. Use one of: ${TEMPLATE_TYPES.join(', ')}.` };
  }
  const type = raw.type as TemplateType;
  const variable = type === 'bytes' || type === 'string';
  if (variable) {
    const len = raw.length;
    if (typeof len !== 'number' || !Number.isSafeInteger(len) || len < 1 || len > MAX_TEMPLATE_FIELD_LENGTH) {
      return { ok: false, error: `${where} (${name}) of type ${type} needs an integer length from 1 to ${MAX_TEMPLATE_FIELD_LENGTH}.` };
    }
    return { ok: true, field: { name, type, length: len } };
  }
  if (raw.length !== undefined) {
    return { ok: false, error: `${where} (${name}) has a fixed-size type (${type}) and must not have a length.` };
  }
  return { ok: true, field: { name, type } };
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
  if (value.endian !== 'little' && value.endian !== 'big') {
    return { ok: false, error: "Template endian must be \"little\" or \"big\"." };
  }
  const endian = value.endian;
  if (!Array.isArray(value.fields)) return { ok: false, error: 'Template fields must be a list.' };
  if (value.fields.length < 1) return { ok: false, error: 'A template needs at least one field.' };
  if (value.fields.length > MAX_TEMPLATE_FIELDS) return { ok: false, error: `A template can have at most ${MAX_TEMPLATE_FIELDS} fields.` };
  const fields: TemplateField[] = [];
  const seen = new Set<string>();
  let size = 0;
  for (let i = 0; i < value.fields.length; i++) {
    const parsed = parseTemplateField(value.fields[i], `Field ${i + 1}`);
    if (!parsed.ok) return parsed;
    const field = parsed.field;
    if (seen.has(field.name)) return { ok: false, error: `Field name '${field.name}' is used more than once.` };
    seen.add(field.name);
    const len = field.length ?? FIXED_SIZE[field.type as Exclude<TemplateType, 'bytes' | 'string'>];
    if (!Number.isSafeInteger(len) || len < 1) return { ok: false, error: `Field '${field.name}' has no size.` };
    size += len;
    if (size > MAX_TEMPLATE_BYTES) return { ok: false, error: `The template is larger than ${MAX_TEMPLATE_BYTES} bytes.` };
    fields.push(field);
  }
  return { ok: true, template: { name, endian, fields, size } };
}

/** Canonical plain-JSON form stored in session files. */
export function templateToObject(template: StructureTemplate): { name: string; endian: 'little' | 'big'; fields: TemplateField[] } {
  return {
    name: template.name,
    endian: template.endian,
    fields: template.fields.map((f) => (f.length !== undefined ? { name: f.name, type: f.type, length: f.length } : { name: f.name, type: f.type })),
  };
}

export function templateToJson(template: StructureTemplate, pretty = true): string {
  return JSON.stringify(templateToObject(template), null, pretty ? 2 : 0);
}

export function templateFieldSize(field: TemplateField): number {
  return field.length ?? FIXED_SIZE[field.type as Exclude<TemplateType, 'bytes' | 'string'>];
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
}

export interface TemplateApplication {
  template: string;
  endian: 'little' | 'big';
  /** File offset the template was applied at. */
  offset: number;
  /** Declared total size of the template. */
  size: number;
  /** True when any field (or part of it) lies beyond the end of the bytes supplied. */
  truncated: boolean;
  fields: TemplateValue[];
}

function hexSpaced(bytes: Uint8Array, cap: number): string {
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
  // Keep one line of readable text: control characters become dots.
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

/**
 * Apply a validated template. `bytesAtOffset` must begin at the application
 * offset and contain as many bytes as are available there; `fileOffset` is
 * echoed in the result and added to each field offset. Fields that do not fit
 * are shown as `—` and mark the application truncated.
 */
export function applyTemplate(bytesAtOffset: Uint8Array, template: StructureTemplate, fileOffset = 0): TemplateApplication {
  if (!Number.isSafeInteger(fileOffset) || fileOffset < 0) throw new Error('Template offset must be a non-negative whole number.');
  const little = template.endian === 'little';
  const view = new DataView(bytesAtOffset.buffer, bytesAtOffset.byteOffset, bytesAtOffset.byteLength);
  const fields: TemplateValue[] = [];
  let cursor = 0;
  let truncated = false;
  for (const field of template.fields) {
    const size = templateFieldSize(field);
    const at = cursor;
    cursor += size;
    const abs = fileOffset + at;
    if (at + size > bytesAtOffset.length) {
      truncated = true;
      fields.push({ name: field.name, type: field.type, offset: abs, size, display: '\u2014' });
      continue;
    }
    const bytes = bytesAtOffset.subarray(at, at + size);
    switch (field.type) {
      case 'u8': {
        const v = view.getUint8(at);
        fields.push({ name: field.name, type: field.type, offset: abs, size, display: `0x${v.toString(16).toUpperCase().padStart(2, '0')} (${v})` });
        break;
      }
      case 'i8': {
        const v = view.getInt8(at);
        fields.push({ name: field.name, type: field.type, offset: abs, size, display: `${v} (0x${(v & 0xff).toString(16).toUpperCase().padStart(2, '0')})` });
        break;
      }
      case 'u16':
      case 'u32': {
        const v = field.type === 'u16' ? view.getUint16(at, little) : view.getUint32(at, little);
        const width = size * 2;
        fields.push({ name: field.name, type: field.type, offset: abs, size, display: `0x${v.toString(16).toUpperCase().padStart(width, '0')} (${v})` });
        break;
      }
      case 'i16':
      case 'i32': {
        const v = field.type === 'i16' ? view.getInt16(at, little) : view.getInt32(at, little);
        const width = size * 2;
        const raw = BigInt.asUintN(size * 8, BigInt(v)).toString(16).toUpperCase().padStart(width, '0');
        fields.push({ name: field.name, type: field.type, offset: abs, size, display: `${v} (0x${raw})` });
        break;
      }
      case 'u24': {
        const v = little
          ? view.getUint8(at) | (view.getUint8(at + 1) << 8) | (view.getUint8(at + 2) << 16)
          : (view.getUint8(at) << 16) | (view.getUint8(at + 1) << 8) | view.getUint8(at + 2);
        fields.push({ name: field.name, type: field.type, offset: abs, size, display: `0x${(v >>> 0).toString(16).toUpperCase().padStart(6, '0')} (${v >>> 0})` });
        break;
      }
      case 'i24': {
        let raw = little
          ? view.getUint8(at) | (view.getUint8(at + 1) << 8) | (view.getUint8(at + 2) << 16)
          : (view.getUint8(at) << 16) | (view.getUint8(at + 1) << 8) | view.getUint8(at + 2);
        raw >>>= 0;
        const v = raw & 0x800000 ? raw - 0x1000000 : raw;
        fields.push({ name: field.name, type: field.type, offset: abs, size, display: `${v} (0x${raw.toString(16).toUpperCase().padStart(6, '0')})` });
        break;
      }
      case 'u64': {
        const v = view.getBigUint64(at, little);
        fields.push({ name: field.name, type: field.type, offset: abs, size, display: `0x${v.toString(16).toUpperCase().padStart(16, '0')} (${v.toString()})` });
        break;
      }
      case 'i64': {
        const v = view.getBigInt64(at, little);
        const raw = BigInt.asUintN(64, v).toString(16).toUpperCase().padStart(16, '0');
        fields.push({ name: field.name, type: field.type, offset: abs, size, display: `${v.toString()} (0x${raw})` });
        break;
      }
      case 'f32': {
        const v = view.getFloat32(at, little);
        fields.push({ name: field.name, type: field.type, offset: abs, size, display: Number.isFinite(v) ? String(v) : String(v) });
        break;
      }
      case 'f64': {
        const v = view.getFloat64(at, little);
        fields.push({ name: field.name, type: field.type, offset: abs, size, display: String(v) });
        break;
      }
      case 'bytes': {
        const value: TemplateValue = { name: field.name, type: field.type, offset: abs, size, display: hexSpaced(bytes, 64) };
        if (bytes.length <= 1024) value.hex = hexSpaced(bytes, bytes.length);
        fields.push(value);
        break;
      }
      case 'string': {
        const value: TemplateValue = { name: field.name, type: field.type, offset: abs, size, display: stringDisplay(bytes) };
        if (bytes.length <= 1024) value.hex = hexSpaced(bytes, bytes.length);
        fields.push(value);
        break;
      }
    }
  }
  return { template: template.name, endian: template.endian, offset: fileOffset, size: template.size, truncated, fields };
}
