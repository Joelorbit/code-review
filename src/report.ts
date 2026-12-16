import type { ReviewComment } from "./github.js";
import type { Finding, PreviousFinding, ReviewResult } from "./review.js";

/** Marks the review this action posts. */
export const MARKER = "<!-- code-review-bot -->";
/** Marks the walkthrough comment, which is edited in place on every review. */
export const WALKTHROUGH_MARKER = "<!-- code-review:walkthrough -->";
/** Marks answers to /ask questions. */
export const CHAT_MARKER = "<!-- code-review:chat -->";

const STATE_PATTERN = /<!-- code-review:state (.*?) -->/s;

export type Verdict = "APPROVE" | "REQUEST_CHANGES";

/** What the walkthrough comment remembers between reviews. */
export interface ReviewState {
	sha: string;
	verdict: Verdict;
	findings: PreviousFinding[];
}

const SEVERITY_LABEL: Record<Finding["severity"], string> = {
	blocker: "🔴 Blocker",
	suggestion: "🟡 Suggestion",
	nit: "⚪ Nit",
};

const CATEGORY_LABEL: Record<Finding["category"], string> = {
	bug: "🐛 Bug",
	security: "🔒 Security",
	data: "🗄️ Data",
	"error-handling": "🧯 Error handling",
	performance: "⚡ Performance",
	tests: "🧪 Tests",
	requirements: "📋 Requirements",
	maintainability: "🧹 Maintainability",
	docs: "📝 Docs",
	style: "🎨 Style",
};

const ORDER: Finding["severity"][] = ["blocker", "suggestion", "nit"];

const EFFORT_LABEL = ["", "Trivial", "Simple", "Moderate", "Complex", "Very complex"];

const LANGUAGE: Record<string, string> = {
	ts: "ts",
	tsx: "tsx",
	js: "js",
	jsx: "jsx",
	mjs: "js",
	py: "python",
	go: "go",
	rs: "rust",
	java: "java",
	kt: "kotlin",
	rb: "ruby",
	php: "php",
	cs: "csharp",
	sql: "sql",
	sh: "bash",
	yml: "yaml",
	yaml: "yaml",
	json: "json",
	css: "css",
	html: "html",
	md: "markdown",
};

function language(path: string): string {
	return LANGUAGE[path.split(".").pop()?.toLowerCase() ?? ""] ?? "";
}

