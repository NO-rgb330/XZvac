/** Format packs: WebAssembly, Java class files and Android DEX. */
import type { ByteSource } from '../source';
import {
  MAX_NAME,
  MAX_PARSE_ROWS,
  baseReport,
  hex,
  readAt,
  u16,
  u32,
  u64,
  type BinaryReport,
  type InfoTable,
} from './core';

function leb(b: Uint8Array, at: number, bits = 32): { value: number; next: number } | undefined {
  let value = 0;
  let shift = 0;
  let pos = at;
  const max = Math.ceil(bits / 7);
  for (let i = 0; i < max; i++) {
    if (pos >= b.length) return undefined;
    const byte = b[pos++]!;
    value |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return { value: value >>> 0, next: pos };
    shift += 7;
  }
  return undefined;
}

function utf8z(b: Uint8Array, at: number): string {
  if (at < 0 || at >= b.length) return '';
  let end = at;
  while (end < b.length && b[end] !== 0) end++;
  try {
    return new TextDecoder('utf-8', { fatal: false }).decode(b.subarray(at, end));
  } catch {
    return '';
  }
}

const WASM_SECTION: Record<number, string> = {
  0: 'custom', 1: 'type', 2: 'import', 3: 'function', 4: 'table', 5: 'memory', 6: 'global', 7: 'export',
  8: 'start', 9: 'element', 10: 'code', 11: 'data', 12: 'datacount', 13: 'tag',
};
const WASM_KIND: Record<number, string> = { 0: 'func', 1: 'table', 2: 'memory', 3: 'global', 4: 'tag' };
const WASM_VALTYPE: Record<number, string> = {
  0x7f: 'i32', 0x7e: 'i64', 0x7d: 'f32', 0x7c: 'f64', 0x7b: 'v128', 0x70: 'funcref', 0x6f: 'externref',
};

