// Keeps project, chat and server names out of the plugin's log files, so a log can be shared
// (for example in a public bug report) without giving them away.

/** Matches Windows and Unix style file paths with at least two segments. */
const PATH = /(?:[A-Za-z]:\\|\\\\|\/)(?:[^\s"'`<>|:*?]+[\\/])+[^\s"'`<>|:*?,;)]*/g;

/**
 * Replaces every known private name in `text` with "…", and file paths with "<path>".
 * Longer names go first so a name inside another is fully hidden; names shorter than 3
 * characters are left alone (they would match too much).
 */
export function redact(text: string, names: Iterable<string>): string {
	const list = [...new Set([...names].map((n) => n.trim()).filter((n) => n.length >= 3))].sort((a, b) => b.length - a.length);
	let out = text;
	for (const name of list) out = out.split(name).join("…");
	return out.replace(PATH, "<path>");
}
