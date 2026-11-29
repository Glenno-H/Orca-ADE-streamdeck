// Copies a packed plugin into a release archive folder, one folder per version:
//   <to>/v<version>/Orca-ADE-Plugin-v<version>.streamDeckPlugin
//   <to>/v<version>/SHA256SUMS
//   <to>/v<version>/BUILD-INFO.txt
// Never overwrites: if that version is already archived, it stops (bump the version instead).
// Usage: node scripts/archive-build.mjs --to <archive dir> [--file <plugin file>] [--commit <sha>]
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";

const args = process.argv.slice(2);
const opt = (name) => {
	const i = args.indexOf(`--${name}`);
	return i >= 0 ? args[i + 1] : undefined;
};
const to = opt("to");
const file = opt("file") ?? "dist/au.gkw.orcadeck.streamDeckPlugin";
if (!to) {
	console.error("Usage: node scripts/archive-build.mjs --to <archive dir> [--file <plugin file>] [--commit <sha>]");
	process.exit(2);
}
if (!existsSync(to)) {
	console.error(`Archive folder not found: ${to}`);
	process.exit(2);
}

/** Reads one entry from a zip (the .streamDeckPlugin is a zip) without dependencies. */
function readZipEntry(buf, wanted) {
	let eocd = buf.length - 22;
	while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
	if (eocd < 0) throw new Error("not a zip file");
	let p = buf.readUInt32LE(eocd + 16);
	const count = buf.readUInt16LE(eocd + 10);
	for (let i = 0; i < count; i++) {
		const method = buf.readUInt16LE(p + 10);
		const size = buf.readUInt32LE(p + 20);
		const nameLen = buf.readUInt16LE(p + 28);
		const extraLen = buf.readUInt16LE(p + 30);
		const commentLen = buf.readUInt16LE(p + 32);
		const local = buf.readUInt32LE(p + 42);
		const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
		if (name === wanted) {
			const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
			const data = buf.subarray(start, start + size);
			return method === 8 ? inflateRawSync(data) : data;
		}
		p += 46 + nameLen + extraLen + commentLen;
	}
	throw new Error(`${wanted} not found in ${file}`);
}

const plugin = readFileSync(file);
const manifest = JSON.parse(readZipEntry(plugin, "au.gkw.orcadeck.sdPlugin/manifest.json").toString("utf8"));
const version = String(manifest.Version).replace(/\.0$/, "");
const dir = join(to, `v${version}`);
if (existsSync(dir)) {
	console.error(`v${version} is already archived at ${dir}. Nothing copied: bump the version and rebuild.`);
	process.exit(1);
}
const name = `Orca-ADE-Plugin-v${version}.streamDeckPlugin`;
const sha = createHash("sha256").update(plugin).digest("hex");
let commit = opt("commit");
if (!commit) {
	try {
		commit = execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
	} catch {
		commit = "unknown";
	}
}
mkdirSync(dir);
copyFileSync(file, join(dir, name));
writeFileSync(join(dir, "SHA256SUMS"), `${sha}  ${name}\n`);
writeFileSync(join(dir, "BUILD-INFO.txt"), `Orca ADE Plugin ${version}\nManifest version: ${manifest.Version}\nCommit: ${commit}\nArchived: ${new Date().toISOString()}\n`);
// Read it back and check the copy before reporting success.
const back = createHash("sha256").update(readFileSync(join(dir, name))).digest("hex");
if (back !== sha) {
	console.error(`Checksum mismatch after copying to ${dir}`);
	process.exit(1);
}
console.log(`Archived v${version} (${sha.slice(0, 12)}…) to ${dir}`);
