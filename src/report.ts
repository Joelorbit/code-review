import type { ReviewComment } from "./github.js";
import type { Finding, ReviewResult } from "./review.js";

export const MARKER = "<!-- code-review-bot -->";

const ICON: Record<Finding["severity"], string> = {
	blocker: "🔴 Blocker",
	suggestion: "🟡 Suggestion",
	nit: "⚪ Nit",
};

const ORDER: Finding["severity"][] = ["blocker", "suggestion", "nit"];

function findingText(f: Finding): string {
	return `**${ICON[f.severity]}: ${f.title}**\n\n${f.explanation}`;
}

/**
 * Split findings into inline comments (on a line GitHub accepts) and the rest,
 * which go in the review body so nothing is lost.
 */
export function placeFindings(
	findings: Finding[],
	commentable: Map<string, Set<number>>,
): { inline: ReviewComment[]; general: Finding[] } {
	const inline: ReviewComment[] = [];
	const general: Finding[] = [];
	for (const f of findings) {
		if (f.line > 0 && commentable.get(f.path)?.has(f.line)) {
			inline.push({ path: f.path, line: f.line, side: "RIGHT", body: findingText(f) });
		} else {
			general.push(f);
		}
	}
	return { inline, general };
}

export function reviewBody(
	result: ReviewResult,
	decision: "APPROVE" | "REQUEST_CHANGES",
	general: Finding[],
	model: string,
): string {
	const counts = ORDER.map((s) => `${result.findings.filter((f) => f.severity === s).length} ${s}`).join(" · ");
	const heading =
		decision === "APPROVE"
			? "### ✅ Approved: no blocking problems found"
			: "### ❌ Changes requested: fix the blockers, then push again";
	const lines = [MARKER, heading, "", result.summary, "", `Findings: ${counts}.`];
	const sorted = [...general].sort((a, b) => ORDER.indexOf(a.severity) - ORDER.indexOf(b.severity));
	if (sorted.length > 0) {
		lines.push("", "#### Findings not tied to a changed line");
		for (const f of sorted) {
			const where = f.line > 0 ? `${f.path}:${f.line}` : f.path;
			lines.push("", `\`${where}\` ${findingText(f)}`);
		}
	}
	lines.push("", `<sub>Automated review by ${model}. Every push is reviewed again.</sub>`);
	return lines.join("\n");
}
