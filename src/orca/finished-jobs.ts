// Remembers jobs that finish while the plugin is watching, so they stay on the board until you've
// checked them. Orca's own unread flag is per worktree, is never raised for a job that finishes on
// screen, and clears itself when its tab is on screen, so on its own it hides jobs you never looked at.
import type { Agent, AgentState } from "./agents";

/** What counts as checking a finished job. "orca": Orca's unread flag alone (the 0.7 behaviour). */
export type FinishedUntil = "orca-or-key" | "key" | "orca";

/** When the plugin last saw the job, by its own clock. */
type Seen = { state: AgentState; at: number };

// Orca hosts may run on other machines whose clocks differ a little from this PC's.
const CLOCK_SLACK_MS = 5 * 60_000;

/** When Orca says the job finished: the done state's start, else (chats) when its status arrived. */
const finishedAt = (a: Agent): number => a.stateStartedAt ?? a.updatedAt;

export class FinishedJobs {
	/** Finished, not yet checked: key → whether Orca has flagged its worktree unread since it finished. */
	#unchecked = new Map<string, { sawUnread: boolean }>();
	#seen = new Map<string, Seen>();

	/** Feed every agent list. Jobs already finished before the plugin first saw them keep Orca's rule. */
	update(agents: readonly Agent[], until: FinishedUntil, now = Date.now()): void {
		const present = new Set<string>();
		for (const a of agents) {
			present.add(a.key);
			const before = this.#seen.get(a.key);
			this.#seen.set(a.key, { state: a.state, at: now });
			if (a.state !== "done") {
				this.#unchecked.delete(a.key);
				continue;
			}
			// Seen working (or waiting) and now done, with a finish time after that. Orca moves a done job's
			// updatedAt on without a new finish, and a restored job can flash "working" with an old finish.
			const justFinished = before !== undefined && before.state !== "done" && finishedAt(a) >= before.at - CLOCK_SLACK_MS;
			if (justFinished) {
				this.#unchecked.set(a.key, { sawUnread: a.unread });
				continue;
			}
			const entry = this.#unchecked.get(a.key);
			if (!entry) continue;
			if (a.unread) entry.sawUnread = true;
			// Flagged unread, then cleared: you opened its worktree in Orca after it finished.
			else if (entry.sawUnread && until === "orca-or-key") this.#unchecked.delete(a.key);
		}
		// An empty list is also what a dropped connection looks like; keep what we know until agents return.
		if (!agents.length) return;
		for (const key of [...this.#seen.keys()]) {
			if (present.has(key)) continue;
			this.#seen.delete(key);
			this.#unchecked.delete(key);
		}
	}

	/** You pressed its key. */
	check(key: string): void {
		this.#unchecked.delete(key);
	}

	isUnchecked(key: string): boolean {
		return this.#unchecked.has(key);
	}

	/** The list as the board should see it: unchecked jobs count as unread whatever Orca's flag says. */
	apply(agents: readonly Agent[], until: FinishedUntil): Agent[] {
		if (until === "orca") return [...agents];
		return agents.map((a) => (this.#unchecked.has(a.key) && !a.unread ? { ...a, unread: true } : a));
	}
}
