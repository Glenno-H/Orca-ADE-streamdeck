import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Orca's userData on Windows. It writes the port here whenever it can't have its usual one,
 * including the random port it takes when Windows has reserved the whole fallback ladder.
 */
export function savedPortFile(env: NodeJS.ProcessEnv = process.env): string {
	return join(env.APPDATA || join(homedir(), "AppData", "Roaming"), "orca", "mobile-ws-fallback-port.json");
}

/** The port Orca last moved to; undefined when it is on its usual port or the file can't be read. */
export function readSavedPort(file: string = savedPortFile()): number | undefined {
	try {
		const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
		const port = typeof parsed === "object" && parsed !== null && "port" in parsed ? parsed.port : undefined;
		return typeof port === "number" && Number.isInteger(port) && port > 0 && port <= 65535 ? port : undefined;
	} catch {
		return undefined;
	}
}
