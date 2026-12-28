// Draws key images as SVG data URLs (Stream Deck's recommended format for images made at runtime).
import type { Agent } from "./orca/agents";
import { AGENT_LOGOS } from "./orca/vendor/agent-logos";
import { usageLevel, type UsageView } from "./orca/usage";

export const COLORS = {
	working: "#1e6fd9",
	needsYou: "#e08a00",
	needsYouDim: "#7a4b00",
	done: "#2e8b57",
	stopped: "#5a5f66",
	deny: "#c0392b",
	// Pure black: any grey glows on the backlit keys, so idle keys would look lit.
	empty: "#000000",
	offline: "#000000",
	text: "#ffffff",
	muted: "#c9ced6",
} as const;

const SIZE = 144;

function escapeXml(text: string): string {
	return text.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** Splits `text` into at most `lines` lines of about `width` characters, ending with … if cut. */
export function wrap(text: string, width: number, lines: number): string[] {
	const words = text.split(/\s+/).filter(Boolean).map((w) => (w.length > width ? `${w.slice(0, width - 1)}…` : w));
	const out: string[] = [];
	let i = 0;
	while (i < words.length && out.length < lines) {
		let line = words[i++]!;
		while (i < words.length && `${line} ${words[i]}`.length <= width) line += ` ${words[i++]}`;
		out.push(line);
	}
	if (i < words.length && out.length > 0) {
		const last = out[out.length - 1]!;
		if (!last.endsWith("…")) out[out.length - 1] = `${last.length >= width ? last.slice(0, width - 1) : last}…`;
	}
	return out;
}

/** Bold text averages about 0.66em per character (wide fonts included); keys are 144 px with a little margin. */
const charsThatFit = (size: number, width = 134) => Math.floor(width / (size * 0.66));

/** Shrinks one line of text from `max` down to `min` px to fit `width` (default: the key), then cuts it with …. */
export function fitLine(value: string, max: number, min: number, width = 134): { text: string; size: number } {
	for (let size = max; size >= min; size--) if (value.length <= charsThatFit(size, width)) return { text: value, size };
	const room = charsThatFit(min, width);
	return { text: `${value.slice(0, room - 1)}…`, size: min };
}

/** Mixes a #rrggbb colour toward white by `amount` (0–1). */
function lighten(hex: string, amount: number): string {
	const n = Number.parseInt(hex.slice(1), 16);
	const mix = (c: number) => Math.round(c + (255 - c) * amount).toString(16).padStart(2, "0");
	return `#${mix(n >> 16)}${mix((n >> 8) & 0xff)}${mix(n & 0xff)}`;
}

/** `shaded` gives coloured keys a soft top-lit gradient; black stays flat so idle keys never glow. */
function svgUrl(body: string, background: string, shaded = false): string {
	const fill = !shaded || background === "#000000"
		? `<rect width="${SIZE}" height="${SIZE}" fill="${background}"/>`
		: `<defs><linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${lighten(background, 0.16)}"/>` +
			`<stop offset="1" stop-color="${background}"/></linearGradient></defs><rect width="${SIZE}" height="${SIZE}" fill="url(#bg)"/>`;
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}">${fill}${body}</svg>`;
	return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

type TextOpts = { color?: string; weight?: number; x?: number; anchor?: "start" | "middle" | "end"; opacity?: number };

function text(value: string, y: number, size: number, opts: TextOpts = {}): string {
	return `<text x="${opts.x ?? 72}" y="${y}" text-anchor="${opts.anchor ?? "middle"}" font-family="Segoe UI, Arial, sans-serif" font-size="${size}" ` +
		`font-weight="${opts.weight ?? 600}" fill="${opts.color ?? COLORS.text}"${opts.opacity === undefined ? "" : ` fill-opacity="${opts.opacity}"`}>${escapeXml(value)}</text>`;
}

export type StateKind = "working" | "ask" | "reply" | "done" | "seen" | "stopped";

export function stateKind(agent: Agent): StateKind {
	if (agent.state === "blocked") return "ask";
	if (agent.state === "waiting") return "reply";
	if (agent.state === "working") return "working";
	if (agent.interrupted) return "stopped";
	return agent.unread ? "done" : "seen";
}

/** State glyphs drawn on a 20 px grid: spinner, warning, speech bubble, tick, eye, stop square. */
const ICONS: Record<StateKind, (c: string) => string> = {
	working: (c) => `<path d="M10 2.5 A7.5 7.5 0 1 1 2.5 10" fill="none" stroke="${c}" stroke-width="3" stroke-linecap="round"/>`,
	ask: (c) => `<path d="M10 2.5 L18.5 17.5 H1.5 Z" fill="none" stroke="${c}" stroke-width="2.4" stroke-linejoin="round"/>` +
		`<path d="M10 8 V12" stroke="${c}" stroke-width="2.4" stroke-linecap="round"/><circle cx="10" cy="14.8" r="1.3" fill="${c}"/>`,
	reply: (c) => `<path d="M3 3.5 H17 Q18.5 3.5 18.5 5 V12.5 Q18.5 14 17 14 H9 L5 17.5 V14 H3 Q1.5 14 1.5 12.5 V5 Q1.5 3.5 3 3.5 Z" ` +
		`fill="none" stroke="${c}" stroke-width="2.4" stroke-linejoin="round"/>`,
	done: (c) => `<path d="M3 10.5 L8 15.5 L17.5 5" fill="none" stroke="${c}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>`,
	seen: (c) => `<path d="M1.5 10 Q10 2 18.5 10 Q10 18 1.5 10 Z" fill="none" stroke="${c}" stroke-width="2.2" stroke-linejoin="round"/>` +
		`<circle cx="10" cy="10" r="2.6" fill="${c}"/>`,
	stopped: (c) => `<rect x="4" y="4" width="12" height="12" rx="2" fill="${c}"/>`,
};

/** `spin` (0–7) turns the working spinner in 45° steps, one step per animation frame. */
function stateIcon(kind: StateKind, x: number, y: number, size: number, color: string, spin = 0): string {
	const turn = kind === "working" && spin ? ` rotate(${(spin % 8) * 45} 10 10)` : "";
	return `<g transform="translate(${x} ${y}) scale(${size / 20})${turn}">${ICONS[kind](color)}</g>`;
}

/** The state icon filling most of the key, faint enough to read text over. Drawn first, under everything. */
function watermark(agent: Agent, color: string, spin: number): string {
	return `<g opacity="0.17">${stateIcon(stateKind(agent), 14, 14, 116, color, spin)}</g>`;
}

export type AgentBadge = "name" | "logo-name" | "logo" | "off";

/** How keys look. Classic is the 0.7 look: flat colours with none of the extras. */
export type KeyLook = {
	style: "modern" | "classic";
	stateIcons: boolean;
	/** Icon beside the state word; in the top row; or big and faint behind the text. The last two keep text full size. */
	iconPlace: "band" | "top" | "behind";
	agentBadge: AgentBadge;
	hostBadge: boolean;
};

export const DEFAULT_LOOK: KeyLook = { style: "modern", stateIcons: true, iconPlace: "band", agentBadge: "name", hostBadge: true };

const CLASSIC_LOOK: KeyLook = { style: "classic", stateIcons: false, iconPlace: "band", agentBadge: "off", hostBadge: false };

const effectiveLook = (look: KeyLook): KeyLook => (look.style === "classic" ? CLASSIC_LOOK : look);

/** The large layouts keep a top row for badges whenever either badge is on, so names line up across keys. */
const hasTopRow = (look: KeyLook) => look.agentBadge !== "off" || look.hostBadge;

function agentLogo(agentType: string, x: number, y: number, size: number, color: string): string | undefined {
	const logo = AGENT_LOGOS[agentType.toLowerCase()];
	if (!logo) return undefined;
	const rule = logo.evenOdd ? ` fill-rule="evenodd"` : "";
	const paths = logo.paths.map((p) => `<path d="${p.d}" fill="${color}"${rule}${p.opacity === undefined ? "" : ` fill-opacity="${p.opacity}"`}/>`).join("");
	return `<g transform="translate(${x} ${y}) scale(${size / logo.viewBox})">${paths}</g>`;
}

/** Stand-in for agents without a logo: their initial on a faint tile, as Orca does. */
function letterBadge(letter: string, x: number, y: number, size: number, color: string): string {
	return `<rect x="${x}" y="${y}" width="${size}" height="${size}" rx="3" fill="${color}" fill-opacity="0.25"/>` +
		text(letter.toUpperCase(), y + size * 0.78, size * 0.68, { color, weight: 800, x: x + size / 2 });
}

const AGENT_NAMES: Record<string, string> = { claude: "Claude", codex: "Codex", opencode: "OpenCode", gemini: "Gemini", copilot: "Copilot", pi: "Pi" };

/** Display name for Orca's agent type; undefined when Orca only says "agent". */
export function agentLabel(agentType: string): string | undefined {
	const t = agentType.toLowerCase();
	if (!t || t === "agent") return undefined;
	return AGENT_NAMES[t] ?? `${agentType[0]!.toUpperCase()}${agentType.slice(1)}`;
}

/**
 * Top row of the large layouts: optional state icon, then agent logo and/or name on the left; a remote
 * host's name in a pill on the right.
 */
function metaRow(agent: Agent, host: string | undefined, color: string, look: KeyLook, iconSpin?: number): string {
	let out = "";
	let left = 8;
	if (iconSpin !== undefined) {
		out += stateIcon(stateKind(agent), 7, 4, 17, color, iconSpin);
		left = 30;
	}
	let right = 138;
	if (look.hostBadge && host) {
		const shown = host.length > 9 ? `${host.slice(0, 8)}…` : host;
		const w = shown.length * 8 + 12;
		out += `<rect x="${138 - w}" y="4" width="${w}" height="18" rx="9" fill="#000000" fill-opacity="0.3"/>` +
			text(shown, 17, 12, { color: COLORS.text, weight: 700, x: 138 - w / 2 });
		right = 138 - w - 6;
	}
	const label = agentLabel(agent.agentType);
	if (!label || look.agentBadge === "off") return out;
	const withLogo = look.agentBadge !== "name";
	if (withLogo) out += agentLogo(agent.agentType, left, 5, 15, color) ?? letterBadge(label[0]!, left, 5, 15, color);
	const nameX = withLogo ? left + 20 : left;
	// Bold 13 px averages ~9 px a character. A squeezed agent name reads worse than none; the host badge matters more.
	if (look.agentBadge !== "logo" && label.length * 9 <= right - nameX) {
		out += text(label, 17, 13, { color, weight: 700, x: nameX, anchor: "start", opacity: 0.85 });
	}
	return out;
}

export function stateLabel(agent: Agent): string {
	if (agent.state === "blocked") return agent.toolName ? `Allow ${agent.toolName}?` : "Needs OK";
	if (agent.state === "waiting") return "Your turn";
	if (agent.state === "working") return "Working";
	if (agent.interrupted) return "Stopped";
	return agent.unread ? "Done" : "Checked";
}

export function agentBackground(agent: Agent, dim = false): string {
	if (agent.needsYou) return dim ? COLORS.needsYouDim : COLORS.needsYou;
	if (agent.state === "working") return COLORS.working;
	return agent.interrupted || !agent.unread ? COLORS.stopped : COLORS.done;
}

/**
 * Agent key: worktree name on top, the session title in the middle, state at the bottom.
 * `dim` draws the second frame of the "pulse" alert style.
 */
export type KeyTextSize = "large" | "detailed";

/** Dark text on the bright amber background reads far better than white. */
function textColorOn(background: string): string {
	return background === COLORS.needsYou ? "#111111" : COLORS.text;
}

/** Short, shouted state for the large layout. */
export function bigStateLabel(agent: Agent): string {
	if (agent.state === "blocked") return "ALLOW?";
	if (agent.state === "waiting") return "YOUR GO";
	if (agent.state === "working") return "WORKING";
	return agent.interrupted ? "STOPPED" : agent.unread ? "DONE" : "SEEN";
}

/**
 * Splits a name into at most `lines` lines of `width` characters, breaking after - _ . / or spaces
 * where it can, so "billing-service-config" becomes "billing-" / "service-…" rather than mid-word.
 */
export function wrapName(name: string, width: number, lines: number): string[] {
	const parts = name.match(/[^-_./ ]+[-_./ ]?|[-_./ ]/g) ?? [name];
	const out: string[] = [];
	let line = "";
	for (const part of parts) {
		if ((line + part).trimEnd().length <= width) {
			line += part;
			continue;
		}
		if (line) out.push(line.trimEnd());
		line = part;
		while (line.length > width) {
			out.push(line.slice(0, width));
			line = line.slice(width);
		}
	}
	if (line.trim()) out.push(line.trimEnd());
	if (out.length <= lines) return out;
	const kept = out.slice(0, lines);
	const last = kept[lines - 1]!;
	kept[lines - 1] = `${last.length >= width ? last.slice(0, width - 1) : last}…`;
	return kept;
}

/**
 * Large layout: just the worktree name (big, up to two lines) and a one-word state. The chat title
 * is left out; colour does most of the talking.
 */
/**
 * Large layout without the state word: colour alone tells the state, so the name and two lines of
 * the chat title get the whole key.
 */
/** No band here, so a state icon always goes in the top row. */
function largeAgentKeyImageNoState(agent: Agent, dim: boolean, host: string | undefined, look: KeyLook, spin: number): string {
	const background = agentBackground(agent, dim);
	const color = textColorOn(background);
	const oneLine = wrapName(agent.worktreeName, 8, 1);
	const fitsOne = oneLine.length === 1 && !oneLine[0]!.endsWith("…");
	const lines = fitsOne ? oneLine : wrapName(agent.worktreeName, 9, 2);
	const nameSize = fitsOne ? 28 : 23;
	const top = hasTopRow(look) || (look.stateIcons && look.iconPlace !== "behind");
	const nameTop = fitsOne || lines.length === 1 ? (top ? 54 : 44) : top ? 44 : 32;
	const name = lines.map((line, i) => text(line, nameTop + i * (nameSize + 4), nameSize, { color, weight: 800 })).join("");
	// Bold 19 px fits ~10 characters a line.
	const title = wrap(agent.title, 10, 2).map((line, i) => text(line, (top ? 106 : 104) + i * 24, 19, { color, weight: 700 })).join("");
	const behind = look.stateIcons && look.iconPlace === "behind";
	const mark = behind ? watermark(agent, color, spin) : "";
	return svgUrl(mark + metaRow(agent, host, color, look, look.stateIcons && !behind ? spin : undefined) + name + title, background, look.style === "modern");
}

function largeAgentKeyImage(agent: Agent, dim: boolean, host: string | undefined, look: KeyLook, spin: number): string {
	const background = agentBackground(agent, dim);
	const color = textColorOn(background);
	// Bold glyphs average ~0.6em: 26 px fits ~8-9 characters a line, 21 px ~10.
	const oneLine = wrapName(agent.worktreeName, 8, 1);
	const fitsOne = oneLine.length === 1 && !oneLine[0]!.endsWith("…");
	const lines = fitsOne ? oneLine : wrapName(agent.worktreeName, 10, 2);
	const size = fitsOne ? 26 : 20;
	const iconInBand = look.stateIcons && look.iconPlace === "band";
	const iconInTop = look.stateIcons && look.iconPlace === "top";
	const topRow = hasTopRow(look) || iconInTop;
	const top = fitsOne || lines.length === 1 ? (topRow ? 50 : 36) : topRow ? 42 : 26;
	const name = lines.map((line, i) => text(line, top + i * (size + (topRow ? 2 : 3)), size, { color, weight: 800 })).join("");
	// The chat's own title tells apart several chats in one worktree.
	const title = fitLine(agent.title.replace(/\s+/g, " ").trim(), 16, 16);
	const titleLine = text(title.text, topRow ? 88 : 84, title.size, { color, weight: 700 });
	const state = bigStateLabel(agent);
	const band = `<rect x="0" y="100" width="${SIZE}" height="44" fill="#000000" fill-opacity="0.32"/>`;
	// With an icon: icon on the left, the word centred in the 114 px after it (bold caps run up to ~0.8em wide).
	const stateLine = iconInBand
		? stateIcon(stateKind(agent), 6, 114, 17, COLORS.text, spin) + text(state, 130, Math.min(24, Math.floor(114 / (state.length * 0.8))), { weight: 800, x: 83 })
		: text(state, 132, state.length > 7 ? 22 : 25, { weight: 800 });
	const mark = look.stateIcons && look.iconPlace === "behind" ? watermark(agent, color, spin) : "";
	return svgUrl(mark + metaRow(agent, host, color, look, iconInTop ? spin : undefined) + name + titleLine + band + stateLine, background, look.style === "modern");
}

/** `host` is a remote host's name; leave it out for agents on this PC. `spin` is the spinner's animation frame. */
export function agentKeyImage(agent: Agent, dim = false, size: KeyTextSize = "large", showState = true, host?: string, keyLook: KeyLook = DEFAULT_LOOK, spin = 0): string {
	const look = effectiveLook(keyLook);
	if (size === "large") return showState ? largeAgentKeyImage(agent, dim, host, look, spin) : largeAgentKeyImageNoState(agent, dim, host, look, spin);
	const name = fitLine(look.hostBadge && host ? `${agent.worktreeName} · ${host}` : agent.worktreeName, 19, 13);
	const title = wrap(agent.title, 15, 3);
	const lines = title.map((line, i) => text(line, 62 + i * 21, 17, { weight: 500 })).join("");
	const state = fitLine(stateLabel(agent), 18, 13, 108);
	const behind = look.stateIcons && look.iconPlace === "behind";
	const stateLine = look.stateIcons && !behind
		? stateIcon(stateKind(agent), 8, 120, 17, COLORS.text, spin) + text(state.text, 135, state.size, { weight: 700, x: 82 })
		: text(stateLabel(agent), 135, 18, { weight: 700 });
	const body =
		(behind ? watermark(agent, COLORS.text, spin) : "") +
		text(name.text, 28, name.size, { weight: 700 }) +
		lines +
		`<rect x="0" y="114" width="${SIZE}" height="30" fill="#000000" fill-opacity="0.28"/>` +
		stateLine;
	return svgUrl(body, agentBackground(agent, dim), look.style === "modern");
}

export type ApprovalKeyView = {
	choice: "allow" | "deny";
	/** True when the target agent is waiting on a permission request this key can answer. */
	active: boolean;
	/** The agent the key would answer (the deck's last jump), shown so it's never a blind answer. */
	target?: string;
	toolName?: string;
};

/** Approve / Deny key: green or red while there's a request to answer, dim grey otherwise. */
export function approvalKeyImage(view: ApprovalKeyView, size: KeyTextSize = "large", look: KeyLook = DEFAULT_LOOK): string {
	const shaded = look.style === "modern";
	const allow = view.choice === "allow";
	const background = view.active ? (allow ? COLORS.done : COLORS.deny) : COLORS.empty;
	const color = view.active ? COLORS.text : COLORS.muted;
	if (size === "large") {
		// Big verb; the tool and whose request on the lines below.
		const verb = text(allow ? "ALLOW" : "DENY", 52, 32, { color, weight: 800 });
		const tool = view.active && view.toolName ? fitLine(view.toolName, 22, 16) : undefined;
		const target = view.target ? fitLine(view.target, 20, 15) : undefined;
		return svgUrl(
			verb +
				(tool ? text(tool.text, 86, tool.size, { color, weight: 700 }) : view.active ? "" : text("nothing", 86, 18, { color: COLORS.muted, weight: 600 })) +
				(target ? text(target.text, 124, target.size, { color, weight: 600 }) : ""),
			background,
			shaded,
		);
	}
	const verb = allow ? "Allow" : "Deny";
	const head = fitLine(view.active && view.toolName ? `${verb} ${view.toolName}` : verb, 24, 15);
	const target = view.target ? fitLine(view.target, 16, 12) : undefined;
	const body =
		text(head.text, 70, head.size, { color, weight: 700 }) +
		(target ? text(target.text, 104, target.size, { color, weight: 500 }) : "") +
		(view.active ? "" : text("nothing waiting", 132, 13, { color: COLORS.muted, weight: 400 }));
	return svgUrl(body, background, shaded);
}

/** A key with no agent to show (Auto key with nothing to fill it, or a pinned worktree that's quiet). */
export function emptyKeyImage(label = "No agent", size: KeyTextSize = "large"): string {
	if (!label) return svgUrl("", COLORS.empty);
	if (size === "detailed") return svgUrl(text(label, 80, 18, { color: COLORS.muted, weight: 500 }), COLORS.empty);
	const lines = wrapName(label, 9, 2);
	return svgUrl(lines.map((l, i) => text(l, (lines.length === 1 ? 82 : 66) + i * 30, 24, { color: COLORS.muted, weight: 700 })).join(""), COLORS.empty);
}

/** Next Waiting key: a big count of jobs waiting on you, amber when there are any. */
export function nextKeyImage(waiting: number | undefined, look: KeyLook = DEFAULT_LOOK): string {
	if (waiting === undefined) return svgUrl(text("NEXT", 82, 26, { color: COLORS.muted, weight: 800 }), COLORS.empty);
	if (waiting === 0) return svgUrl(text("0", 72, 54, { color: COLORS.muted, weight: 800 }) + text("waiting", 116, 22, { color: COLORS.muted, weight: 700 }), COLORS.empty);
	const color = textColorOn(COLORS.needsYou);
	return svgUrl(text(String(waiting), 74, 60, { color, weight: 800 }) + text("WAITING", 118, 24, { color, weight: 800 }), COLORS.needsYou, look.style === "modern");
}

/** Every key's look while the plugin can't reach Orca, or hasn't been paired yet. */
export function offlineKeyImage(label: string): string {
	const [first = "", second = ""] = wrap(label, 10, 2);
	return svgUrl(text(first, 66, 23, { color: COLORS.muted, weight: 700 }) + text(second, 96, 23, { color: COLORS.muted, weight: 700 }), COLORS.offline);
}

const USAGE_COLORS = { ok: COLORS.done, warn: COLORS.needsYou, high: COLORS.deny } as const;

/** Usage key: provider, big "% used" of the tightest limit, and which limit / when it resets. */
export function usageKeyImage(view: UsageView | undefined, size: KeyTextSize = "large", look: KeyLook = DEFAULT_LOOK): string {
	const name = view?.provider === "codex" ? "CODEX" : "CLAUDE";
	if (!view || view.status !== "ok") {
		const why = wrapName(view?.status === "unavailable" ? view.reason : "…", 10, 2);
		return svgUrl(
			text(name, 44, 24, { color: COLORS.muted, weight: 800 }) +
				why.map((line, i) => text(line, 86 + i * 24, 20, { color: COLORS.muted, weight: 600 })).join(""),
			COLORS.empty,
		);
	}
	const background = USAGE_COLORS[usageLevel(view.usedPercent)];
	const color = textColorOn(background);
	const big = size === "large";
	const detail = view.usedPercent >= 100 && view.resetText ? `back ${view.resetText}` : `${view.window}${view.resetText ? ` · ${view.resetText}` : ""}`;
	const fit = fitLine(detail, big ? 19 : 16, 12);
	return svgUrl(
		text(name, 30, big ? 22 : 18, { color, weight: 800 }) +
			text(`${view.usedPercent}%`, big ? 88 : 84, (big ? 50 : 40) - (view.usedPercent >= 100 ? 10 : 0), { color, weight: 800 }) +
			text(fit.text, 128, fit.size, { color, weight: 700 }),
		background,
		look.style === "modern",
	);
}
