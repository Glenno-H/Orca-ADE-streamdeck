#!/usr/bin/env node
// Weekly check: has upstream Orca (stablyai/orca) changed anything this plugin depends on?
// Plain Node >= 20 plus git. No npm install needed.
//   node scripts/check-orca-upstream.mjs [--orca <path-to-local-orca-checkout>]
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_URL = "https://github.com/stablyai/orca";
const RAW_BASE = "https://raw.githubusercontent.com/stablyai/orca";
const SPARSE_DIRS = ["src/shared", "src/main/runtime", "mobile/src/transport"];
/** The mobile protocol version this plugin speaks (the phone's MOBILE_PROTOCOL_VERSION at 8538b07f9a4). */
const PLUGIN_PROTOCOL_VERSION = 3;
const RELAY_CAPABILITY = "mobile.desktop-relay.v1";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const lines = [];
let attention = 0;
const section = (title) => lines.push("", `== ${title} ==`);
const ok = (msg) => lines.push(`OK         ${msg}`);
const changed = (msg) => { attention++; lines.push(`CHANGED    ${msg}`); };
const warn = (msg) => { attention++; lines.push(`ATTENTION  ${msg}`); };
const note = (msg) => lines.push(`           ${msg}`);

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
const gitTry = (cwd, ...args) => { try { return git(cwd, ...args); } catch { return null; } };

function walk(dir, filter = () => true, out = []) {
	if (!existsSync(dir)) return out;
	for (const name of readdirSync(dir)) {
		if (name === "node_modules" || name === ".git") continue;
		const p = join(dir, name);
		if (statSync(p).isDirectory()) walk(p, filter, out);
		else if (filter(p)) out.push(p);
	}
	return out;
}
const isSource = (p) => /\.(ts|tsx)$/.test(p) && !/\.(test|spec)\.tsx?$/.test(p);

// ---- 1. Get an upstream checkout -------------------------------------------------------------
const args = process.argv.slice(2);
const orcaIdx = args.indexOf("--orca");
let orca;
let tmp = null;
let headNote = "";
try {
	if (orcaIdx >= 0) {
		if (!args[orcaIdx + 1]) throw new Error("--orca needs a path");
		orca = resolve(args[orcaIdx + 1]);
		if (!existsSync(join(orca, ".git"))) throw new Error(`${orca} is not a git checkout`);
		headNote = " (local checkout; working-tree files are treated as upstream HEAD)";
	} else {
		tmp = mkdtempSync(join(tmpdir(), "orca-upstream-"));
		orca = join(tmp, "orca");
		git(tmp, "clone", "--quiet", "--depth", "1", "--filter=blob:none", "--sparse", REPO_URL, orca);
		git(orca, "sparse-checkout", "set", ...SPARSE_DIRS);
	}
} catch (e) {
	console.error(`Could not get an upstream checkout: ${e.message}`);
	if (tmp) rmSync(tmp, { recursive: true, force: true });
	process.exit(2);
}
const headSha = gitTry(orca, "rev-parse", "HEAD")?.trim() ?? "unknown";
const headSubject = gitTry(orca, "log", "-1", "--format=%s")?.trim() ?? "";
lines.push(`Upstream checked: ${headSha.slice(0, 11)} ${headSubject}${headNote}`);
lines.push(`Date: ${new Date().toISOString().slice(0, 10)}`);

try {
	await checkVendored();
	const methods = pluginMethods();
	checkMethods(methods);
	checkCapabilities();
	checkProtocol();
} finally {
	if (tmp) rmSync(tmp, { recursive: true, force: true });
}

lines.push("");
lines.push(attention === 0 ? "RESULT: all clear" : `RESULT: ${attention} item(s) need attention`);
console.log(lines.join("\n"));
process.exit(attention === 0 ? 0 : 1);

