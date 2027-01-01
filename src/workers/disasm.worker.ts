/// <reference lib="webworker" />
/**
 * Disassembly worker. Capstone WASM (vendored under src/hex/disasm/vendor) is
 * loaded only here and only on the first disassemble request.
 */
import * as Comlink from 'comlink';
import type { DisasmRequest, DisasmResult, DisasmWorkerApi } from '../hex/disasm/types';
import type { CapstoneModule } from '../hex/disasm/engine';
import { disassembleWithCapstone } from '../hex/disasm/engine';

let capstonePromise: Promise<CapstoneModule> | undefined;

function loadCapstone(): Promise<CapstoneModule> {
  if (!capstonePromise) {
    capstonePromise = (async () => {
      const mod = await import('../hex/disasm/vendor/capstone.js');
      const wasmUrl = new URL('../hex/disasm/vendor/capstone.wasm', import.meta.url);
      const res = await fetch(wasmUrl);
      if (!res.ok) throw new Error(`Capstone WASM could not load (HTTP ${res.status}).`);
      const wasmBinary = await res.arrayBuffer();
      return (await mod.default({ wasmBinary })) as unknown as CapstoneModule;
    })();
    capstonePromise.catch(() => {
      capstonePromise = undefined;
    });
  }
  return capstonePromise;
}

const api: DisasmWorkerApi = {
  async disassemble(request: DisasmRequest): Promise<DisasmResult> {
    if (!(request.bytes instanceof Uint8Array)) throw new Error('Disassembly needs a byte slice.');
    const cs = await loadCapstone();
    return disassembleWithCapstone(cs, request.bytes, request.arch, request.address);
  },
};

Comlink.expose(api);
