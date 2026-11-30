import assert from "node:assert/strict";
import { test } from "node:test";

import { redact } from "../src/redact";

test("hides known names, longest first", () => {
	assert.equal(redact("Jumped to billing-api / Fix invoices", ["billing", "billing-api", "Fix invoices"]), "Jumped to … / …");
});

test("hides file paths", () => {
	assert.equal(redact("worktree not found: id:abc::/home/me/Projects/acme/app", []), "worktree not found: id:abc::<path>");
	assert.equal(redact(String.raw`cannot open C:\Users\me\code\app\file.ts`, []), "cannot open <path>");
	assert.equal(redact("ws://127.0.0.1:6770 ok", []), "ws://127.0.0.1:6770 ok");
});

test("ignores very short names", () => {
	assert.equal(redact("api is up", ["ap"]), "api is up");
});
