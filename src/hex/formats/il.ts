/** Bounded .NET CIL method-body decoder (ECMA-335 common opcodes). */
import type { ByteSource } from '../source';
import { readAt, u16, u32 } from './core';

export interface IlInstruction {
  offset: number;
  fileOffset: number;
  opcode: number;
  name: string;
  operand: string;
  size: number;
}

export interface IlMethod {
  codeSize: number;
  maxStack: number;
  localSigToken: number;
  instructions: IlInstruction[];
  truncated: boolean;
}

interface OpDef {
  name: string;
  operand: 'none' | 'i8' | 'u8' | 'i32' | 'i64' | 'r4' | 'r8' | 'token' | 'branch8' | 'branch32' | 'switch';
}

const OPS = new Map<number, OpDef>();
function op(code: number, name: string, operand: OpDef['operand'] = 'none'): void {
  OPS.set(code, { name, operand });
}
op(0x00, 'nop');
op(0x01, 'break');
for (let i = 0; i < 4; i++) op(0x02 + i, `ldarg.${i}`);
for (let i = 0; i < 4; i++) op(0x06 + i, `ldloc.${i}`);
for (let i = 0; i < 4; i++) op(0x0a + i, `stloc.${i}`);
op(0x0e, 'ldarg.s', 'u8');
op(0x0f, 'ldarga.s', 'u8');
op(0x10, 'starg.s', 'u8');
op(0x11, 'ldloc.s', 'u8');
op(0x12, 'ldloca.s', 'u8');
op(0x13, 'stloc.s', 'u8');
op(0x14, 'ldnull');
op(0x15, 'ldc.i4.m1');
for (let i = 0; i <= 8; i++) op(0x16 + i, `ldc.i4.${i}`);
op(0x1f, 'ldc.i4.s', 'i8');
op(0x20, 'ldc.i4', 'i32');
op(0x21, 'ldc.i8', 'i64');
op(0x22, 'ldc.r4', 'r4');
op(0x23, 'ldc.r8', 'r8');
op(0x25, 'dup');
op(0x26, 'pop');
op(0x27, 'jmp', 'token');
op(0x28, 'call', 'token');
op(0x29, 'calli', 'token');
op(0x2a, 'ret');
op(0x2b, 'br.s', 'branch8');
op(0x2c, 'brfalse.s', 'branch8');
op(0x2d, 'brtrue.s', 'branch8');
const cmpNames = ['beq', 'bge', 'bgt', 'ble', 'blt', 'bne.un', 'bge.un', 'bgt.un', 'ble.un', 'blt.un'];
for (let i = 0; i < 10; i++) op(0x2e + i, `${cmpNames[i]!}.s`, 'branch8');
op(0x38, 'br', 'branch32');
op(0x39, 'brfalse', 'branch32');
op(0x3a, 'brtrue', 'branch32');
for (let i = 0; i < 10; i++) op(0x3b + i, cmpNames[i]!, 'branch32');
op(0x45, 'switch', 'switch');
const miscNames: Record<number, string> = {
  0x46: 'ldind.i1', 0x47: 'ldind.u1', 0x48: 'ldind.i2', 0x49: 'ldind.u2', 0x4a: 'ldind.i4', 0x4b: 'ldind.u4',
  0x4c: 'ldind.i8', 0x4d: 'ldind.i', 0x4e: 'ldind.r4', 0x4f: 'ldind.r8', 0x50: 'ldind.ref', 0x51: 'stind.ref',
  0x52: 'stind.i1', 0x53: 'stind.i2', 0x54: 'stind.i4', 0x55: 'stind.i8', 0x56: 'stind.r4', 0x57: 'stind.r8',
  0x58: 'add', 0x59: 'sub', 0x5a: 'mul', 0x5b: 'div', 0x5c: 'div.un', 0x5d: 'rem', 0x5e: 'rem.un',
  0x5f: 'and', 0x60: 'or', 0x61: 'xor', 0x62: 'shl', 0x63: 'shr', 0x64: 'shr.un', 0x65: 'neg', 0x66: 'not',
  0x67: 'conv.i1', 0x68: 'conv.i2', 0x69: 'conv.i4', 0x6a: 'conv.i8', 0x6b: 'conv.r4', 0x6c: 'conv.r8',
  0x6d: 'conv.u4', 0x6e: 'conv.u8', 0x6f: 'callvirt', 0x70: 'cpobj', 0x71: 'ldobj', 0x72: 'ldstr',
  0x73: 'newobj', 0x74: 'castclass', 0x75: 'isinst', 0x76: 'conv.r.un', 0x79: 'unbox', 0x7a: 'throw',
  0x7b: 'ldfld', 0x7c: 'ldflda', 0x7d: 'stfld', 0x7e: 'ldsfld', 0x7f: 'ldsflda', 0x80: 'stsfld',
  0x81: 'stobj', 0x82: 'conv.ovf.i1.un', 0x83: 'conv.ovf.i2.un', 0x84: 'conv.ovf.i4.un', 0x85: 'conv.ovf.i8.un',
  0x86: 'conv.ovf.u1.un', 0x87: 'conv.ovf.u2.un', 0x88: 'conv.ovf.u4.un', 0x89: 'conv.ovf.u8.un',
  0x8a: 'conv.ovf.i.un', 0x8b: 'conv.ovf.u.un', 0x8c: 'box', 0x8d: 'newarr', 0x8e: 'ldlen', 0x8f: 'ldelema',
  0x90: 'ldelem.i1', 0x91: 'ldelem.u1', 0x92: 'ldelem.i2', 0x93: 'ldelem.u2', 0x94: 'ldelem.i4', 0x95: 'ldelem.u4',
  0x96: 'ldelem.i8', 0x97: 'ldelem.i', 0x98: 'ldelem.r4', 0x99: 'ldelem.r8', 0x9a: 'ldelem.ref',
  0x9b: 'stelem.i', 0x9c: 'stelem.i1', 0x9d: 'stelem.i2', 0x9e: 'stelem.i4', 0x9f: 'stelem.i8',
  0xa0: 'stelem.r4', 0xa1: 'stelem.r8', 0xa2: 'stelem.ref', 0xa3: 'ldelem', 0xa4: 'stelem', 0xa5: 'unbox.any',
  0xb3: 'conv.ovf.i1', 0xb4: 'conv.ovf.u1', 0xb5: 'conv.ovf.i2', 0xb6: 'conv.ovf.u2', 0xb7: 'conv.ovf.i4',
  0xb8: 'conv.ovf.u4', 0xb9: 'conv.ovf.i8', 0xba: 'conv.ovf.u8', 0xc2: 'refanyval', 0xc3: 'ckfinite',
  0xc6: 'mkrefany', 0xd0: 'ldtoken', 0xd1: 'conv.u2', 0xd2: 'conv.u1', 0xd3: 'conv.i', 0xd4: 'conv.ovf.i',
  0xd5: 'conv.ovf.u', 0xd6: 'add.ovf', 0xd7: 'add.ovf.un', 0xd8: 'mul.ovf', 0xd9: 'mul.ovf.un',
  0xda: 'sub.ovf', 0xdb: 'sub.ovf.un', 0xdc: 'endfinally', 0xdd: 'leave', 0xde: 'leave.s', 0xdf: 'stind.i', 0xe0: 'conv.u',
};
for (const [k, name] of Object.entries(miscNames)) {
  const code = Number(k);
  let operand: OpDef['operand'] = 'none';
  if (code >= 0x6f && code <= 0x81 && code !== 0x76 && code !== 0x7a) operand = 'token';
  else if (code === 0x8c || code === 0x8d || code === 0x8f || code === 0xa3 || code === 0xa4 || code === 0xa5 || code === 0xc2 || code === 0xc6 || code === 0xd0) operand = 'token';
  else if (code === 0xdd) operand = 'branch32';
  else if (code === 0xde) operand = 'branch8';
  op(code, name, operand);
}
const FE_OPS: Record<number, string> = {
  0x00: 'arglist', 0x01: 'ceq', 0x02: 'cgt', 0x03: 'cgt.un', 0x04: 'clt', 0x05: 'clt.un', 0x06: 'ldftn', 0x07: 'ldvirtftn',
  0x09: 'ldarg', 0x0a: 'ldarga', 0x0b: 'starg', 0x0c: 'ldloc', 0x0d: 'ldloca', 0x0e: 'stloc', 0x0f: 'localloc',
  0x11: 'endfilter', 0x12: 'unaligned.', 0x13: 'volatile.', 0x14: 'tail.', 0x15: 'initobj', 0x16: 'constrained.',
  0x17: 'cpblk', 0x18: 'initblk', 0x1a: 'rethrow', 0x1c: 'sizeof', 0x1d: 'refanytype', 0x1e: 'readonly.',
};