// ---- 2. Vendored files ------------------------------------------------------------------------
async function pinnedContent(path, commit) {
	const local = gitTry(orca, "show", `${commit}:${path}`);
	if (local !== null) return local;
	const res = await fetch(`${RAW_BASE}/${commit}/${path}`);
	if (res.status === 404) return null;
	if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${path} @ ${commit}`);
	return res.text();
}

function diffSummary(a, b) {
	const dir = mkdtempSync(join(tmpdir(), "orca-diff-"));
	try {
		const fa = join(dir, "pinned"), fb = join(dir, "head");
		execFileSync("node", ["-e", "const f=require('fs');f.writeFileSync(process.argv[1],process.argv[3]);f.writeFileSync(process.argv[2],process.argv[4])", fa, fb, a, b]);
		let out = "";
		try { out = git(dir, "diff", "--no-index", "--unified=0", "--no-color", fa, fb); } catch (e) { out = e.stdout ?? ""; }
		const body = out.split("\n").filter((l) => /^[+-]/.test(l) && !/^(\+\+\+|---)/.test(l));
		const added = body.filter((l) => l[0] === "+").length;
		const removed = body.filter((l) => l[0] === "-").length;
		return { added, removed, first: body.slice(0, 6) };
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

async function checkVendored() {
	section("Vendored files (src/orca/vendor)");
	const dir = join(root, "src/orca/vendor");
	const files = readdirSync(dir).filter((f) => f.endsWith(".ts")).sort();
	const tree = gitTry(orca, "ls-tree", "-r", "--name-only", "HEAD")?.split("\n") ?? [];
	for (const f of files) {
		const [header, second = ""] = readFileSync(join(dir, f), "utf8").split("\n", 2);
		const m = /^\/\/ Vendored from stablyai\/orca (\S+) @ ([0-9a-f]{7,40})\b/.exec(header);
		if (!m) { warn(`${f}: no "Vendored from stablyai/orca <path> @ <commit>" header found`); continue; }
		// Optional second line: upstream changes up to this commit were reviewed and need no change here.
		const reviewed = /^\/\/ Reviewed against stablyai\/orca (\S+) @ ([0-9a-f]{7,40})\b/.exec(second);
		const [, path, commit] = reviewed ?? m;
		let headPath = path;
		let movedNote = "";
		if (!existsSync(join(orca, path))) {
			const moved = tree.filter((t) => basename(t) === basename(path));
			if (moved.length !== 1) {
				warn(`${f}: upstream ${path} is gone from HEAD${moved.length ? `; same filename now at ${moved.join(", ")}` : " (no file with that name found)"} - review needed`);
				continue;
			}
			headPath = moved[0];
			movedNote = ` (moved to ${headPath})`;
			if (!existsSync(join(orca, headPath))) { warn(`${f}: moved upstream to ${headPath}, which is not checked out here`); continue; }
		}
		const headFile = join(orca, headPath);
		let pinned;
		try { pinned = await pinnedContent(path, commit); } catch (e) { warn(`${f}: ${e.message}`); continue; }
		if (pinned === null) { warn(`${f}: could not find ${path} at pinned commit ${commit}`); continue; }
		const head = readFileSync(headFile, "utf8");
		if (pinned === head) {
			if (movedNote) changed(`${f}: content unchanged since ${commit}, but upstream moved it to ${headPath} - update the header path`);
			else ok(`${f}: UNCHANGED since ${commit}`);
			continue;
		}
		const d = diffSummary(pinned, head);
		changed(`${f}: upstream ${path}${movedNote} changed since ${commit} (+${d.added} -${d.removed}) - review needed`);
		for (const l of d.first) note(`  ${l.length > 140 ? `${l.slice(0, 140)}...` : l}`);
		if (d.added + d.removed > d.first.length) note(`  ... ${d.added + d.removed - d.first.length} more changed line(s)`);
	}
}

// ---- 3. Methods -------------------------------------------------------------------------------
function pluginMethods() {
	const found = new Map(); // method -> first "file:line"
	const re = /\b(?:call|subscribe|sendRequest)\s*(?:<[^()]*?>)?\s*\(\s*["']([A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z0-9]+)+)["']/g;
	const pairRe = /\[\s*"([A-Za-z][\w.]*\.[\w.]+)"\s*,\s*"([A-Za-z][\w.]*\.[\w.]+)"\s*\]/g; // [subscribe, unsubscribe] tables
	for (const file of walk(join(root, "src"), (p) => p.endsWith(".ts") && !p.includes(`${join("src", "orca", "vendor")}`))) {
		const text = readFileSync(file, "utf8");
		const where = (idx) => `${relative(root, file)}:${text.slice(0, idx).split("\n").length}`;
		for (const m of text.matchAll(re)) if (!found.has(m[1])) found.set(m[1], where(m.index));
		if (file.endsWith("connection.ts")) {
			for (const m of text.matchAll(pairRe)) for (const name of [m[1], m[2]]) if (!found.has(name)) found.set(name, where(m.index));
		}
	}
	return found;
}

function checkMethods(methods) {
	section("RPC methods the plugin uses");
	// The phone allowlist is the routing table, built from runtime-rpc-mobile-*.ts files. Find them wherever they live now.
	const routeFiles = walk(join(orca, "src/main/runtime"), (p) => /runtime-rpc-mobile-[\w-]+\.ts$/.test(p) && isSource(p));
	if (!routeFiles.some((p) => p.endsWith("runtime-rpc-mobile-method-routing.ts"))) {
		warn("runtime-rpc-mobile-method-routing.ts not found upstream - the phone method list moved; update this script");
	}
	const text = routeFiles.map((p) => readFileSync(p, "utf8")).join("\n");
	note(`(${methods.size} methods checked against ${routeFiles.length} upstream mobile-routing file(s))`);
	for (const [method, where] of [...methods].sort()) {
		const quoted = new RegExp(`['"\`]${method.replace(/\./g, "\\.")}['"\`]`);
		if (quoted.test(text)) ok(`${method} - allowed for phone clients (${where})`);
		else warn(`${method} - MISSING from upstream phone method routing (used at ${where})`);
	}
}

