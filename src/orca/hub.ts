// Keeps an up-to-date list of agents across every Orca host the paired desktop can reach. Each
// host pushes its tab changes over a subscription (session.tabs.subscribeAll); a host that can't
// stream is asked every couple of seconds instead. Talks to Orca only through `Rpc`, so it can be
// tested without a network.
import { agentsFromSnapshots, rankForAuto, worktreeInfoFromPs, type Agent, type WorktreeInfo, type WireSnapshot } from "./agents";

/** The slice of OrcaConnection the hub needs. */
export interface Rpc {
	call<T = unknown>(method: string, params?: unknown, opts?: { executionHost?: string; timeoutMs?: number }): Promise<T>;
	/** Streaming requests. Optional: without it the hub polls. */
	subscribe?(
		method: string,
		params: unknown,
		onFrame: (result: unknown) => void,
		opts?: { executionHost?: string; onError?: (err: Error) => void },
	): { close(): void };
}

/** Capabilities the plugin tells Orca it understands, so chat agents come back with real titles and status. */
export const CLIENT_CAPABILITIES = [
	"agent-session.structured.v1",
	"agent-session.structured.claude.v1",
	"agent-session.structured.registered-agents.v1",
	"agent-session.current-requests.v1",
];

const DESKTOP_RELAY_CAPABILITY = "mobile.desktop-relay.v1";
/** The desktop itself (no executionHost on requests). */
export const DESKTOP_HOST = "desktop";

export type Host = { hostId: string; label: string; executionHost?: string };

export type HubOptions = {
	pollMs?: number;
	/**
	 * After switching worktree, re-send "select this tab" at these delays (ms). The desktop only
	 * hears tab changes for the worktree it is showing, and starts listening a moment after it
	 * switches, so a single immediate request is usually lost.
	 */
	tabRetryMs?: readonly number[];
	/** How often to re-read the host list. */
	slowRefreshMs?: number;
	/** Re-read worktree names and unread flags every this many rounds while polling tabs. */
	worktreeEvery?: number;
	/** …and every this many rounds while tabs are streamed (names and unread flags aren't in the stream). */
	streamedWorktreeEvery?: number;
	/** How long a new tab stream may take to send its first snapshot before the host falls back to polling. */
	streamStartTimeoutMs?: number;
	/** After a stream fails, poll for this long before trying a stream again. */
	streamRetryMs?: number;
	log?: (level: "debug" | "info" | "warn" | "error", msg: string) => void;
};

type HostState = {
	worktrees: Map<string, WorktreeInfo>;
	agents: Agent[];
	error?: string;
	/** The open tab stream, if any. */
	stream?: { close(): void };
	/** True once the stream has delivered its first full snapshot. */
	live: boolean;
	startedAt: number;
	/** Latest snapshot per worktree, kept up to date from the stream. */
	snapshots: Map<string, WireSnapshot>;
	/** While set, poll instead of streaming (after a failure). */
	pollUntil: number;
};

const newHostState = (): HostState => ({ worktrees: new Map(), agents: [], live: false, startedAt: 0, snapshots: new Map(), pollUntil: 0 });

export class OrcaHub {
	readonly #rpc: Rpc;
	readonly #pollMs: number;
	readonly #tabRetryMs: readonly number[];
	#revealSeq = 0;
	readonly #slowMs: number;
	readonly #worktreeEvery: number;
	readonly #streamedWorktreeEvery: number;
	readonly #streamStartTimeoutMs: number;
	readonly #streamRetryMs: number;
	#round = 0;
	/** Time of the latest refresh round: streams use it so retries follow the same clock as polling. */
	#now = 0;
	readonly #log: NonNullable<HubOptions["log"]>;
	#hosts: Host[] = [];
	#byHost = new Map<string, HostState>();
	#agents: Agent[] = [];
	#listeners = new Set<(agents: readonly Agent[]) => void>();
	#timer: ReturnType<typeof setTimeout> | undefined;
	#running = false;
	#lastSlow = 0;
	#relaySupported = false;

	constructor(rpc: Rpc, opts: HubOptions = {}) {
		this.#rpc = rpc;
		this.#pollMs = opts.pollMs ?? 1500;
		this.#tabRetryMs = opts.tabRetryMs ?? [350, 1000, 2500];
		this.#slowMs = opts.slowRefreshMs ?? 30_000;
		this.#worktreeEvery = Math.max(1, opts.worktreeEvery ?? 2);
		this.#streamedWorktreeEvery = Math.max(1, opts.streamedWorktreeEvery ?? 7);
		this.#streamStartTimeoutMs = opts.streamStartTimeoutMs ?? 15_000;
		this.#streamRetryMs = opts.streamRetryMs ?? 5 * 60_000;
		this.#log = opts.log ?? (() => {});
	}

	get agents(): readonly Agent[] {
		return this.#agents;
	}

	get hosts(): readonly Host[] {
		return this.#hosts;
	}

