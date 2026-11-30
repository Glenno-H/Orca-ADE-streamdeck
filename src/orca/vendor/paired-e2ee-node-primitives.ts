// Vendored from stablyai/orca src/shared/paired-e2ee-node-primitives.ts @ 8538b07f9a4 (MIT). Local changes: none.
// Reviewed against stablyai/orca src/shared/remote-runtime/e2ee/node/paired-e2ee-node-primitives.ts @ 4b6136e0ca3: upstream changes since the vendored commit are refactors only (moves, imports, an optional secretbox hook, opt-in runtime auth capabilities); wire behaviour is the same.
import nacl from 'tweetnacl'
import {
  decrypt,
  decryptBytes,
  deriveSharedKey,
  encrypt,
  encryptBytes,
  generateKeyPair,
  publicKeyFromBase64,
  publicKeyToBase64
} from './e2ee-crypto'
import { deriveMobileE2EEV2KeySchedule } from './mobile-e2ee-v2-node-key-schedule'
import type { PairedE2EEPrimitives } from './paired-e2ee-primitives'

export const NODE_PAIRED_E2EE_PRIMITIVES: PairedE2EEPrimitives = {
  generateKeyPair,
  deriveSharedKey,
  randomBytes: (length) => nacl.randomBytes(length),
  encodeBase64: (bytes) => Buffer.from(bytes).toString('base64'),
  decodeBase64: (value) => Uint8Array.from(Buffer.from(value, 'base64')),
  publicKeyFromBase64,
  publicKeyToBase64,
  sealLegacyText: encrypt,
  openLegacyText: decrypt,
  sealLegacyBinary: encryptBytes,
  openLegacyBinary: decryptBytes,
  deriveV2KeySchedule: deriveMobileE2EEV2KeySchedule
}
