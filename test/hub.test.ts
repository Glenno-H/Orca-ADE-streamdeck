import assert from "node:assert/strict";
import { test } from "node:test";

import { OrcaHub, type Rpc } from "../src/orca/hub";

type Call = { method: string; params: unknown; executionHost?: string };

function fakeRpc(handlers: Record<string, (params: unknown, host?: string) => unknown>): Rpc & { calls: Call[] } {
	const calls: Call[] = [];
	return {
		calls,
		async call<T>(method: string, params?: unknown, opts?: { executionHost?: string }): Promise<T> {
			calls.push({ method, params, executionHost: opts?.executionHost });
			const handler = handlers[method];
			if (!handler) throw new Error(`unexpected ${method}`);
			return handler(params, opts?.executionHost) as T;
		},
	};
}

const tabs = (state: string, id = "s1") => ({
	snapshots: [{ worktree: `repo::/srv/${id}`, tabs: [{ type: "agent-session", id: `agent-session:${id}`, title: id, sessionId: id, agent: "claude", isActive: true, chatStatus: { state, updatedAt: 1 } }] }],
});

test("lists agents from the desktop and every ready remote host", async () => {
	const rpc = fakeRpc({
		"status.get": () => ({ capabilities: ["mobile.desktop-relay.v1"] }),
		"mobileRelay.hosts.list": () => ({ hosts: [
			{ hostId: "runtime:gkw", label: "GKW-Dev", relay: "ready" },
			{ hostId: "runtime:old", label: "Old box", relay: "update-needed" },
		] }),
		"worktree.ps": (_p, host) => ({ worktrees: host ? [{ worktreeId: "repo::/srv/remote", displayName: "Remote WT" }] : [] }),
		"session.tabs.listAll": (_p, host) => (host === "runtime:gkw" ? tabs("blocked", "remote") : tabs("working", "local")),
	});
	const hub = new OrcaHub(rpc, { worktreeEvery: 1000 });
	let changes = 0;
	hub.onChange(() => changes++);
	await hub.refresh(1_000_000);
	assert.deepEqual(hub.hosts.map((h) => h.hostId), ["desktop", "runtime:gkw"]);
	assert.deepEqual(hub.agents.map((a) => [a.hostId, a.state, a.worktreeName]), [
		["runtime:gkw", "blocked", "Remote WT"],
		["desktop", "working", "local"],
	]);
	assert.equal(changes, 1);
	// Never asks the host that isn't ready.
	assert.ok(!rpc.calls.some((c) => c.executionHost === "runtime:old"));

	// A quiet second round (within the slow window) only re-reads tabs, and reports no change.
	rpc.calls.length = 0;
	await hub.refresh(1_000_500);
	assert.deepEqual(rpc.calls.map((c) => c.method).sort(), ["session.tabs.listAll", "session.tabs.listAll"]);
	assert.equal(changes, 1);
});

test("old desktops without relay support still show this PC's agents", async () => {
	const rpc = fakeRpc({
		"status.get": () => ({ capabilities: [] }),
		"worktree.ps": () => ({ worktrees: [] }),
		"session.tabs.listAll": () => tabs("waiting"),
	});
	const hub = new OrcaHub(rpc);
	await hub.refresh(1_000_000);
	assert.equal(hub.agents.length, 1);
	assert.ok(!rpc.calls.some((c) => c.method === "mobileRelay.hosts.list"));
});

test("a failing host keeps its last agents and reports the error", async () => {
	let fail = false;
	const rpc = fakeRpc({
		"status.get": () => ({ capabilities: [] }),
		"worktree.ps": () => ({ worktrees: [] }),
		"session.tabs.listAll": () => {
			if (fail) throw new Error("timeout");
			return tabs("working");
		},
	});
	const hub = new OrcaHub(rpc);
	await hub.refresh(1_000_000);
	fail = true;
	await hub.refresh(1_000_100);
	assert.equal(hub.agents.length, 1);
	assert.equal(hub.hostErrors.get("desktop"), "timeout");
});