	/** Per-host problems from the last refresh, for the diagnostics log. */
	get hostErrors(): ReadonlyMap<string, string> {
		const out = new Map<string, string>();
		for (const [id, state] of this.#byHost) if (state.error) out.set(id, state.error);
		return out;
	}

	onChange(listener: (agents: readonly Agent[]) => void): () => void {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	}

	/** Starts polling. Call when the connection becomes connected. */
	start(): void {
		if (this.#running) return;
		this.#running = true;
		this.#lastSlow = 0;
		void this.#loop();
	}

	/** Stops polling and streaming and clears what it knew. Call when the connection drops. */
	stop(): void {
		this.#running = false;
		clearTimeout(this.#timer);
		this.#timer = undefined;
		for (const state of this.#byHost.values()) this.#closeStream(state);
		this.#byHost.clear();
		this.#setAgents([]);
	}

	/** A neutral name for logs: "this PC" or "server N", never the server's own name. */
	hostTag(hostId: string): string {
		if (hostId === DESKTOP_HOST) return "this PC";
		const index = this.#hosts.filter((h) => h.hostId !== DESKTOP_HOST).findIndex((h) => h.hostId === hostId);
		return `server ${index < 0 ? "?" : index + 1}`;
	}

	/** True when the host's tabs arrive by stream rather than polling. */
	isStreaming(hostId: string): boolean {
		return this.#byHost.get(hostId)?.live === true;
	}

	async #loop(): Promise<void> {
		if (!this.#running) return;
		try {
			await this.refresh();
		} catch (err) {
			this.#log("warn", `refresh failed: ${message(err)}`);
		}
		if (this.#running) this.#timer = setTimeout(() => void this.#loop(), this.#pollMs);
	}

	/** One round: (sometimes) hosts and names, then every host's tabs. Exposed for tests. */
	async refresh(now = Date.now()): Promise<void> {
		const slow = now - this.#lastSlow >= this.#slowMs;
		if (slow) {
			this.#lastSlow = now;
			await this.#refreshHosts();
		}
		this.#now = now;
		const round = this.#round++;
		await Promise.all(this.#hosts.map((host) => this.#refreshHost(host, slow, round, now)));
		this.#publish();
	}

	#publish(): void {
		this.#setAgents(rankForAuto(this.#hosts.flatMap((h) => this.#byHost.get(h.hostId)?.agents ?? [])));
	}

	async #refreshHosts(): Promise<void> {
		const hosts: Host[] = [{ hostId: DESKTOP_HOST, label: "This PC" }];
		try {
			const status = await this.#rpc.call<{ capabilities?: unknown }>("status.get", null, { timeoutMs: 8000 });
			this.#relaySupported = Array.isArray(status?.capabilities) && status.capabilities.includes(DESKTOP_RELAY_CAPABILITY);
		} catch (err) {
			this.#log("warn", `status.get failed: ${message(err)}`);
		}
		if (this.#relaySupported) {
			try {
				const res = await this.#rpc.call<{ hosts?: { hostId?: unknown; label?: unknown; relay?: unknown }[] }>("mobileRelay.hosts.list", null, { timeoutMs: 8000 });
				for (const h of res?.hosts ?? []) {
					if (typeof h.hostId !== "string") continue;
					if (h.relay !== "ready") {
						this.#log("info", `a server isn't reachable through the desktop (${String(h.relay)})`);
						continue;
					}
					hosts.push({ hostId: h.hostId, label: typeof h.label === "string" ? h.label : h.hostId, executionHost: h.hostId });
				}
			} catch (err) {
				this.#log("warn", `mobileRelay.hosts.list failed: ${message(err)}`);
			}
		} else {
			this.#log("info", "desktop doesn't offer remote hosts to phones; showing this PC's agents only");
		}
		const ids = new Set(hosts.map((h) => h.hostId));
		for (const [id, state] of this.#byHost) {
			if (ids.has(id)) continue;
			this.#closeStream(state);
			this.#byHost.delete(id);
		}
		this.#hosts = hosts;
	}

	async #refreshHost(host: Host, slow: boolean, round: number, now: number): Promise<void> {
		let state = this.#byHost.get(host.hostId);
		if (!state) {
			state = newHostState();
			this.#byHost.set(host.hostId, state);
		}
		const opts = { executionHost: host.executionHost, timeoutMs: 8000 };
		this.#maybeStream(host, state, now);
		const every = state.live ? this.#streamedWorktreeEvery : this.#worktreeEvery;
		if (slow || round % every === 0) {
			try {
				state.worktrees = worktreeInfoFromPs(await this.#rpc.call("worktree.ps", { limit: 1000 }, opts));
				if (state.live) this.#rebuild(host.hostId, state);
			} catch (err) {
				this.#log("debug", `worktree.ps on ${this.hostTag(host.hostId)} failed: ${message(err)}`);
			}
		}
		if (state.live) return;
		try {
			const res = await this.#rpc.call<{ snapshots?: WireSnapshot[] }>("session.tabs.listAll", null, opts);
			state.agents = agentsFromSnapshots(host.hostId, res?.snapshots ?? [], state.worktrees);
			state.error = undefined;
		} catch (err) {
			// Keep the last known agents for a flaky host rather than blanking its keys.
			state.error = message(err);
			this.#log("warn", `session.tabs.listAll on ${this.hostTag(host.hostId)} failed: ${state.error}`);
		}
	}

	/** Opens the host's tab stream when it can, and gives up on one that never starts. */
	#maybeStream(host: Host, state: HostState, now: number): void {
		if (!this.#rpc.subscribe) return;
		if (state.stream && !state.live && now - state.startedAt > this.#streamStartTimeoutMs) {
			this.#log("info", `${this.hostTag(host.hostId)}: tab stream didn't start; polling instead`);
			this.#streamFailed(state, now);
			return;
		}
		if (state.stream || now < state.pollUntil) return;
		state.startedAt = now;
		state.live = false;
		state.snapshots = new Map();
		const stream = this.#rpc.subscribe(
			"session.tabs.subscribeAll",
			null,
			(frame) => {
				if (state.stream !== stream) return;
				this.#onFrame(host, state, frame);
			},
			{
				executionHost: host.executionHost,
				onError: (err) => {
					if (state.stream !== stream) return;
					this.#log("info", `${this.hostTag(host.hostId)}: tab stream refused (${message(err)}); polling instead`);
					this.#streamFailed(state, this.#now);
				},
			},
		);
		state.stream = stream;
	}

	#onFrame(host: Host, state: HostState, frame: unknown): void {
		const f = frame as { type?: unknown; snapshots?: unknown; worktree?: unknown; removed?: unknown } | null;
		if (f?.type === "snapshots" && Array.isArray(f.snapshots)) {
			state.snapshots = new Map();
			for (const snap of f.snapshots as WireSnapshot[]) if (typeof snap?.worktree === "string") state.snapshots.set(snap.worktree, snap);
			if (!state.live) this.#log("info", `${this.hostTag(host.hostId)}: tab changes are now pushed by Orca`);
			state.live = true;
			state.error = undefined;
		} else if (f?.type === "updated" && typeof f.worktree === "string") {
			if (f.removed === true) state.snapshots.delete(f.worktree);
			else state.snapshots.set(f.worktree, f as WireSnapshot);
		} else if (f?.type === "end") {
			// The host closed the stream: open a fresh one on the next round.
			this.#closeStream(state);
			return;
		} else {
			return;
		}
		if (state.live) {
			this.#rebuild(host.hostId, state);
			this.#publish();
		}
	}

	#rebuild(hostId: string, state: HostState): void {
		state.agents = agentsFromSnapshots(hostId, [...state.snapshots.values()], state.worktrees);
	}

	#streamFailed(state: HostState, now: number): void {
		this.#closeStream(state);
		state.pollUntil = now + this.#streamRetryMs;
	}

