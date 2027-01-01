declare const MCapstone: (options?: {
  wasmBinary?: ArrayBuffer | Uint8Array;
  locateFile?: (file: string) => string;
}) => Promise<import('../engine').CapstoneModule>;

export default MCapstone;