test("reveal switches worktree then tab on the agent's own host, for every window", async () => {
	const rpc = fakeRpc({
		"status.get": () => ({ capabilities: ["mobile.desktop-relay.v1"] }),
		"mobileRelay.hosts.list": () => ({ hosts: [{ hostId: "runtime:gkw", label: "GKW-Dev", relay: "ready" }] }),
		"worktree.ps": () => ({ worktrees: [] }),
		"session.tabs.listAll": (_p, host) => (host ? tabs("blocked", "remote") : { snapshots: [] }),
		"worktree.activate": () => ({}),
		"session.tabs.activate": () => ({}),
	});
	const hub = new OrcaHub(rpc, { tabRetryMs: [] });
	await hub.refresh(1_000_000);
	rpc.calls.length = 0;
	await hub.reveal(hub.agents[0]!);
	assert.deepEqual(rpc.calls, [
		{ method: "worktree.activate", params: { worktree: "id:repo::/srv/remote", navigation: "all" }, executionHost: "runtime:gkw" },
		{ method: "session.tabs.activate", params: { worktree: "id:repo::/srv/remote", tabId: "agent-session:remote", navigation: "all" }, executionHost: "runtime:gkw" },
	]);
});

test("stop clears agents", async () => {
	const rpc = fakeRpc({ "status.get": () => ({}), "worktree.ps": () => ({}), "session.tabs.listAll": () => tabs("working") });
	const hub = new OrcaHub(rpc);
	await hub.refresh(1_000_000);
	hub.stop();
	assert.equal(hub.agents.length, 0);
});

test("reveal re-selects the tab after the desktop has switched, and a newer jump cancels it", async () => {
	const rpc = fakeRpc({
		"status.get": () => ({ capabilities: [] }),
		"worktree.ps": () => ({ worktrees: [] }),
		"session.tabs.listAll": () => ({ snapshots: [
			{ worktree: "repo::/srv/a", tabs: [{ type: "agent-session", id: "agent-session:a", title: "a", sessionId: "a", agent: "claude", isActive: false, chatStatus: { state: "working", updatedAt: 1 } }] },
			{ worktree: "repo::/srv/b", tabs: [{ type: "agent-session", id: "agent-session:b", title: "b", sessionId: "b", agent: "claude", isActive: false, chatStatus: { state: "working", updatedAt: 2 } }] },
		] }),
		"worktree.activate": () => ({}),
		"session.tabs.activate": () => ({}),
	});
	const hub = new OrcaHub(rpc, { tabRetryMs: [20, 40] });
	await hub.refresh(1_000_000);
	const [first, second] = hub.agents;
	rpc.calls.length = 0;
	await hub.reveal(first!);
	await new Promise((r) => setTimeout(r, 60));
	const tabCalls = (key: string) => rpc.calls.filter((c) => c.method === "session.tabs.activate" && (c.params as { tabId: string }).tabId === key).length;
	assert.equal(tabCalls(first!.tabId), 3); // immediately, then twice more
	rpc.calls.length = 0;
	await hub.reveal(first!);
	await hub.reveal(second!); // a newer jump cancels the first one's repeats
	await new Promise((r) => setTimeout(r, 60));
	assert.equal(tabCalls(first!.tabId), 1);
	assert.equal(tabCalls(second!.tabId), 3);
});

// ---- pushed updates ----

type FakeStream = { method: string; host?: string; onFrame: (f: unknown) => void; onError?: (e: Error) => void; closed: boolean };

function streamingRpc(handlers: Record<string, (params: unknown, host?: string) => unknown>) {
	const base = fakeRpc(handlers);
	const streams: FakeStream[] = [];
	return Object.assign(base, {
		streams,
		subscribe(method: string, _params: unknown, onFrame: (f: unknown) => void, opts?: { executionHost?: string; onError?: (e: Error) => void }) {
			const s: FakeStream = { method, host: opts?.executionHost, onFrame, onError: opts?.onError, closed: false };
			streams.push(s);
			return { close: () => void (s.closed = true) };
		},
	});
}

