/** Tier 2 signatures (milestone 9). */
import type { Signature } from '../types';
import { bzip2Signature, lz4Signature, lzmaAloneSignature, zstdSignature } from './compress';
import {
  androidBootSignature,
  espImageSignature,
  trxSignature,
} from './firmware';
import {
  derCertificateSignature,
  jpegSignature,
  pdfSignature,
  pngSignature,
  sqliteSignature,
  tarSignature,
} from './files';
import {
  cramfsBeSignature,
  cramfsSignature,
  jffs2Signature,
  ubiEcSignature,
  ubifsSignature,
  ubiVidSignature,
} from './flash';

export const TIER2_SIGNATURES: readonly Signature[] = [
  jffs2Signature,
  cramfsSignature,
  cramfsBeSignature,
  ubiEcSignature,
  ubiVidSignature,
  ubifsSignature,
  zstdSignature,
  lz4Signature,
  bzip2Signature,
  lzmaAloneSignature,
  trxSignature,
  androidBootSignature,
  espImageSignature,
  pngSignature,
  jpegSignature,
  pdfSignature,
  sqliteSignature,
  derCertificateSignature,
  tarSignature,
];