export async function parseWasmInfo(source: ByteSource): Promise<BinaryReport | undefined> {
  if (source.length < 8) return undefined;
  const head = await readAt(source, 0, 8);
  if (head.length < 8 || head[0] !== 0x00 || head[1] !== 0x61 || head[2] !== 0x73 || head[3] !== 0x6d) return undefined;
  const version = new DataView(head.buffer, head.byteOffset, 8).getUint32(4, true);
  const report = baseReport('WASM', `WebAssembly module (version ${version})`);
  report.endian = 'little';
  const code = await readAt(source, 0, Math.min(source.length, 64 * 1024 * 1024));
  report.summary.push({ name: 'Version', value: String(version) }, { name: 'Size', value: `${source.length.toLocaleString('en-US')} bytes` });
  let pos = 8;
  const sections: InfoTable['rows'] = [];
  const imports: InfoTable['rows'] = [];
  const exports: InfoTable['rows'] = [];
  const types: string[] = [];
  const funcTypes: number[] = [];
  const funcNames = new Map<number, string>();
  let memoryCount = 0;
  let tableCount = 0;
  let globalCount = 0;
  let dataCount = 0;
  let elementCount = 0;
  let startFunc: number | undefined;
  let codeCount = 0;
  const wasmIlRows: InfoTable['rows'] = [];
  let wasmIlTruncated = false;
  let truncated = false;
  function readVecLen(at: number): { len: number; next: number } | undefined {
    const r = leb(code, at);
    return r ? { len: r.value, next: r.next } : undefined;
  }
  while (pos < code.length) {
    const id = code[pos++]!;
    const sizeR = leb(code, pos);
    if (!sizeR) {
      truncated = true;
      break;
    }
    pos = sizeR.next;
    const size = sizeR.value;
    const bodyAt = pos;
    if (bodyAt + size > code.length) {
      truncated = true;
      break;
    }
    const body = code.subarray(bodyAt, bodyAt + size);
    let extra = '';
    if (id === 0) {
      const nl = readVecLenFrom(body, 0);
      const name = nl ? utf8Slice(body, nl.next, nl.len) : '';
      extra = `name ${name || '(unnamed)'}`;
      if (name === 'name') {
        // Custom name section: parse function names subsection (id 1).
        try {
          let p = nl ? nl.next + nl.len : 0;
          while (p < body.length) {
            const sub = body[p++]!;
            const subLen = readVecLenFrom(body, p);
            if (!subLen) break;
            p = subLen.next;
            const end = Math.min(body.length, p + subLen.len);
            if (sub === 1) {
              const countR = readVecLenFrom(body, p);
              if (!countR) break;
              let q = countR.next;
              for (let i = 0; i < countR.len && q < end; i++) {
                const idxR = leb(body, q);
                if (!idxR) break;
                const strLen = readVecLenFrom(body, idxR.next);
                if (!strLen) break;
                const nm = utf8Slice(body, strLen.next, strLen.len);
                if (idxR.value < 100000) funcNames.set(idxR.value, nm.slice(0, MAX_NAME));
                q = Math.min(end, strLen.next + strLen.len);
              }
            }
            p = end;
          }
        } catch {
          /* best-effort name section */
        }
      }
    } else if (id === 1) {
      const nl = readVecLenFrom(body, 0);
      let p = nl ? nl.next : 0;
      const count = nl?.len ?? 0;
      for (let i = 0; i < Math.min(count, 2000) && p < body.length; i++) {
        const form = body[p++]!;
        if (form !== 0x60) {
          types.push('?');
          break;
        }
        const params = readVecLenFrom(body, p);
        if (!params) break;
        p = params.next;
        const ps: string[] = [];
        for (let j = 0; j < params.len && p < body.length; j++) ps.push(WASM_VALTYPE[body[p++]!] ?? '?');
        const res = readVecLenFrom(body, p);
        if (!res) break;
        p = res.next;
        const rs: string[] = [];
        for (let j = 0; j < res.len && p < body.length; j++) rs.push(WASM_VALTYPE[body[p++]!] ?? '?');
        types.push(`(${ps.join(', ')}) -> (${rs.join(', ')})`);
      }
      extra = `${types.length} type(s)`;
    } else if (id === 2) {
      let p = 0;
      const countR = readVecLenFrom(body, p);
      if (countR) {
        p = countR.next;
        for (let i = 0; i < Math.min(countR.len, 2000) && p < body.length; i++) {
          const mlen = readVecLenFrom(body, p);
          if (!mlen) break;
          const mod = utf8Slice(body, mlen.next, mlen.len);
          p = mlen.next + mlen.len;
          const nlen = readVecLenFrom(body, p);
          if (!nlen) break;
          const nm = utf8Slice(body, nlen.next, nlen.len);
          p = nlen.next + nlen.len;
          if (p >= body.length) break;
          const kind = body[p++]!;
          let desc = WASM_KIND[kind] ?? String(kind);
          if (kind === 0) {
            const typeIdx = leb(body, p);
            if (typeIdx) {
              p = typeIdx.next;
              desc += ` type[${typeIdx.value}] ${types[typeIdx.value] ?? ''}`;
            }
          } else if (kind === 1) {
            p = Math.min(body.length, p + 2);
          } else if (kind === 2) {
            const flags = leb(body, p);
            if (flags) p = flags.next;
            const min = leb(body, p);
            if (min) p = min.next;
            const maxP = p;
            const max = leb(body, maxP);
            if (max && body[maxP - 1] !== undefined) {
              // if max flag not set, treat no max; avoid consuming arbitrary following bytes
            }
            desc = 'memory';
            memoryCount++;
          } else if (kind === 3) {
            p = Math.min(body.length, p + 2);
            desc = 'global';
            globalCount++;
          }
          imports.push({ cells: [mod, nm, desc], offset: bodyAt + p });
        }
      }
      extra = `${countR?.len ?? 0} import(s)`;
    } else if (id === 3) {
      const countR = readVecLenFrom(body, 0);
      if (countR) {
        let p = countR.next;
        for (let i = 0; i < Math.min(countR.len, 20000) && p < body.length; i++) {
          const t = leb(body, p);
          if (!t) break;
          funcTypes.push(t.value);
          p = t.next;
        }
      }
      extra = `${countR?.len ?? 0} function(s)`;
    } else if (id === 4) {
      const c = readVecLenFrom(body, 0)?.len ?? 0;
      tableCount += c;
      extra = `${c} table(s)`;
    } else if (id === 5) {
      const c = readVecLenFrom(body, 0)?.len ?? 0;
      memoryCount += c;
      extra = `${c} memory(ies)`;
    } else if (id === 6) {
      const c = readVecLenFrom(body, 0)?.len ?? 0;
      globalCount += c;
      extra = `${c} global(s)`;
    } else if (id === 7) {
      const countR = readVecLenFrom(body, 0);
      if (countR) {
        let p = countR.next;
        for (let i = 0; i < Math.min(countR.len, 5000) && p < body.length; i++) {
          const nlen = readVecLenFrom(body, p);
          if (!nlen) break;
          const nm = utf8Slice(body, nlen.next, nlen.len);
          p = nlen.next + nlen.len;
          if (p >= body.length) break;
          const kind = body[p++]!;
          const idx = leb(body, p);
          if (!idx) break;
          p = idx.next;
          exports.push({ cells: [nm, WASM_KIND[kind] ?? String(kind), String(idx.value)] });
        }
      }
      extra = `${exports.length} export(s)`;
    } else if (id === 8) {
      const s = leb(body, 0);
      if (s) {
        startFunc = s.value;
        extra = `start func[${s.value}]`;
      }
    } else if (id === 9) {
      elementCount += readVecLenFrom(body, 0)?.len ?? 0;
      extra = `${elementCount} element segment(s)`;
    } else if (id === 10) {
      const { decodeWasmBody } = await import('./wasm-disasm');
      const countR = readVecLenFrom(body, 0);
      codeCount = countR?.len ?? 0;
      extra = `${codeCount} body/bodies`;
      if (countR) {
        let p = countR.next;
        for (let fi = 0; fi < Math.min(countR.len, 2000) && p < body.length; fi++) {
          const bodySize = readVecLenFrom(body, p);
          if (!bodySize) break;
          p = bodySize.next;
          const endBody = Math.min(body.length, p + bodySize.len);
          if (endBody <= p) { p = endBody; continue; }
          let q = p;
          const localGroups = readVecLenFrom(body, q);
          if (localGroups) {
            q = localGroups.next;
            for (let g = 0; g < Math.min(localGroups.len, 1000) && q < endBody; g++) {
              const n = leb(body, q);
              if (!n) { q = endBody; break; }
              q = Math.min(endBody, n.next + 1);
            }
          }
          if (!wasmIlTruncated) {
            const res = decodeWasmBody(body, q, endBody, bodyAt + q, fi, wasmIlRows, 3500);
            if (res.truncated) wasmIlTruncated = true;
          }
          p = endBody;
        }
        extra = `${codeCount} body/bodies, ${wasmIlRows.length} IL rows`;
      }
    } else if (id === 11) {
      dataCount += readVecLenFrom(body, 0)?.len ?? 0;
      extra = `${readVecLenFrom(body, 0)?.len ?? 0} data segment(s)`;
    } else if (id === 12) {
      const c = readVecLenFrom(body, 0)?.len ?? 0;
      extra = `${c} data count`;
    }
    sections.push({ cells: [String(id), WASM_SECTION[id] ?? `section ${id}`, hex(bodyAt, 8), String(size), extra] });
    pos = bodyAt + size;
    if (sections.length > 5000) break;
  }
  report.summary.push(
    { name: 'Sections', value: String(sections.length) },
    { name: 'Types', value: String(types.length) },
    { name: 'Imports', value: String(imports.length) },
    { name: 'Functions', value: `${codeCount || funcTypes.length} defined${funcNames.size ? `, ${funcNames.size} named` : ''}` },
    { name: 'Exports', value: String(exports.length) },
    { name: 'Memories', value: String(memoryCount) },
    { name: 'Tables', value: String(tableCount) },
    { name: 'Globals', value: String(globalCount) },
    { name: 'Data segments', value: String(dataCount) },
    { name: 'Element segments', value: String(elementCount) },
  );
  if (startFunc !== undefined) report.summary.push({ name: 'Start function', value: `index ${startFunc}` });
  if (truncated) report.notes.push('WASM section stream was truncated or malformed.');
  if (sections.length) report.tables.push({ title: `Sections (${sections.length})`, columns: ['ID', 'Name', 'Offset', 'Size', 'Details'], rows: sections });
  if (types.length) report.tables.push({ title: `Types (${types.length})`, columns: ['Index', 'Signature'], rows: types.slice(0, 2000).map((t, i) => ({ cells: [String(i), t] })) });
  if (imports.length) report.tables.push({ title: `Imports (${imports.length})`, columns: ['Module', 'Name', 'Kind/Type'], rows: imports.slice(0, 5000) });
  if (exports.length) report.tables.push({ title: `Exports (${exports.length})`, columns: ['Name', 'Kind', 'Index'], rows: exports.slice(0, 5000) });
  const fnRows = funcTypes.slice(0, 2000).map((t, i) => ({ cells: [String(i), types[t] ?? `?`, funcNames.get(i) ?? ''] }));
  if (fnRows.length) report.tables.push({ title: `Functions (${funcTypes.length})`, columns: ['Index', 'Signature', 'Name'], rows: fnRows });
  if (wasmIlRows.length) {
    report.tables.push({ title: `WASM disassembly (${wasmIlRows.length} instruction${wasmIlRows.length === 1 ? '' : 's'}${wasmIlTruncated ? ', capped' : ''})`, columns: ['Function', 'Offset', 'Instruction'], rows: wasmIlRows });
    report.notes.push('WASM code section decoded for the first function bodies (bounded to 3,500 instructions).');
  } else {
    report.notes.push('WASM function bodies are listed structurally; no code bodies were decoded.');
  }
  return report;
}