function readI32(b: Uint8Array, at: number): number {
  return at + 4 <= b.length ? new DataView(b.buffer, b.byteOffset + at, 4).getInt32(0, true) : 0;
}

export function decodeIlInstruction(bytes: Uint8Array, pos: number, baseFileOffset = 0): IlInstruction | undefined {
  if (pos < 0 || pos >= bytes.length) return undefined;
  const start = pos;
  let opcode = bytes[pos++]!;
  let def: OpDef | undefined;
  if (opcode === 0xfe) {
    if (pos >= bytes.length) return undefined;
    const second = bytes[pos++]!;
    const name = FE_OPS[second] ?? `fe.${second.toString(16).padStart(2, '0')}`;
    let operandKind: OpDef['operand'] = 'none';
    if ([0x06, 0x07, 0x15, 0x16, 0x1c].includes(second)) operandKind = 'token';
    else if ([0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x12].includes(second)) operandKind = 'u8';
    else if (second === 0x0f) operandKind = 'none';
    def = { name, operand: operandKind };
  } else {
    def = OPS.get(opcode) ?? { name: `op_${opcode.toString(16).padStart(2, '0')}`, operand: 'none' };
  }
  let operand = '';
  let operandBytes = 0;
  let branchTarget: number | undefined;
  switch (def.operand) {
    case 'none':
      break;
    case 'i8':
      if (pos + 1 > bytes.length) return { offset: start, fileOffset: baseFileOffset + start, opcode, name: def.name, operand: '(truncated)', size: pos - start };
      operand = String(new Int8Array(bytes.buffer, bytes.byteOffset + pos, 1)[0]!);
      operandBytes = 1;
      break;
    case 'u8':
      if (pos + 1 > bytes.length) return { offset: start, fileOffset: baseFileOffset + start, opcode, name: def.name, operand: '(truncated)', size: pos - start };
      operand = String(bytes[pos]!);
      operandBytes = 1;
      break;
    case 'i32':
      if (pos + 4 > bytes.length) return { offset: start, fileOffset: baseFileOffset + start, opcode, name: def.name, operand: '(truncated)', size: pos - start };
      operand = String(readI32(bytes, pos));
      operandBytes = 4;
      break;
    case 'i64':
      if (pos + 8 > bytes.length) return { offset: start, fileOffset: baseFileOffset + start, opcode, name: def.name, operand: '(truncated)', size: pos - start };
      operand = new DataView(bytes.buffer, bytes.byteOffset + pos, 8).getBigInt64(0, true).toString();
      operandBytes = 8;
      break;
    case 'r4':
      if (pos + 4 > bytes.length) return { offset: start, fileOffset: baseFileOffset + start, opcode, name: def.name, operand: '(truncated)', size: pos - start };
      operand = String(new DataView(bytes.buffer, bytes.byteOffset + pos, 4).getFloat32(0, true));
      operandBytes = 4;
      break;
    case 'r8':
      if (pos + 8 > bytes.length) return { offset: start, fileOffset: baseFileOffset + start, opcode, name: def.name, operand: '(truncated)', size: pos - start };
      operand = String(new DataView(bytes.buffer, bytes.byteOffset + pos, 8).getFloat64(0, true));
      operandBytes = 8;
      break;
    case 'token':
      if (pos + 4 > bytes.length) return { offset: start, fileOffset: baseFileOffset + start, opcode, name: def.name, operand: '(truncated)', size: pos - start };
      operand = `0x${u32(bytes, pos, true).toString(16).toUpperCase().padStart(8, '0')}`;
      operandBytes = 4;
      break;
    case 'branch8': {
      if (pos + 1 > bytes.length) return { offset: start, fileOffset: baseFileOffset + start, opcode, name: def.name, operand: '(truncated)', size: pos - start };
      const rel = new Int8Array(bytes.buffer, bytes.byteOffset + pos, 1)[0]!;
      operandBytes = 1;
      branchTarget = pos + 1 + rel;
      break;
    }
    case 'branch32': {
      if (pos + 4 > bytes.length) return { offset: start, fileOffset: baseFileOffset + start, opcode, name: def.name, operand: '(truncated)', size: pos - start };
      branchTarget = pos + 4 + readI32(bytes, pos);
      operandBytes = 4;
      break;
    }
    case 'switch': {
      if (pos + 4 > bytes.length) return { offset: start, fileOffset: baseFileOffset + start, opcode, name: def.name, operand: '(truncated)', size: pos - start };
      const n = u32(bytes, pos, true);
      const count = Math.min(n, 1024);
      const targets: number[] = [];
      for (let i = 0; i < count; i++) {
        const at = pos + 4 + i * 4;
        if (at + 4 > bytes.length) break;
        targets.push(pos + 4 + n * 4 + readI32(bytes, at));
      }
      operand = `(${n}) ${targets.slice(0, 12).join(', ')}${targets.length > 12 ? ', ...' : ''}`;
      operandBytes = Math.min(bytes.length - pos, 4 + n * 4);
      break;
    }
  }
  if (branchTarget !== undefined) operand = `IL_${branchTarget.toString(16).padStart(4, '0')}`;
  const end = Math.min(bytes.length, pos + operandBytes);
  return { offset: start, fileOffset: baseFileOffset + start, opcode, name: def.name, operand, size: Math.max(1, end - start) };
}

