/** Plain-text and JSON export formatting for disassembly listings. */
import type { DisasmArch, DisasmInstruction } from './types';

export interface DisasmExportMeta {
  file?: string;
  arch: DisasmArch;
  archLabel?: string;
  startOffset?: number;
  /** Confirmed ELF/PE symbol labels by absolute address. */
  symbols?: ReadonlyMap<number, string>;
  /** Guessed function labels by absolute address. */
  guesses?: ReadonlyMap<number, string>;
  generatedAt?: string;
}

function spacedHex(hex: string): string {
  return (hex.match(/../g) ?? []).join(' ').toUpperCase();
}

function instructionLabel(addr: number, meta: DisasmExportMeta): { text: string; source: 'symbol' | 'guess' } | undefined {
  const sym = meta.symbols?.get(addr);
  if (sym) return { text: sym, source: 'symbol' };
  const guess = meta.guesses?.get(addr);
  if (guess) return { text: guess, source: 'guess' };
  return undefined;
}

/** Format instructions as a conventional text listing with offset, address, bytes and mnemonic. */
export function disasmToText(instructions: readonly DisasmInstruction[], meta: DisasmExportMeta): string {
  const lines: string[] = [];
  lines.push('; XZvac disassembly');
  if (meta.file) lines.push(`; File: ${meta.file}`);
  lines.push(`; Architecture: ${meta.archLabel ?? meta.arch}`);
  if (meta.startOffset !== undefined) lines.push(`; Start offset: 0x${meta.startOffset.toString(16).toUpperCase()}`);
  lines.push(`; Instructions: ${instructions.length}`);
  lines.push('');
  for (const ins of instructions) {
    const label = instructionLabel(ins.address, meta);
    if (label) lines.push(`${label.source === 'guess' ? '; guessed ' : ''}${label.text}:`);
    const off = ins.offset.toString(16).toUpperCase().padStart(8, '0');
    const addr = ins.address.toString(16).toUpperCase().padStart(8, '0');
    const bytes = spacedHex(ins.bytes).padEnd(24, ' ');
    const text = `${ins.mnemonic}${ins.operands ? ' ' + ins.operands : ''}`;
    lines.push(`  ${off}  ${addr}  ${bytes}  ${text}${ins.invalid ? '  ; undecoded' : ''}`);
  }
  return lines.join('\n') + '\n';
}

/** Format instructions as deterministic JSON. */
export function disasmToJson(instructions: readonly DisasmInstruction[], meta: DisasmExportMeta): string {
  const out = {
    format: 'xzvac-hex-disasm',
    version: 1,
    file: meta.file ?? null,
    arch: meta.arch,
    archLabel: meta.archLabel ?? meta.arch,
    startOffset: meta.startOffset ?? null,
    generatedAt: meta.generatedAt ?? null,
    instructions: instructions.map((ins) => {
      const label = instructionLabel(ins.address, meta);
      return {
        offset: ins.offset,
        address: ins.address,
        size: ins.size,
        bytes: ins.bytes,
        mnemonic: ins.mnemonic,
        operands: ins.operands,
        ...(ins.target !== undefined ? { target: ins.target } : {}),
        ...(ins.invalid ? { invalid: true } : {}),
        ...(label ? { label: label.text, labelSource: label.source } : {}),
      };
    }),
  };
  return JSON.stringify(out, null, 2) + '\n';
}