function readVecLenFrom(b: Uint8Array, at: number): { len: number; next: number } | undefined {
  const r = leb(b, at);
  return r ? { len: r.value, next: r.next } : undefined;
}

function utf8Slice(b: Uint8Array, at: number, len: number): string {
  if (at < 0 || at > b.length) return '';
  const end = Math.min(b.length, at + Math.max(0, len));
  try {
    return new TextDecoder('utf-8', { fatal: false }).decode(b.subarray(at, end));
  } catch {
    return '';
  }
}

// ------------------------------------------------------------------ Java class files

const CP_NAMES: Record<number, string> = {
  1: 'Utf8', 3: 'Integer', 4: 'Float', 5: 'Long', 6: 'Double', 7: 'Class', 8: 'String', 9: 'Fieldref',
  10: 'Methodref', 11: 'InterfaceMethodref', 12: 'NameAndType', 15: 'MethodHandle', 16: 'MethodType',
  17: 'Dynamic', 18: 'InvokeDynamic', 19: 'Module', 20: 'Package',
};
const ACCESS_FLAGS: Record<string, number> = {
  public: 0x0001, private: 0x0002, protected: 0x0004, static: 0x0008, final: 0x0010, super: 0x0020,
  synchronized: 0x0020, volatile: 0x0040, bridge: 0x0040, transient: 0x0080, varargs: 0x0080, native: 0x0100,
  interface: 0x0200, abstract: 0x0400, strict: 0x0800, synthetic: 0x1000, annotation: 0x2000, enum: 0x4000,
};
function flagText(v: number): string {
  const out: string[] = [];
  for (const [k, bit] of Object.entries(ACCESS_FLAGS)) if ((v & bit) !== 0 && !out.includes(k)) out.push(k);
  return out.join(' ') || '0';
}

