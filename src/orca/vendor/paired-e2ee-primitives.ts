// Vendored from stablyai/orca src/shared/paired-e2ee-primitives.ts @ 8538b07f9a4 (MIT). Local changes: none.
// Reviewed against stablyai/orca src/shared/remote-runtime/e2ee/paired-e2ee-primitives.ts @ 4b6136e0ca3: upstream changes since the vendored commit are refactors only (moves, imports, an optional secretbox hook, opt-in runtime auth capabilities); wire behaviour is the same.
import type { SecretboxOpen } from './mobile-e2ee-v2-framing'

// Inject platform adapters for Node, browser and Hermes NaCl/base64 differences, size limits and Buffer availability.
export type PairedE2EEKeyPair = { publicKey: Uint8Array; secretKey: Uint8Array }

export type PairedE2EEV2KeySchedule = {
  mobileToDesktopKey: Uint8Array
  desktopToMobileKey: Uint8Array
  sessionId: Uint8Array
  transcriptHash: Uint8Array
}

export type PairedE2EEPrimitives = {
  generateKeyPair: () => PairedE2EEKeyPair
  deriveSharedKey: (ourSecretKey: Uint8Array, peerPublicKey: Uint8Array) => Uint8Array
  randomBytes: (length: number) => Uint8Array
  encodeBase64: (bytes: Uint8Array) => string
  // Throws on input the platform decoder rejects.
  decodeBase64: (value: string) => Uint8Array
  publicKeyFromBase64: (value: string) => Uint8Array
  publicKeyToBase64: (key: Uint8Array) => string
  sealLegacyText: (plaintext: string, sharedKey: Uint8Array) => string
  openLegacyText: (frame: string, sharedKey: Uint8Array) => string | null
  sealLegacyBinary: (plaintext: Uint8Array, sharedKey: Uint8Array) => Uint8Array<ArrayBuffer>
  openLegacyBinary: (frame: Uint8Array, sharedKey: Uint8Array) => Uint8Array | null
  // Phone-only native overrides avoid Hermes’ ~100x slower JS; absent overrides use tweetnacl, re-encoding and TextDecoder.
  openSecretbox?: SecretboxOpen
  // Null for anything but canonical padded base64.
  decodeCanonicalBase64?: (value: string) => Uint8Array | null
  decodeUtf8?: (bytes: Uint8Array) => string
  // Why injected: Node uses node:crypto, so the CLI's unbundled runtime needs no extra package.
  deriveV2KeySchedule: (args: {
    sharedSecret: Uint8Array
    transcript: Uint8Array
    clientNonce: Uint8Array
    desktopNonce: Uint8Array
  }) => PairedE2EEV2KeySchedule
}
