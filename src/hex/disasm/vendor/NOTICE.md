# Vendored Capstone WASM

- Package: `@alexaltea/capstone-js` **5.0.9** (pinned; npm tarball `capstone-js-5.0.9.tgz`).
- Upstream: <https://github.com/AlexAltea/capstone.js> (Capstone disassembly engine).
- Licence: BSD-3-Clause (see `LICENSE` in this folder).
- Capstone core version reported by `cs_version()`: **1280** (Capstone 5.0).
- Architectures in this build: ARM, ARM64 (AArch64), MIPS, X86, PPC, SPARC, SYSZ, XCORE, M68K, TMS320C64X, M680X, EVM, MOS65XX, WASM, BPF, RISCV, SH, TRICORE.
- Shipped files:
  - `capstone.wasm` (3,299,566 bytes) — unmodified from the npm package.
  - `capstone.js` (331 KB) — the package's ES module glue, with three small local edits:
    1. Local Node-only file-loading branch removed; the app always supplies
       `wasmBinary`, and the worker is a web worker. This keeps the file valid
       ESM for bundlers and tests.
    2. The UMD/CommonJS export footer was removed.
    3. `export default MCapstone;` was appended.
  - `LICENSE` — verbatim from the npm package.
- `capstone.wasm` SHA-256:
  `2e71bc203418c273c10c9f21fece3a000a616c96810839dc83eda4c5ca86bf2e`
- Loaded only on the first Disassembly tab open, inside
  `src/workers/disasm.worker.ts`, via a local dynamic import; never from a CDN.
