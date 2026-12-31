/** Tier 1 signatures (milestone 4), one parser per format file. */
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

export * from './types';