// ---- 4. Capabilities --------------------------------------------------------------------------
function checkCapabilities() {
	section("Capabilities");
	const hub = readFileSync(join(root, "src/orca/hub.ts"), "utf8");
	const arr = /CLIENT_CAPABILITIES\s*=\s*\[([\s\S]*?)\]/.exec(hub);
	if (!arr) { warn("could not find CLIENT_CAPABILITIES in src/orca/hub.ts"); return; }
	const caps = [...arr[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
	const relay = /DESKTOP_RELAY_CAPABILITY\s*=\s*"([^"]+)"/.exec(hub)?.[1] ?? RELAY_CAPABILITY;
	const shared = walk(join(orca, "src/shared"), isSource).map((p) => readFileSync(p, "utf8")).join("\n");
	for (const cap of [...caps, relay]) {
		const q = new RegExp(`['"\`]${cap.replace(/\./g, "\\.")}['"\`]`);
		const label = cap === relay && !caps.includes(cap) ? `${cap} (desktop relay, looked for in status.get)` : cap;
		if (q.test(shared)) ok(`${label} - still defined upstream`);
		else warn(`${label} - no longer found in upstream src/shared`);
	}
}

// ---- 5. Protocol version ----------------------------------------------------------------------
function constant(files, name) {
	for (const f of files) {
		const m = new RegExp(`export const ${name}\\s*=\\s*(\\d+)`).exec(readFileSync(f, "utf8"));
		if (m) return { value: Number(m[1]), file: relative(orca, f) };
	}
	return null;
}

function checkProtocol() {
	section("Protocol version");
	const files = [...walk(join(orca, "src/shared"), isSource), ...walk(join(orca, "mobile/src/transport"), isSource)];
	const phone = constant(files, "MOBILE_PROTOCOL_VERSION");
	const phoneMin = constant(files, "MIN_COMPATIBLE_DESKTOP_VERSION");
	const runtime = constant(files, "RUNTIME_PROTOCOL_VERSION");
	const minClient = constant(files, "MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION") ?? constant(files, "MIN_COMPATIBLE_MOBILE_VERSION");
	note(`plugin acts as protocol version ${PLUGIN_PROTOCOL_VERSION}`);
	if (!phone) warn("MOBILE_PROTOCOL_VERSION not found upstream - the constant moved; update this script");
	else if (phone.value !== PLUGIN_PROTOCOL_VERSION) warn(`phone MOBILE_PROTOCOL_VERSION is now ${phone.value} (plugin: ${PLUGIN_PROTOCOL_VERSION}) [${phone.file}]`);
	else ok(`phone MOBILE_PROTOCOL_VERSION = ${phone.value} [${phone.file}]`);
	if (phoneMin) ok(`phone MIN_COMPATIBLE_DESKTOP_VERSION = ${phoneMin.value} [${phoneMin.file}]`);
	if (!runtime) warn("RUNTIME_PROTOCOL_VERSION not found upstream - the constant moved; update this script");
	else if (runtime.value !== PLUGIN_PROTOCOL_VERSION) warn(`desktop RUNTIME_PROTOCOL_VERSION is now ${runtime.value} (plugin: ${PLUGIN_PROTOCOL_VERSION}) [${runtime.file}]`);
	else ok(`desktop RUNTIME_PROTOCOL_VERSION = ${runtime.value} [${runtime.file}]`);
	if (!minClient) warn("minimum compatible client/mobile version not found upstream - the constant moved; update this script");
	else if (minClient.value > PLUGIN_PROTOCOL_VERSION) warn(`desktop now requires clients >= ${minClient.value}, plugin is ${PLUGIN_PROTOCOL_VERSION} [${minClient.file}]`);
	else ok(`desktop minimum compatible client version = ${minClient.value} (plugin ${PLUGIN_PROTOCOL_VERSION} is accepted) [${minClient.file}]`);
}