/** Decode a managed method body at file offset `offset` (tiny or fat header). */
export async function decodeIlMethod(source: ByteSource, offset: number, maxInstructions = 512): Promise<IlMethod | undefined> {
  const head = await readAt(source, offset, 16);
  if (!head.length) return undefined;
  let codeOffset: number;
  let codeSize: number;
  let maxStack = 8;
  let localSigToken = 0;
  if ((head[0]! & 3) === 2) {
    codeSize = head[0]! >> 2;
    codeOffset = offset + 1;
  } else if ((head[0]! & 3) === 3) {
    if (head.length < 12) return undefined;
    const flags = u16(head, 0, true);
    const headerSize = ((flags >> 12) & 0xf) * 4;
    if (headerSize < 12 || headerSize > 1024) return undefined;
    maxStack = u16(head, 2, true);
    codeSize = u32(head, 4, true);
    localSigToken = u32(head, 8, true);
    codeOffset = offset + headerSize;
  } else {
    return undefined;
  }
  if (codeSize <= 0 || codeSize > 4 * 1024 * 1024) return undefined;
  const code = await readAt(source, codeOffset, Math.min(codeSize, 256 * 1024));
  if (!code.length) return undefined;
  const instructions: IlInstruction[] = [];
  let pos = 0;
  while (pos < code.length && instructions.length < maxInstructions) {
    const ins = decodeIlInstruction(code, pos, codeOffset);
    if (!ins || ins.size <= 0) break;
    instructions.push(ins);
    pos += ins.size;
  }
  return { codeSize, maxStack, localSigToken, instructions, truncated: pos < code.length };
}
