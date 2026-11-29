// Vendored from stablyai/orca src/shared/paired-e2ee-handshake-deadline.ts @ 8538b07f9a4 (MIT). Local changes: none.
// Reviewed against stablyai/orca src/shared/remote-runtime/e2ee/paired-e2ee-handshake-deadline.ts @ 4b6136e0ca3: upstream changes since the vendored commit are refactors only (moves, imports, an optional secretbox hook, opt-in runtime auth capabilities); wire behaviour is the same.
/**
 * How long a paired socket may take from open to authenticated, on both ends. The desktop closes a
 * socket that has not authenticated by then, so a phone that gives up sooner drops slow links the
 * desktop would still have accepted.
 */
export const PAIRED_E2EE_HANDSHAKE_DEADLINE_MS = 10_000
