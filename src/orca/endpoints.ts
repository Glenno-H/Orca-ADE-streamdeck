// Where to look for the Orca desktop on this PC. Orca prefers the port in the pairing code, but
// if that port is taken at startup (Windows can reserve port blocks for Hyper-V / WSL after a
// reboot) it moves to the next free port on a fixed ladder, or a random port if the whole ladder
// is taken, and saves it (see saved-port.ts). Mirrors Orca's wsFallbackPortLadder
// (ws-fallback-port-store.ts).

/** Orca keeps this port for its development build, so the ladder skips it. */
const DEV_PINNED_WS_PORT = 6769;
const FALLBACK_LADDER_SIZE = 31;

export function fallbackPorts(preferred: number): number[] {
	const last = Math.min(65535, preferred + FALLBACK_LADDER_SIZE);
	const ports: number[] = [];
	for (let port = preferred + 1; port <= last; port++) if (port !== DEV_PINNED_WS_PORT) ports.push(port);
	return ports;
}

export function portOf(endpoint: string): number {
	try {
		const port = Number(new URL(endpoint).port);
		return Number.isInteger(port) && port > 0 ? port : 6768;
	} catch {
		return 6768;
	}
}

/**
 * Addresses to try, in order. A typed address wins on its own. Otherwise, on this PC: the port
 * Orca saved, the pairing code's port, then Orca's fallback ports. Only an Orca whose key matches
 * the pairing is ever accepted, so trying other ports is safe.
 */
export function endpointsFor(offerEndpoint: string, typedAddress?: string, savedPort?: number): string[] {
	const preferred = portOf(offerEndpoint);
	const typed = typedAddress?.trim();
	if (typed) return [/^wss?:\/\//.test(typed) ? typed : `ws://${typed.includes(":") ? typed : `${typed}:${preferred}`}`];
	const ports = [...(savedPort === undefined ? [] : [savedPort]), preferred, ...fallbackPorts(preferred)];
	return [...new Set(ports)].map((port) => `ws://127.0.0.1:${port}`);
}
