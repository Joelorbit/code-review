/**
 * Helpers for GitHub's unified-diff "patch" strings (one per changed file).
 *
 * GitHub only accepts an inline review comment on a line that appears in the
 * diff, so the reviewer is shown right-side line numbers and every finding is
 * checked against the lines that can carry a comment.
 */

const HUNK_HEADER = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/** Right-side (new file) line numbers that GitHub can attach a comment to. */
export function commentableLines(patch: string): Set<number> {
	const lines = new Set<number>();
	let right = 0;
	for (const raw of patch.split("\n")) {
		const header = HUNK_HEADER.exec(raw);
		if (header) {
			right = Number(header[1]);
			continue;
		}
		if (right === 0 || raw.startsWith("\\")) continue;
		if (raw.startsWith("-")) continue;
		// Added ("+") and context (" ") lines both exist on the right side.
		lines.add(right);
		right += 1;
	}
	return lines;
}

/**
 * Render a patch with the new-file line number in front of every line that
 * exists on the right side, so the model can cite exact lines.
 */
export function numberPatch(patch: string): string {
	const out: string[] = [];
	let right = 0;
	for (const raw of patch.split("\n")) {
		const header = HUNK_HEADER.exec(raw);
		if (header) {
			right = Number(header[1]);
			out.push(raw);
			continue;
		}
		if (right === 0 || raw.startsWith("\\")) {
			out.push(raw);
			continue;
		}
		if (raw.startsWith("-")) {
			out.push(`     ${raw}`);
			continue;
		}
		out.push(`${String(right).padStart(4)} ${raw}`);
		right += 1;
	}
	return out.join("\n");
}

/** Files that carry no reviewable logic and only waste the review budget. */
const SKIPPED = [
	/(^|\/)package-lock\.json$/,
	/(^|\/)pnpm-lock\.yaml$/,
	/(^|\/)yarn\.lock$/,
	/(^|\/)bun\.lockb?$/,
	/(^|\/)dist\//,
	/\.min\.(js|css)$/,
	/\.(png|jpe?g|gif|webp|ico|pdf|woff2?|ttf|eot|mp4|zip)$/i,
];

export function isSkippedFile(path: string): boolean {
	return SKIPPED.some((pattern) => pattern.test(path));
}

/**
 * A glob as a regular expression over repository paths. `**` matches any
 * number of folders, `*` anything but "/", `?` one character. A pattern with
 * no "/" matches the file name in any folder, like .gitignore.
 */
export function globToRegExp(glob: string): RegExp {
	let pattern = glob.trim().replace(/^\.\//, "");
	if (pattern.endsWith("/")) pattern += "**";
	const anywhere = !pattern.includes("/");
	let out = "";
	for (let i = 0; i < pattern.length; i++) {
		const char = pattern[i] ?? "";
		if (char === "*" && pattern[i + 1] === "*") {
			const slash = pattern[i + 2] === "/";
			out += slash ? "(?:.*/)?" : ".*";
			i += slash ? 2 : 1;
		} else if (char === "*") out += "[^/]*";
		else if (char === "?") out += "[^/]";
		else out += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
	}
	return new RegExp(`^${anywhere ? "(?:.*/)?" : ""}${out}$`);
}

/** Whether a path matches any of the comma- or newline-separated globs. */
export function ignoredBy(globs: string): (path: string) => boolean {
	const patterns = globs
		.split(/[,\n]/)
		.map((g) => g.trim())
		.filter(Boolean)
		.map(globToRegExp);
	return (path) => patterns.some((p) => p.test(path));
}

export interface FilePatch {
	filename: string;
	status: "added" | "removed" | "modified" | "renamed";
	additions: number;
	deletions: number;
	/** The hunks, like GitHub's "patch" field; absent for binary files. */
	patch?: string;
}

/** Split the output of `git diff` into one entry per file, in GitHub's shape. */
export function splitGitDiff(diff: string): FilePatch[] {
	const files: FilePatch[] = [];
	let current: (FilePatch & { lines: string[] }) | null = null;
	const flush = () => {
		if (!current) return;
		const { lines, ...file } = current;
		if (lines.length > 0) file.patch = lines.join("\n");
		files.push(file);
	};
	for (const raw of diff.split("\n")) {
		const header = /^diff --git a\/(.+?) b\/(.+)$/.exec(raw);
		if (header) {
			flush();
			current = { filename: header[2] ?? "", status: "modified", additions: 0, deletions: 0, lines: [] };
			continue;
		}
		if (!current) continue;
		if (current.lines.length === 0) {
			// Extended header lines before the first hunk.
			if (raw.startsWith("new file mode")) current.status = "added";
			else if (raw.startsWith("deleted file mode")) current.status = "removed";
			else if (raw.startsWith("rename to ")) {
				current.status = "renamed";
				current.filename = raw.slice("rename to ".length);
			}
			if (!raw.startsWith("@@")) continue;
		}
		current.lines.push(raw);
		if (raw.startsWith("+")) current.additions += 1;
		else if (raw.startsWith("-")) current.deletions += 1;
	}
	flush();
	// A trailing newline in git's output leaves an empty last line in the final hunk.
	for (const f of files) if (f.patch?.endsWith("\n")) f.patch = f.patch.replace(/\n+$/, "");
	return files;
}

/** Files that usually hold secrets; never send their contents anywhere. Examples and templates are fine. */
const SECRET_FILE =
	/(^|\/)(\.env(\.(?!example$|sample$|template$|dist$)[\w.-]+)?|\.npmrc|\.netrc|\.pypirc|credentials(\.json)?|id_(rsa|dsa|ecdsa|ed25519)|[^/]+\.(pem|key|p12|pfx|keystore|jks))$/i;

export function isSecretFile(path: string): boolean {
	return SECRET_FILE.test(path);
}
