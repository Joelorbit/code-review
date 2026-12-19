/**
 * Pure helpers that decide which extra context the reviewer gets: issues the
 * pull request links to, and repository files the changed files import.
 */

/** The question after a leading "/ask", or null when the comment is not one. */
export function askedQuestion(body: string): string | null {
	const match = /^\s*\/ask\b([\s\S]*)$/i.exec(body);
	return match ? (match[1] ?? "").trim() : null;
}

/** Commands that take no text after them. */
const SIMPLE = ["review", "help", "pause", "resume", "resolve", "tests", "docstrings"] as const;

export type Command =
	{ name: "ask"; question: string } | { name: "learn"; rule: string } | { name: (typeof SIMPLE)[number] };

/** The command a pull request comment starts with, such as /ask or /pause, or null. */
export function parseCommand(body: string): Command | null {
	const question = askedQuestion(body);
	if (question !== null) return { name: "ask", question };
	const learn = /^\s*\/learn\b([\s\S]*)$/i.exec(body);
	if (learn) return { name: "learn", rule: (learn[1] ?? "").trim() };
	const match = /^\s*\/(review|help|pause|resume|resolve|tests?|docstrings?)\b/i.exec(body);
	if (!match?.[1]) return null;
	const word = match[1].toLowerCase();
	const name = word === "test" ? "tests" : word === "docstring" ? "docstrings" : word;
	return { name: name as (typeof SIMPLE)[number] };
}

const CLOSING = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+$/i;

/**
 * Issue numbers referenced as "#12" or as a full issue URL of this repository,
 * in order of appearance, with whether a closing keyword ("Closes #12") came first.
 */
export function linkedIssues(text: string, repo: string, self: number): { number: number; closes: boolean }[] {
	const found = new Map<number, boolean>();
	const escaped = repo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const pattern = new RegExp(`(?:https://github\\.com/${escaped}/issues/|(?<![\\w/&])#)(\\d+)\\b`, "gi");
	for (const match of text.matchAll(pattern)) {
		const number = Number(match[1]);
		if (number === self || number === 0) continue;
		const closes = CLOSING.test(text.slice(Math.max(0, (match.index ?? 0) - 20), match.index ?? 0));
		found.set(number, (found.get(number) ?? false) || closes);
	}
	return [...found].map(([number, closes]) => ({ number, closes }));
}

/** Prefixes that look like ticket keys but name standards and versions. */
const NOT_TICKETS = new Set([
	"AES",
	"CVE",
	"CWE",
	"ECMA",
	"ES",
	"FIPS",
	"GPT",
	"HTTP",
	"IEC",
	"IEEE",
	"IPV",
	"ISO",
	"MD",
	"PEP",
	"RFC",
	"RSA",
	"SHA",
	"SSL",
	"TLS",
	"UTF",
	"WCAG",
	"X",
]);

/**
 * Jira or Linear issue keys such as ENG-123: from the branch name first (any
 * letter case, as Linear writes branches), then upper-case keys in the text,
 * with whether a closing keyword came first.
 */
export function ticketKeys(text: string, branch = ""): { key: string; closes: boolean }[] {
	const found = new Map<string, boolean>();
	const add = (project: string, number: string, closes: boolean) => {
		const upper = project.toUpperCase();
		if (NOT_TICKETS.has(upper) || Number(number) === 0) return;
		const key = `${upper}-${Number(number)}`;
		found.set(key, (found.get(key) ?? false) || closes);
	};
	for (const match of branch.matchAll(/(?:^|[/_-])([a-z][a-z0-9]{1,9})-(\d{1,6})(?=$|[/_-])/gi)) {
		add(match[1] ?? "", match[2] ?? "", false);
	}
	for (const match of text.matchAll(/(?<![\w/.-])([A-Z][A-Z0-9]{1,9})-(\d{1,6})(?![\w-])/g)) {
		const closes = CLOSING.test(text.slice(Math.max(0, (match.index ?? 0) - 20), match.index ?? 0));
		add(match[1] ?? "", match[2] ?? "", closes);
	}
	return [...found].map(([key, closes]) => ({ key, closes }));
}