	#closeStream(state: HostState): void {
		const stream = state.stream;
		state.stream = undefined;
		state.live = false;
		state.snapshots = new Map();
		try {
			stream?.close();
		} catch {
			// already closed
		}
	}

	#setAgents(agents: Agent[]): void {
		if (sameAgents(this.#agents, agents)) return;
		this.#agents = agents;
		for (const listener of this.#listeners) listener(agents);
	}

	/**
	 * Asks Orca to show an agent: switch the desktop to its worktree, then to its tab.
	 * `navigation: "all"` asks the host to move every attached window, including the desktop's.
	 */
	async reveal(agent: Agent): Promise<void> {
		const seq = ++this.#revealSeq;
		const opts = { executionHost: this.#hosts.find((h) => h.hostId === agent.hostId)?.executionHost, timeoutMs: 8000 };
		const worktree = `id:${agent.worktreeId}`;
		const selectTab = () =>
			this.#rpc.call("session.tabs.activate", { worktree, tabId: agent.tabId, ...(agent.leafId ? { leafId: agent.leafId } : {}), navigation: "all" }, opts);
		await this.#rpc.call("worktree.activate", { worktree, navigation: "all" }, opts);
		await selectTab();
		// Repeat once the desktop has had time to start listening to the new worktree's tabs. A newer
		// jump cancels the rest, so pressing another key doesn't get pulled back here.
		for (const delay of this.#tabRetryMs) {
			setTimeout(() => {
				if (seq !== this.#revealSeq) return;
				selectTab().catch((err) => this.#log("debug", `tab re-select failed: ${message(err)}`));
			}, delay);
		}
	}
}

function sameAgents(a: readonly Agent[], b: readonly Agent[]): boolean {
	if (a.length !== b.length) return false;
	return a.every((x, i) => {
		const y = b[i]!;
		return x.key === y.key && x.state === y.state && x.title === y.title && x.worktreeName === y.worktreeName && x.toolName === y.toolName && x.interrupted === y.interrupted && x.unread === y.unread;
	});
}

function message(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}