export async function parseJavaClassInfo(source: ByteSource): Promise<BinaryReport | undefined> {
  if (source.length < 24) return undefined;
  const b = await readAt(source, 0, Math.min(source.length, 32 * 1024 * 1024));
  if (b.length < 24 || u32(b, 0, false) !== 0xcafebabe) return undefined;
  const minor = u16(b, 4, false);
  const major = u16(b, 6, false);
  const cpCount = u16(b, 8, false);
  if (cpCount < 1 || cpCount > 100000) return undefined;
  const report = baseReport('Java class', `Java .class (major ${major}, minor ${minor})`);
  report.endian = 'big';
  const utf8s = new Map<number, string>();
  const classRefs = new Map<number, number>();
  const cpTags = new Map<number, number>();
  const cpRows: InfoTable['rows'] = [];
  let p = 10;
  for (let i = 1; i < cpCount; i++) {
    if (p >= b.length) break;
    const tag = b[p++]!;
    cpTags.set(i, tag);
    if (tag === 1) {
      if (p + 2 > b.length) break;
      const len = u16(b, p, false);
      p += 2;
      if (p + len > b.length) break;
      const s = new TextDecoder('utf-8', { fatal: false }).decode(b.subarray(p, p + len));
      utf8s.set(i, s);
      if (cpRows.length < 2000) cpRows.push({ cells: [`#${i}`, 'Utf8', s.slice(0, 160)] });
      p += len;
    } else if (tag === 5 || tag === 6) {
      if (cpRows.length < 2000) cpRows.push({ cells: [`#${i}`, CP_NAMES[tag] ?? '?', tag === 5 ? `${new DataView(b.buffer, b.byteOffset + p, 8).getBigInt64(0, false)}` : String(new DataView(b.buffer, b.byteOffset + p, 8).getFloat64(0, false))] });
      p += 8;
      i++;
    } else if (tag === 3 || tag === 4) {
      if (cpRows.length < 2000) cpRows.push({ cells: [`#${i}`, CP_NAMES[tag] ?? '?', tag === 3 ? String(u32(b, p, false)) : String(new DataView(b.buffer, b.byteOffset + p, 4).getFloat32(0, false))] });
      p += 4;
    } else if (tag === 7 || tag === 8 || tag === 16 || tag === 19 || tag === 20) {
      if (p + 2 > b.length) break;
      const idx = u16(b, p, false);
      if (tag === 7) classRefs.set(i, idx);
      if (cpRows.length < 2000) cpRows.push({ cells: [`#${i}`, CP_NAMES[tag] ?? '?', `#${idx}${utf8s.has(idx) ? ` ${utf8s.get(idx)}` : ''}`] });
      p += 2;
    } else if (tag === 9 || tag === 10 || tag === 11 || tag === 12 || tag === 17 || tag === 18) {
      if (p + 4 > b.length) break;
      const a = u16(b, p, false);
      const c = u16(b, p + 2, false);
      if (cpRows.length < 2000) cpRows.push({ cells: [`#${i}`, CP_NAMES[tag] ?? '?', `#${a}, #${c}`] });
      p += 4;
    } else if (tag === 15) {
      if (p + 3 > b.length) break;
      if (cpRows.length < 2000) cpRows.push({ cells: [`#${i}`, 'MethodHandle', `kind ${b[p]} #${u16(b, p + 1, false)}`] });
      p += 3;
    } else {
      report.notes.push(`Unknown constant-pool tag ${tag} at entry ${i}; stopped.`);
      break;
    }
  }
  const className = (idx: number | undefined): string => {
    if (idx === undefined) return '';
    const ni = classRefs.get(idx);
    return ni !== undefined ? utf8s.get(ni) ?? `#${idx}` : `#${idx}`;
  };
  if (p + 8 <= b.length) {
    const access = u16(b, p, false);
    const thisClass = u16(b, p + 2, false);
    const superClass = u16(b, p + 4, false);
    const interfaces = u16(b, p + 6, false);
    p += 8;
    report.summary.push(
      { name: 'Class', value: className(thisClass) },
      { name: 'Superclass', value: className(superClass) || '(none)' },
      { name: 'Access flags', value: `${flagText(access)} (${hex(access, 4)})` },
      { name: 'Interfaces', value: String(interfaces) },
      { name: 'Constant pool', value: `${cpCount - 1} entries` },
    );
    const ifaceRows: InfoTable['rows'] = [];
    for (let i = 0; i < interfaces && p + 2 <= b.length; i++) {
      const idx = u16(b, p, false);
      p += 2;
      ifaceRows.push({ cells: [className(idx)] });
    }
    if (ifaceRows.length) report.tables.push({ title: `Interfaces (${ifaceRows.length})`, columns: ['Interface'], rows: ifaceRows });
    const readMembers = (kind: 'Fields' | 'Methods'): InfoTable['rows'] => {
      const rows: InfoTable['rows'] = [];
      if (p + 2 > b.length) return rows;
      const count = u16(b, p, false);
      p += 2;
      for (let i = 0; i < count && p + 8 <= b.length; i++) {
        const flags = u16(b, p, false);
        const nameIdx = u16(b, p + 2, false);
        const descIdx = u16(b, p + 4, false);
        const attrCount = u16(b, p + 6, false);
        p += 8;
        const attrs: string[] = [];
        let codeInfo = '';
        for (let a = 0; a < attrCount && p + 6 <= b.length; a++) {
          const an = u16(b, p, false);
          const alen = u32(b, p + 2, false);
          p += 6;
          const anName = utf8s.get(an) ?? `#${an}`;
          if (kind === 'Methods' && anName === 'Code' && p + 8 <= b.length && alen >= 8) {
            const maxStack = u16(b, p, false);
            const maxLocals = u16(b, p + 2, false);
            const codeLen = u32(b, p + 4, false);
            codeInfo = ` code ${codeLen}B stack=${maxStack} locals=${maxLocals}`;
          }
          attrs.push(`${anName}(${alen})`);
          p += Math.min(alen, Math.max(0, b.length - p));
        }
        rows.push({
          cells: [utf8s.get(nameIdx) ?? `#${nameIdx}`, utf8s.get(descIdx) ?? `#${descIdx}`, flagText(flags), attrs.join(' ') + codeInfo],
          offset: p,
        });
      }
      return rows;
    };
    const fields = readMembers('Fields');
    const methods = readMembers('Methods');
    if (fields.length) report.tables.push({ title: `Fields (${fields.length})`, columns: ['Name', 'Descriptor', 'Flags', 'Attributes'], rows: fields });
    if (methods.length) report.tables.push({ title: `Methods (${methods.length})`, columns: ['Name', 'Descriptor', 'Flags', 'Attributes'], rows: methods });
    const imports: InfoTable['rows'] = [];
    for (const [idx, ni] of classRefs) {
      const name = utf8s.get(ni) ?? '';
      if (name && name !== className(thisClass) && name !== className(superClass) && !name.startsWith('[')) imports.push({ cells: [name] });
    }
    if (imports.length) report.tables.push({ title: `Referenced classes (${imports.length})`, columns: ['Class'], rows: imports.slice(0, 5000) });
    // Outer class / source file attributes.
    if (p + 2 <= b.length) {
      const ac = u16(b, p, false);
      p += 2;
      for (let i = 0; i < ac && p + 6 <= b.length; i++) {
        const ni = u16(b, p, false);
        const alen = u32(b, p + 2, false);
        p += 6;
        const an = utf8s.get(ni) ?? `#${ni}`;
        if (an === 'SourceFile' && p + 2 <= b.length && alen === 2) {
          report.summary.push({ name: 'Source file', value: utf8s.get(u16(b, p, false)) ?? '' });
        }
        p += Math.min(alen, Math.max(0, b.length - p));
      }
    }
  }
  if (cpRows.length) report.tables.push({ title: `Constant pool (first ${cpRows.length})`, columns: ['#', 'Tag', 'Value'], rows: cpRows });
  return report;
}

