import assert from "node:assert/strict";
import { test } from "node:test";

import { filterForBoard, type Agent } from "../src/orca/agents";
import { FinishedJobs } from "../src/orca/finished-jobs";

const job = (tabId: string, state: Agent["state"], over: Partial<Agent> = {}): Agent => ({
	key: `h|w|${tabId}`, hostId: "h", worktreeId: "w", tabId, kind: "chat", agentType: "claude", title: tabId,
	worktreeName: "w", state, needsYou: false, interrupted: false, unread: false, updatedAt: 1, ...over,
});
const board = (jobs: FinishedJobs, agents: Agent[]) =>
	filterForBoard(jobs.apply(agents, "orca-or-key"), "active", (a) => jobs.isUnchecked(a.key)).map((a) => a.tabId);

test("jobs that finish on screen, or two in one worktree, stay until checked", () => {
	const jobs = new FinishedJobs();
	jobs.update([job("a", "working"), job("b", "working")], "orca-or-key", 0);
	// Orca never flags them unread (they finished while on screen).
	const done = [job("a", "done", { updatedAt: 2 }), job("b", "done", { updatedAt: 3 })];
	jobs.update(done, "orca-or-key", 0);
	assert.deepEqual(board(jobs, done), ["a", "b"]);
	assert.equal(jobs.apply(done, "orca-or-key")[0]!.unread, true);
	jobs.check("h|w|a");
	assert.deepEqual(board(jobs, done), ["b"]);
});

test("opening the worktree in Orca after it finished checks it, unless only key presses count", () => {
	for (const until of ["orca-or-key", "key"] as const) {
		const jobs = new FinishedJobs();
		jobs.update([job("a", "working")], until, 0);
		jobs.update([job("a", "done", { updatedAt: 2, unread: true })], until, 0);
		jobs.update([job("a", "done", { updatedAt: 2, unread: false })], until, 0);
		assert.equal(jobs.isUnchecked("h|w|a"), until === "key");
	}
});

test("jobs already finished when first seen keep Orca's rule; a dropped connection forgets nothing", () => {
	const jobs = new FinishedJobs();
	jobs.update([job("old", "done"), job("a", "working")], "orca-or-key", 0);
	jobs.update([job("old", "done"), job("a", "done", { updatedAt: 2 })], "orca-or-key", 0);
	assert.equal(jobs.isUnchecked("h|w|old"), false);
	jobs.update([], "orca-or-key", 0);
	assert.equal(jobs.isUnchecked("h|w|a"), true);
	jobs.update([job("old", "done")], "orca-or-key", 0);
	assert.equal(jobs.isUnchecked("h|w|a"), false);
});

test("Orca moving a done job's updatedAt, or an old job flashing working, is not a new finish", () => {
	const jobs = new FinishedJobs();
	const hour = 3_600_000;
	jobs.update([job("a", "done", { updatedAt: 5, stateStartedAt: 5 })], "orca-or-key", 10 * hour);
	jobs.update([job("a", "done", { updatedAt: 10 * hour, stateStartedAt: 5 })], "orca-or-key", 10 * hour + 1);
	assert.equal(jobs.isUnchecked("h|w|a"), false);
	jobs.update([job("a", "working", { stateStartedAt: 10 * hour })], "orca-or-key", 10 * hour + 2);
	jobs.update([job("a", "done", { updatedAt: 10 * hour + 3, stateStartedAt: 5 })], "orca-or-key", 10 * hour + 3);
	assert.equal(jobs.isUnchecked("h|w|a"), false);
	jobs.update([job("a", "working")], "orca-or-key", 11 * hour);
	jobs.update([job("a", "done", { updatedAt: 11 * hour + 9, stateStartedAt: 11 * hour + 5 })], "orca-or-key", 11 * hour + 10);
	assert.equal(jobs.isUnchecked("h|w|a"), true);
});
