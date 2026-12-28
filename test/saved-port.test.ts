import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { readSavedPort, savedPortFile } from "../src/orca/saved-port";

test("reads the port Orca saved and ignores missing or junk files", () => {
	const dir = mkdtempSync(join(tmpdir(), "saved-port-"));
	try {
		const file = join(dir, "port.json");
		assert.equal(readSavedPort(file), undefined);
		for (const [content, expected] of [
			['{"port":6030}', 6030],
			['{"port":"6030"}', undefined],
			['{"port":0}', undefined],
			['{"port":70000}', undefined],
			["null", undefined],
			["{", undefined],
		] as const) {
			writeFileSync(file, content);
			assert.equal(readSavedPort(file), expected, content);
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("looks in Orca's folder under APPDATA", () => {
	assert.equal(savedPortFile({ APPDATA: "/appdata" }), join("/appdata", "orca", "mobile-ws-fallback-port.json"));
});