// ------------------------------------------------------------------ DEX / ODEX

function dexString(b: Uint8Array, at: number): string {
  const u = leb(b, at);
  if (!u) return '';
  let p = u.next;
  const end = b.indexOf(0, p);
  if (end < 0) return '';
  try {
    return new TextDecoder('utf-8', { fatal: false }).decode(b.subarray(p, end));
  } catch {
    return '';
  }
}

export async function parseDexInfo(source: ByteSource): Promise<BinaryReport | undefined> {
  if (source.length < 112) return undefined;
  const b = await readAt(source, 0, Math.min(source.length, 32 * 1024 * 1024));
  if (b.length < 112 || b[0] !== 0x64 || b[1] !== 0x65 || b[2] !== 0x78 || b[3] !== 0x0a) return undefined;
  const version = String.fromCharCode(b[4]!, b[5]!, b[6]!);
  const report = baseReport('DEX', `Android DEX ${version}`);
  report.endian = 'little';
  const fileSize = u32(b, 32, true);
  const headerSize = u32(b, 36, true);
  const endianTag = u32(b, 40, true);
  const stringCount = u32(b, 56, true);
  const stringOff = u32(b, 60, true);
  const typeCount = u32(b, 64, true);
  const typeOff = u32(b, 68, true);
  const protoCount = u32(b, 72, true);
  const protoOff = u32(b, 76, true);
  const fieldCount = u32(b, 80, true);
  const fieldOff = u32(b, 84, true);
  const methodCount = u32(b, 88, true);
  const methodOff = u32(b, 92, true);
  const classCount = u32(b, 96, true);
  const classOff = u32(b, 100, true);
  const mapOff = u32(b, 52, true);
  const checksum = u32(b, 8, true);
  report.summary.push(
    { name: 'Version', value: version },
    { name: 'File size', value: `${fileSize.toLocaleString('en-US')} bytes` },
    { name: 'Header size', value: `${headerSize} bytes` },
    { name: 'Endian tag', value: hex(endianTag, 8) },
    { name: 'Checksum (Adler-32)', value: hex(checksum, 8) },
    { name: 'Strings', value: String(stringCount) },
    { name: 'Types', value: String(typeCount) },
    { name: 'Prototypes', value: String(protoCount) },
    { name: 'Fields', value: String(fieldCount) },
    { name: 'Methods', value: String(methodCount) },
    { name: 'Classes', value: String(classCount) },
    { name: 'Map list', value: mapOff ? hex(mapOff, 8) : 'none' },
  );
  if (headerSize !== 0x70 || endianTag !== 0x12345678) report.notes.push('Unexpected DEX header size or endian tag; offsets may be wrong.');
  const readStrings = async (): Promise<string[]> => {
    const out: string[] = [];
    const cap = Math.min(stringCount, 5000);
    const raw = await readAt(source, stringOff, cap * 4);
    for (let i = 0; i < cap; i++) {
      const dataOff = u32(raw, i * 4, true);
      out.push(dataOff < b.length ? dexString(b, dataOff) : '');
    }
    return out;
  };
  const strings = await readStrings();
  const readTypes = (): string[] => {
    const out: string[] = [];
    const cap = Math.min(typeCount, 5000);
    for (let i = 0; i < cap; i++) {
      const idx = u32(b, typeOff + i * 4, true);
      out.push(strings[idx] ?? `#${idx}`);
    }
    return out;
  };
  const types = readTypes();
  const fieldRows: InfoTable['rows'] = [];
  for (let i = 0; i < Math.min(fieldCount, 2000); i++) {
    const at = fieldOff + i * 8;
    if (at + 8 > b.length) break;
    const classIdx = u16(b, at, true);
    const typeIdx = u16(b, at + 2, true);
    const nameIdx = u32(b, at + 4, true);
    fieldRows.push({ cells: [String(i), types[classIdx] ?? `#${classIdx}`, strings[nameIdx] ?? `#${nameIdx}`, types[typeIdx] ?? `#${typeIdx}`] });
  }
  const methodRows: InfoTable['rows'] = [];
  for (let i = 0; i < Math.min(methodCount, 4000); i++) {
    const at = methodOff + i * 8;
    if (at + 8 > b.length) break;
    const classIdx = u16(b, at, true);
    const protoIdx = u16(b, at + 2, true);
    const nameIdx = u32(b, at + 4, true);
    let proto = '';
    const pat = protoOff + protoIdx * 12;
    if (pat + 12 <= b.length) {
      const shorty = strings[u32(b, pat, true)] ?? '';
      const ret = types[u32(b, pat + 4, true)] ?? '';
      proto = `(${shorty}) ${ret}`;
    }
    methodRows.push({ cells: [String(i), types[classIdx] ?? `#${classIdx}`, strings[nameIdx] ?? `#${nameIdx}`, proto] });
  }
  const classRows: InfoTable['rows'] = [];
  for (let i = 0; i < Math.min(classCount, 2000); i++) {
    const at = classOff + i * 32;
    if (at + 32 > b.length) break;
    const typeIdx = u32(b, at, true);
    const access = u32(b, at + 4, true);
    const superIdx = u32(b, at + 8, true);
    const srcIdx = u32(b, at + 16, true);
    classRows.push({ cells: [String(i), types[typeIdx] ?? `#${typeIdx}`, types[superIdx] ?? '(none)', flagText(access), strings[srcIdx] ?? ''] });
  }
  if (classRows.length) report.tables.push({ title: `Classes (${Math.min(classCount, 2000)})`, columns: ['#', 'Class', 'Super', 'Access', 'Source'], rows: classRows });
  if (methodRows.length) report.tables.push({ title: `Methods (first ${methodRows.length})`, columns: ['#', 'Class', 'Method', 'Prototype'], rows: methodRows });
  if (fieldRows.length) report.tables.push({ title: `Fields (first ${fieldRows.length})`, columns: ['#', 'Class', 'Field', 'Type'], rows: fieldRows });
  if (types.length) report.tables.push({ title: `Types (first ${types.length})`, columns: ['#', 'Descriptor'], rows: types.map((t, i) => ({ cells: [String(i), t] })) });
  if (strings.length) report.tables.push({ title: `Strings (first ${strings.length})`, columns: ['#', 'String'], rows: strings.map((s, i) => ({ cells: [String(i), s.slice(0, 200)] })) });

  // Dalvik bytecode via class_data_item code_off entries (bounded, lazily loaded decoder).
  const codeRows: InfoTable['rows'] = [];
  const methodName = (idx: number): string => {
    const at = methodOff + idx * 8;
    if (idx < 0 || at + 8 > b.length) return `method#${idx}`;
    const classIdx = u16(b, at, true);
    const nameIdx = u32(b, at + 4, true);
    return `${types[classIdx] ?? `#${classIdx}`}->${strings[nameIdx] ?? `#${nameIdx}`}`;
  };
  const { decodeDexCode } = await import('./dex-disasm');
  const decodedMethods = decodeDexCode(b, { classCount, classOff, methodOff, methodName }, codeRows);
  if (codeRows.length) {
    report.tables.push({ title: `Dalvik disassembly (${codeRows.length} instruction${codeRows.length === 1 ? '' : 's'} from ${decodedMethods} method(s))`, columns: ['Method', 'Offset', 'Instruction'], rows: codeRows });
    report.notes.push(`Decoded Dalvik bytecode for ${decodedMethods} method(s) (bounded to 3,000 instruction rows).`);
  } else {
    report.notes.push('DEX strings, types, fields, methods and classes are shown from the header tables; no encoded method bytecode was found or decoded.');
  }
  return report;
}
