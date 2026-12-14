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
