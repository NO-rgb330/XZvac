import { hex, type InfoTable } from './core';

const WASM_OP: Record<number, [string, string]> = {
  0x00: ['unreachable', ''], 0x01: ['nop', ''], 0x02: ['block', 'block'], 0x03: ['loop', 'block'], 0x04: ['if', 'block'],
  0x05: ['else', ''], 0x0b: ['end', ''], 0x0c: ['br', 'uleb'], 0x0d: ['br_if', 'uleb'], 0x0e: ['br_table', 'brtable'],
  0x0f: ['return', ''], 0x10: ['call', 'uleb'], 0x11: ['call_indirect', 'typeidx'], 0x1a: ['drop', ''], 0x1b: ['select', ''],
  0x20: ['local.get', 'uleb'], 0x21: ['local.set', 'uleb'], 0x22: ['local.tee', 'uleb'], 0x23: ['global.get', 'uleb'],
  0x24: ['global.set', 'uleb'], 0x28: ['i32.load', 'memarg'], 0x29: ['i64.load', 'memarg'], 0x2a: ['f32.load', 'memarg'],
  0x2b: ['f64.load', 'memarg'], 0x36: ['i32.store', 'memarg'], 0x37: ['i64.store', 'memarg'], 0x38: ['f32.store', 'memarg'],
  0x39: ['f64.store', 'memarg'], 0x3f: ['memory.size', 'zero'], 0x40: ['memory.grow', 'zero'], 0x41: ['i32.const', 'sleb'],
  0x42: ['i64.const', 'sleb'], 0x43: ['f32.const', 'f32'], 0x44: ['f64.const', 'f64'], 0xd0: ['ref.null', 'type'],
  0xd1: ['ref.is_null', ''], 0xd2: ['ref.func', 'uleb'], 0xfc: ['misc', 'misc'], 0xfd: ['simd', 'simd'],
};
const WASM_NUM: Record<number, string> = {
  0x45: 'i32.eqz', 0x46: 'i32.eq', 0x47: 'i32.ne', 0x48: 'i32.lt_s', 0x49: 'i32.lt_u', 0x4a: 'i32.gt_s', 0x4b: 'i32.gt_u',
  0x4c: 'i32.le_s', 0x4d: 'i32.le_u', 0x4e: 'i32.ge_s', 0x4f: 'i32.ge_u', 0x50: 'i64.eqz', 0x51: 'i64.eq', 0x52: 'i64.ne',
  0x53: 'i64.lt_s', 0x54: 'i64.lt_u', 0x55: 'i64.gt_s', 0x56: 'i64.gt_u', 0x57: 'i64.le_s', 0x58: 'i64.le_u',
  0x59: 'i64.ge_s', 0x5a: 'i64.ge_u', 0x5b: 'f32.eq', 0x5c: 'f32.ne', 0x5d: 'f32.lt', 0x5e: 'f32.gt', 0x5f: 'f32.le',
  0x60: 'f32.ge', 0x61: 'f64.eq', 0x62: 'f64.ne', 0x63: 'f64.lt', 0x64: 'f64.gt', 0x65: 'f64.le', 0x66: 'f64.ge',
  0x6a: 'i32.add', 0x6b: 'i32.sub', 0x6c: 'i32.mul', 0x6d: 'i32.div_s', 0x6e: 'i32.div_u', 0x6f: 'i32.rem_s',
  0x70: 'i32.rem_u', 0x71: 'i32.and', 0x72: 'i32.or', 0x73: 'i32.xor', 0x74: 'i32.shl', 0x75: 'i32.shr_s',
  0x76: 'i32.shr_u', 0x77: 'i32.rotl', 0x78: 'i32.rotr', 0x7c: 'i64.add', 0x7d: 'i64.sub', 0x7e: 'i64.mul',
  0x7f: 'i64.div_s', 0x80: 'i64.div_u', 0x83: 'i64.and', 0x84: 'i64.or', 0x85: 'i64.xor', 0x86: 'i64.shl',
  0x87: 'i64.shr_s', 0x88: 'i64.shr_u', 0x92: 'f32.add', 0x93: 'f32.sub', 0x94: 'f32.mul', 0x95: 'f32.div',
  0xa0: 'f64.add', 0xa1: 'f64.sub', 0xa2: 'f64.mul', 0xa3: 'f64.div',
};

function readLebAt(b: Uint8Array, at: number, end: number, signed: boolean): { value: number; next: number } | undefined {
  let value = 0;
  let shift = 0;
  let pos = at;
  for (let i = 0; i < 10 && pos < end; i++) {
    const byte = b[pos++]!;
    value |= (byte & 0x7f) << shift;
    shift += 7;
    if ((byte & 0x80) === 0) {
      if (signed && shift < 32 && byte & 0x40) value |= ~0 << shift;
      return { value: value | 0, next: pos };
    }
  }
  return undefined;
}

export function decodeWasmBody(
  code: Uint8Array,
  start: number,
  end: number,
  baseOffset: number,
  funcIndex: number,
  rows: InfoTable['rows'],
  maxRows: number,
): { truncated: boolean } {
  let p = start;
  let count = 0;
  while (p < end) {
    if (rows.length >= maxRows || count >= 400) return { truncated: true };
    const at = p;
    const op = code[p++]!;
    let name = WASM_NUM[op];
    let operand = '';
    if (!name) {
      const def = WASM_OP[op];
      if (!def) {
        name = `op_${op.toString(16).padStart(2, '0')}`;
      } else {
        name = def[0];
        const kind = def[1];
        if (kind === 'uleb' || kind === 'sleb') {
          const r = readLebAt(code, p, end, kind === 'sleb');
          if (!r) { operand = '(truncated)'; p = end; } else { operand = String(r.value); p = r.next; }
        } else if (kind === 'block' || kind === 'type') {
          if (p < end) p++;
          operand = 'type';
        } else if (kind === 'zero') {
          if (p < end) p++;
        } else if (kind === 'memarg') {
          const a = readLebAt(code, p, end, false);
          const o = a ? readLebAt(code, a.next, end, false) : undefined;
          if (a && o) { operand = `align=${1 << (a.value & 31)} offset=${o.value}`; p = o.next; } else { p = end; }
        } else if (kind === 'typeidx') {
          const a = readLebAt(code, p, end, false);
          const b2 = a ? readLebAt(code, a.next, end, false) : undefined;
          if (a && b2) { operand = `type=${a.value} table=${b2.value}`; p = b2.next; } else { p = end; }
        } else if (kind === 'brtable') {
          const n = readLebAt(code, p, end, false);
          if (n) {
            operand = `${n.value} targets`;
            p = Math.min(end, n.next + (n.value + 1) * 2);
          } else p = end;
        } else if (kind === 'f32') {
          if (p + 4 <= end) { operand = String(new DataView(code.buffer, code.byteOffset + p, 4).getFloat32(0, true)); p += 4; } else p = end;
        } else if (kind === 'f64') {
          if (p + 8 <= end) { operand = String(new DataView(code.buffer, code.byteOffset + p, 8).getFloat64(0, true)); p += 8; } else p = end;
        } else if (kind === 'misc' || kind === 'simd') {
          const sub = readLebAt(code, p, end, false);
          if (sub) { operand = `subop ${sub.value}`; p = sub.next; } else p = end;
        }
      }
    }
    rows.push({
      cells: [`func[${funcIndex}]`, hex(baseOffset + at, 8), `${name}${operand ? ` ${operand}` : ''}`],
      offset: baseOffset + at,
      length: Math.max(1, p - at),
    });
    count++;
  }
  return { truncated: false };
}