/** A code fence longer than any backtick run inside the code. */
function fence(code: string): string {
	const longest = Math.max(2, ...[...code.matchAll(/`+/g)].map((m) => m[0].length));
	return "`".repeat(longest + 1);
}

function cell(text: string): string {
	return text.replace(/\|/g, "\\|").replace(/\r?\n/g, "<br>");
}

function shortSha(sha: string): string {
	return sha.slice(0, 7);
}

function sortBySeverity<T extends { severity: Finding["severity"] }>(items: T[]): T[] {
	return [...items].sort((a, b) => ORDER.indexOf(a.severity) - ORDER.indexOf(b.severity));
}

function counts(findings: Finding[]): string {
	return ORDER.map((s) => {
		const n = findings.filter((f) => f.severity === s).length;
		return `${n} ${s}${n === 1 ? "" : "s"}`;
	}).join(" · ");
}

/** Whether every line from start to end can carry a multi-line comment. */
function rangeCommentable(lines: Set<number> | undefined, start: number, end: number): boolean {
	if (!lines || start <= 0 || end < start) return false;
	for (let line = start; line <= end; line++) if (!lines.has(line)) return false;
	return true;
}

function findingBody(f: Finding, committable: boolean): string {
	const parts = [
		`_${SEVERITY_LABEL[f.severity]}_ · _${CATEGORY_LABEL[f.category]}_`,
		"",
		`**${f.title}**`,
		"",
		f.explanation,
	];
	const fix = f.fix.replace(/\s+$/, "");
	if (fix) {
		const marks = fence(fix);
		if (committable) {
			parts.push("", `${marks}suggestion`, fix, marks);
		} else {
			parts.push(
				"",
				"<details>",
				"<summary>Proposed fix</summary>",
				"",
				`${marks}${language(f.path)}`,
				fix,
				marks,
				"",
				"</details>",
			);
		}
	}
	return parts.join("\n");
}

/**
 * Split findings into inline comments (on lines GitHub accepts) and the rest.
 * Nits never go inline, to keep the diff readable. A fix becomes a one-click
 * suggestion only when its whole line range is in the diff.
 */
export function placeFindings(
	findings: Finding[],
	commentable: Map<string, Set<number>>,
): { inline: ReviewComment[]; outside: Finding[]; nits: Finding[] } {
	const inline: ReviewComment[] = [];
	const outside: Finding[] = [];
	const nits: Finding[] = [];
	for (const f of sortBySeverity(findings)) {
		const lines = commentable.get(f.path);
		if (f.severity === "nit") {
			nits.push(f);
			continue;
		}
		if (f.line <= 0 || !lines?.has(f.line)) {
			outside.push(f);
			continue;
		}
		const start = f.start_line > 0 && f.start_line <= f.line ? f.start_line : f.line;
		const multi = start < f.line && rangeCommentable(lines, start, f.line);
		const committable = start === f.line || multi;
		const comment: ReviewComment = { path: f.path, line: f.line, side: "RIGHT", body: findingBody(f, committable) };
		if (multi) {
			comment.start_line = start;
			comment.start_side = "RIGHT";
		}
		inline.push(comment);
	}
	return { inline, outside, nits };
}

function location(f: Finding): string {
	if (f.line <= 0) return f.path;
	const start = f.start_line > 0 && f.start_line < f.line ? `${f.start_line}-` : "";
	return `${f.path}:${start}${f.line}`;
}

function detailsList(summary: string, findings: Finding[]): string[] {
	if (findings.length === 0) return [];
	const lines = ["", "<details>", `<summary>${summary} (${findings.length})</summary>`, ""];
	for (const f of findings) lines.push(`- \`${location(f)}\` ${findingBody(f, false).replace(/\n/g, "\n  ")}`, "");
	lines.push("</details>");
	return lines;
}

export function reviewBody(
	result: ReviewResult,
	decision: Verdict,
	placed: { inline: ReviewComment[]; outside: Finding[]; nits: Finding[] },
	model: string,
): string {
	const blockers = result.findings.filter((f) => f.severity === "blocker").length;
	const heading =
		decision === "APPROVE"
			? "### ✅ Approved: no blocking problems found"
			: `### ❌ Changes requested: ${blockers} blocker${blockers === 1 ? "" : "s"} to fix`;
	const lines = [
		MARKER,
		heading,
		"",
		`**Actionable comments posted: ${placed.inline.length}** · ${counts(result.findings)}`,
	];
	lines.push(...detailsList("⚠️ Comments outside the diff", placed.outside));
	lines.push(...detailsList("🧹 Nitpicks", placed.nits));
	lines.push(
		"",
		"The walkthrough comment above has the summary of this pull request.",
		"",
		`<sub>Reviewed by ${model}. Every push is reviewed again. Comment <code>/ask</code>, <code>/review</code>, or <code>/help</code>.</sub>`,
	);
	return lines.join("\n");
}

const STATUS_LABEL = { met: "✅ Met", not_met: "❌ Not met", unclear: "❓ Unclear" } as const;

export function walkthroughBody(
	result: ReviewResult,
	decision: Verdict,
	sha: string,
	model: string,
	issueTitles: Map<number, string>,
): string {
	const lines = [WALKTHROUGH_MARKER, "## 📝 Walkthrough", "", result.summary.trim()];

	if (result.changes.length > 0) {
		lines.push("", "## Changes", "", "| File(s) | Change |", "| --- | --- |");
		for (const entry of result.changes) {
			lines.push(`| ${entry.files.map((f) => `\`${cell(f)}\``).join("<br>")} | ${cell(entry.change)} |`);
		}
	}

	const diagram = result.diagram
		.trim()
		.replace(/^```(?:mermaid)?\s*/i, "")
		.replace(/```\s*$/, "")
		.trim();
	if (diagram) lines.push("", "## Sequence diagram", "", "```mermaid", diagram.replace(/```/g, ""), "```");

	if (result.linked_issues.length > 0) {
		lines.push("", "## Linked issues", "", "| Issue | Requirement | Status | Note |", "| --- | --- | --- | --- |");
		for (const item of result.linked_issues) {
			const title = issueTitles.get(item.issue);
			const issue = title ? `#${item.issue} ${cell(title)}` : `#${item.issue}`;
			lines.push(`| ${issue} | ${cell(item.requirement)} | ${STATUS_LABEL[item.status]} | ${cell(item.note)} |`);
		}
	}

	const effort = Math.min(5, Math.max(1, Math.round(result.effort)));
	const minutes = Math.max(1, Math.round(result.effort_minutes));
	lines.push("", "## Estimated review effort", "", `🎯 ${effort} (${EFFORT_LABEL[effort]}) · ⏱️ ~${minutes} minutes`);

	const status =
		decision === "APPROVE"
			? "✅ **Approved.** No blocking problems found."
			: "❌ **Changes requested.** Fix the blockers in the review comments, then push again.";
	lines.push("", "## Review status", "", `${status} ${counts(result.findings)} on commit \`${shortSha(sha)}\`.`);

	lines.push(
		"",
		"<details>",
		"<summary>💬 Talk to the reviewer</summary>",
		"",
		"- `/ask <question>` in a pull request comment, for example `/ask why is this a blocker?`",
		"- `/ask` in a reply to one of its line comments discusses that line.",
		"- `/review` reviews the latest commit again; a new push does the same.",
		"- `/help` lists the commands.",
		"",
		"</details>",
		"",
		`<sub>Reviewed by ${model}.</sub>`,
	);

	const state: ReviewState = {
		sha,
		verdict: decision,
		findings: result.findings
			.filter((f) => f.severity !== "nit")
			.slice(0, 30)
			.map((f) => ({ path: f.path, line: f.line, severity: f.severity, title: f.title })),
	};
	// "--" cannot appear inside an HTML comment.
	lines.push(`<!-- code-review:state ${JSON.stringify(state).replace(/--/g, "\\u002d\\u002d")} -->`);
	return lines.join("\n");
}

/** The state saved in a walkthrough comment, or null when there is none. */
export function readState(body: string | null | undefined): ReviewState | null {
	const match = body ? STATE_PATTERN.exec(body) : null;
	if (!match?.[1]) return null;
	try {
		const state = JSON.parse(match[1]) as ReviewState;
		if (typeof state.sha !== "string" || !Array.isArray(state.findings)) return null;
		if (state.verdict !== "APPROVE" && state.verdict !== "REQUEST_CHANGES") return null;
		return state;
	} catch {
		return null;
	}
}

export function chatBody(answer: string, model: string): string {
	return [
		CHAT_MARKER,
		answer.trim(),
		"",
		`<sub>Answered by ${model}. This does not change the review verdict.</sub>`,
	].join("\n");
}

export function helpBody(reviewJob: string): string {
	return [
		CHAT_MARKER,
		"### 🤖 Reviewer commands",
		"",
		"| Command | What it does |",
		"| --- | --- |",
		"| `/ask <question>` | Answers a question about this pull request, its diff, or the review. |",
		"| `/ask <question>` in a reply to a line comment | Discusses that line and its finding. |",
		`| \`/review\` | Reviews the latest commit again and updates the **${reviewJob}** check. |`,
		"| `/help` | Shows this list. |",
		"",
		"Every push is reviewed automatically. Any 🔴 blocker requests changes; suggestions and nits never block.",
		"Only collaborators can use these commands.",
	].join("\n");
}

export interface Paint {
	bold(text: string): string;
	dim(text: string): string;
	red(text: string): string;
	yellow(text: string): string;
	green(text: string): string;
	cyan(text: string): string;
}

const ANSI = (code: number) => (text: string) => `\u001b[${code}m${text}\u001b[0m`;
export const COLOR: Paint = {
	bold: ANSI(1),
	dim: ANSI(2),
	red: ANSI(31),
	yellow: ANSI(33),
	green: ANSI(32),
	cyan: ANSI(36),
};
const same = (text: string) => text;
export const PLAIN: Paint = { bold: same, dim: same, red: same, yellow: same, green: same, cyan: same };

function indent(text: string, by: string): string {
	// Keep the first line's indentation: it matters in code.
	return text
		.replace(/^\n+|\s+$/g, "")
		.split("\n")
		.map((line) => `${by}${line}`)
		.join("\n");
}

/** The review as plain text for a terminal, most severe findings first. */
export function textReport(result: ReviewResult, decision: Verdict, model: string, paint: Paint = PLAIN): string {
	const tone = { blocker: paint.red, suggestion: paint.yellow, nit: paint.dim } as const;
	const out: string[] = [paint.bold("Summary"), indent(result.summary, "  "), ""];
	if (result.changes.length > 0) {
		out.push(paint.bold("Changes"));
		for (const entry of result.changes) out.push(`  ${paint.cyan(entry.files.join(", "))}: ${entry.change}`);
		out.push("");
	}
	const findings = sortBySeverity(result.findings);
	if (findings.length > 0) {
		out.push(paint.bold(`Findings (${counts(result.findings)})`), "");
		for (const f of findings) {
			out.push(
				`${tone[f.severity](`[${f.severity}]`)} ${paint.cyan(location(f))} ${paint.dim(`(${f.category})`)}`,
				`  ${paint.bold(f.title)}`,
				indent(f.explanation, "  "),
			);
			const fix = f.fix.replace(/\s+$/, "");
			if (fix) out.push(paint.dim("  Fix:"), indent(fix, `  ${paint.green("+")} `));
			out.push("");
		}
	}
	const effort = Math.min(5, Math.max(1, Math.round(result.effort)));
	out.push(
		paint.dim(`Review effort ${effort}/5 (${EFFORT_LABEL[effort]}), about ${Math.max(1, result.effort_minutes)} min.`),
		decision === "APPROVE"
			? paint.green(paint.bold("✔ Looks good: no blocking problems."))
			: paint.red(
					paint.bold(`✖ Changes needed: ${result.findings.filter((f) => f.severity === "blocker").length} blocker(s).`),
				),
		paint.dim(`Reviewed by ${model}.`),
	);
	return out.join("\n");
}
