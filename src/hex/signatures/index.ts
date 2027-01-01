/** Signature registry: Tier 1 (milestone 4) and Tier 2 (milestone 9). */
import type { Signature } from './types';
import { dtbSignature } from './dtb';
import { elfSignature } from './elf';
import { gzipSignature } from './gzip';
import { peSignature } from './pe';
import { pemSignature } from './pem';
import { squashfsBeSignature, squashfsSignature } from './squashfs';
import { uImageSignature } from './uimage';
import { xzSignature } from './xz';
import { zipSignature } from './zip';
import { TIER2_SIGNATURES } from './tier2';

export const TIER1_SIGNATURES: readonly Signature[] = [
  uImageSignature,
  squashfsSignature,
  squashfsBeSignature,
  elfSignature,
  peSignature,
  gzipSignature,
  xzSignature,
  zipSignature,
  pemSignature,
  dtbSignature,
];

export const ALL_SIGNATURES: readonly Signature[] = [...TIER1_SIGNATURES, ...TIER2_SIGNATURES];
export { TIER2_SIGNATURES };
export * from './types';