const JS_IMPORT =
	/(?:^|[\s;])(?:import|export)\s(?:[^"';]*?\sfrom\s*)?["']([^"']+)["']|(?:import|require)\s*\(\s*["']([^"']+)["']\s*\)/g;
const PY_FROM = /^\s*from\s+(\.*[\w.]*)\s+import\s/gm;
const PY_IMPORT = /^\s*import\s+([\w.]+)/gm;

const JS_EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts", ".vue", ".svelte"];

function normalize(path: string): string | null {
	const out: string[] = [];
	for (const part of path.split("/")) {
		if (part === "" || part === ".") continue;
		if (part === "..") {
			if (out.length === 0) return null;
			out.pop();
		} else {
			out.push(part);
		}
	}
	return out.join("/");
}

function dirname(path: string): string {
	const index = path.lastIndexOf("/");
	return index === -1 ? "" : path.slice(0, index);
}

function firstExisting(candidates: string[], tree: Set<string>): string | null {
	for (const candidate of candidates) if (tree.has(candidate)) return candidate;
	return null;
}

/** JSON with comments to plain JSON; comment markers inside strings are kept. */
function stripJsonComments(text: string): string {
	let out = "";
	let inString = false;
	for (let i = 0; i < text.length; i++) {
		const char = text[i];
		const next = text[i + 1];
		if (inString) {
			out += char;
			if (char === "\\") out += text[++i] ?? "";
			else if (char === '"') inString = false;
		} else if (char === '"') {
			inString = true;
			out += char;
		} else if (char === "/" && next === "/") {
			while (i < text.length && text[i] !== "\n") i++;
			out += "\n";
		} else if (char === "/" && next === "*") {
			const end = text.indexOf("*/", i + 2);
			i = end === -1 ? text.length : end + 1;
		} else {
			out += char;
		}
	}
	return out;
}

/** Path-alias prefixes such as "@/" -> "src/", read from tsconfig "paths". */
export function aliasesFromTsconfig(text: string | null): Record<string, string> {
	if (!text) return {};
	try {
		// tsconfig allows comments and trailing commas.
		const json = JSON.parse(stripJsonComments(text).replace(/,(\s*[}\]])/g, "$1")) as {
			compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> };
		};
		const base = json.compilerOptions?.baseUrl ?? ".";
		const aliases: Record<string, string> = {};
		for (const [key, targets] of Object.entries(json.compilerOptions?.paths ?? {})) {
			const target = targets[0];
			if (!key.endsWith("/*") || !target?.endsWith("/*")) continue;
			const resolved = normalize(`${base}/${target.slice(0, -1)}`);
			if (resolved !== null) aliases[key.slice(0, -1)] = resolved === "" ? "" : `${resolved}/`;
		}
		return aliases;
	} catch {
		return {};
	}
}

/** Repository files that a source file imports, resolved against the file list. */
export function importedFiles(
	path: string,
	source: string,
	tree: Set<string>,
	aliases: Record<string, string>,
): string[] {
	const found = new Set<string>();
	if (/\.(?:[cm]?[jt]sx?|vue|svelte)$/.test(path)) {
		for (const match of source.matchAll(JS_IMPORT)) {
			const spec = match[1] ?? match[2];
			if (!spec) continue;
			let base: string | null = null;
			if (spec.startsWith(".")) base = normalize(`${dirname(path)}/${spec}`);
			else {
				const alias = Object.keys(aliases).find((prefix) => spec.startsWith(prefix));
				if (alias !== undefined) base = normalize(`${aliases[alias]}${spec.slice(alias.length)}`);
			}
			if (base === null) continue;
			const resolved = firstExisting(
				[base, ...JS_EXTENSIONS.map((ext) => base + ext), ...JS_EXTENSIONS.map((ext) => `${base}/index${ext}`)],
				tree,
			);
			if (resolved) found.add(resolved);
		}
	} else if (path.endsWith(".py")) {
		const modules: string[] = [];
		for (const match of source.matchAll(PY_FROM)) if (match[1]) modules.push(match[1]);
		for (const match of source.matchAll(PY_IMPORT)) if (match[1]) modules.push(match[1]);
		for (const module of modules) {
			const dots = /^\.*/.exec(module)?.[0].length ?? 0;
			const rest = module.slice(dots).replace(/\./g, "/");
			let base: string | null;
			if (dots > 0) {
				let dir = dirname(path);
				for (let i = 1; i < dots; i++) dir = dirname(dir);
				base = normalize(`${dir}/${rest}`);
			} else {
				base = rest;
			}
			if (!base) continue;
			const resolved = firstExisting([`${base}.py`, `${base}/__init__.py`], tree);
			if (resolved) found.add(resolved);
		}
	}
	found.delete(path);
	return [...found];
}

/** Paths worth listing to the reviewer: no vendored, generated, or binary files. */
export function listableTree(paths: string[], limit = 1500): string[] {
	const skip =
		/(^|\/)(node_modules|vendor|dist|build|\.next|coverage|\.git)\/|\.(png|jpe?g|gif|webp|ico|pdf|woff2?|ttf|mp4|zip|lock)$/i;
	return paths.filter((p) => !skip.test(p)).slice(0, limit);
}
