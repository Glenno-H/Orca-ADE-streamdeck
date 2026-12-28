import assert from "node:assert/strict";
import { test } from "node:test";

import { endpointsFor, fallbackPorts, portOf } from "../src/orca/endpoints";

test("fallback ports follow Orca's ladder and skip the dev port", () => {
	const ports = fallbackPorts(6768);
	assert.equal(ports[0], 6770);
	assert.ok(!ports.includes(6769));
	assert.equal(ports[ports.length - 1], 6799);
	assert.equal(ports.length, 30);
});

test("this PC on the paired port first, then the fallbacks", () => {
	const list = endpointsFor("ws://192.168.1.20:6768");
	assert.equal(list[0], "ws://127.0.0.1:6768");
	assert.equal(list[1], "ws://127.0.0.1:6770");
	assert.ok(list.includes("ws://127.0.0.1:6799"));
});

test("the port Orca saved goes first, without repeats", () => {
	const random = endpointsFor("ws://192.168.1.20:6768", undefined, 6030);
	assert.deepEqual(random.slice(0, 3), ["ws://127.0.0.1:6030", "ws://127.0.0.1:6768", "ws://127.0.0.1:6770"]);
	assert.equal(random.length, 32);
	assert.equal(endpointsFor("ws://192.168.1.20:6768", undefined, 6770).length, 31);
	assert.deepEqual(endpointsFor("ws://192.168.1.20:6768", "10.0.0.5", 6030), ["ws://10.0.0.5:6768"]);
});

test("a typed address is used on its own", () => {
	assert.deepEqual(endpointsFor("ws://192.168.1.20:6768", "127.0.0.1:6770"), ["ws://127.0.0.1:6770"]);
	assert.deepEqual(endpointsFor("ws://192.168.1.20:6768", "10.0.0.5"), ["ws://10.0.0.5:6768"]);
	assert.deepEqual(endpointsFor("ws://192.168.1.20:6768", "wss://example.test:443"), ["wss://example.test:443"]);
	assert.equal(endpointsFor("ws://192.168.1.20:6768", "   ").length, 31);
});

test("bad endpoints fall back to Orca's default port", () => {
	assert.equal(portOf("not a url"), 6768);
	assert.equal(portOf("ws://host"), 6768);
});
