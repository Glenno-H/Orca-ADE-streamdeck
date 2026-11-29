// Vendored from stablyai/orca src/shared/mobile-pairing-protocol-limits.ts @ 8538b07f9a4 (MIT). Local changes: none.
// Reviewed against stablyai/orca src/shared/remote-runtime/pairing/mobile-pairing-protocol-limits.ts @ 4b6136e0ca3: upstream changes since the vendored commit are refactors only (moves, imports, an optional secretbox hook, opt-in runtime auth capabilities); wire behaviour is the same.
export const PAIRING_CODE_MAX_CHARACTERS = 128 * 1024
export const PAIRING_INPUT_MAX_CHARACTERS = PAIRING_CODE_MAX_CHARACTERS + 1024
export const PAIRING_ENDPOINT_MAX_CHARACTERS = 16 * 1024
export const PAIRING_DEVICE_TOKEN_MAX_CHARACTERS = 64 * 1024
export const PAIRING_PUBLIC_KEY_MAX_CHARACTERS = 4 * 1024
export const PAIRING_RELAY_URL_MAX_CHARACTERS = 2048