const chatTab = (id: string, state: string) => ({ type: "agent-session", id: `agent-session:${id}`, title: id, sessionId: id, agent: "claude", isActive: false, chatStatus: { state, updatedAt: 1 } });
const basics = {
	"status.get": () => ({ capabilities: ["mobile.desktop-relay.v1"] }),
	"mobileRelay.hosts.list": () => ({ hosts: [{ hostId: "runtime:srv", label: "My Secret Server", relay: "ready" }] }),
	"worktree.ps": () => ({ worktrees: [] }),
	"session.tabs.listAll": () => ({ snapshots: [] }),
};

test("tab changes are pushed: no more asking once the stream is live", async () => {
	const rpc = streamingRpc(basics);
	const hub = new OrcaHub(rpc, { streamedWorktreeEvery: 1000 });
	await hub.refresh(1_000_000);
	assert.deepEqual(rpc.streams.map((s) => [s.method, s.host]), [["session.tabs.subscribeAll", undefined], ["session.tabs.subscribeAll", "runtime:srv"]]);
	const server = rpc.streams[1]!;
	server.onFrame({ type: "snapshots", snapshots: [{ worktree: "r::/srv/a", tabs: [chatTab("a", "working")] }] });
	assert.equal(hub.isStreaming("runtime:srv"), true);
	assert.deepEqual(hub.agents.map((a) => a.state), ["working"]);
	// A worktree update arrives on its own, with no request.
	server.onFrame({ type: "updated", worktree: "r::/srv/a", tabs: [chatTab("a", "blocked")] });
	assert.deepEqual(hub.agents.map((a) => a.state), ["blocked"]);
	server.onFrame({ type: "updated", worktree: "r::/srv/b", tabs: [chatTab("b", "working")] });
	assert.equal(hub.agents.length, 2);
	server.onFrame({ type: "updated", worktree: "r::/srv/b", removed: true });
	assert.equal(hub.agents.length, 1);
	// Later rounds don't ask that server for its tabs.
	rpc.calls.length = 0;
	await hub.refresh(1_000_100);
	assert.ok(!rpc.calls.some((c) => c.method === "session.tabs.listAll" && c.executionHost === "runtime:srv"));
	assert.ok(rpc.calls.some((c) => c.method === "session.tabs.listAll" && c.executionHost === undefined), "the desktop, whose stream hasn't started, is still asked");
});

test("a refused stream falls back to asking, and tries again later", async () => {
	const rpc = streamingRpc(basics);
	const hub = new OrcaHub(rpc, { streamRetryMs: 10_000 });
	await hub.refresh(1_000_000);
	rpc.streams[1]!.onError?.(new Error("method_not_supported"));
	assert.equal(rpc.streams[1]!.closed, true);
	rpc.calls.length = 0;
	await hub.refresh(1_000_100);
	assert.ok(rpc.calls.some((c) => c.method === "session.tabs.listAll" && c.executionHost === "runtime:srv"));
	assert.equal(rpc.streams.filter((s) => s.host === "runtime:srv").length, 1, "no new stream yet");
	await hub.refresh(1_020_000);
	assert.equal(rpc.streams.filter((s) => s.host === "runtime:srv").length, 2, "tries the stream again after the wait");
});

test("a stream that never sends its first snapshot is dropped for polling", async () => {
	const rpc = streamingRpc(basics);
	const hub = new OrcaHub(rpc, { streamStartTimeoutMs: 5_000 });
	await hub.refresh(1_000_000);
	await hub.refresh(1_010_000);
	assert.equal(rpc.streams[1]!.closed, true);
	assert.equal(hub.isStreaming("runtime:srv"), false);
});

test("stop closes every stream; logs name hosts neutrally", async () => {
	const rpc = streamingRpc(basics);
	const hub = new OrcaHub(rpc);
	await hub.refresh(1_000_000);
	assert.equal(hub.hostTag("desktop"), "this PC");
	assert.equal(hub.hostTag("runtime:srv"), "server 1");
	hub.stop();
	assert.ok(rpc.streams.every((s) => s.closed));
});
