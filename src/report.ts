import type { ReviewComment } from "./github.js";
import type { Finding, PreviousFinding, ReviewResult } from "./review.js";
import { VERSION } from "./version.js";

/** Marks the review this action posts. */
export const MARKER = "<!-- code-review-bot -->";
/** Marks the walkthrough comment, which is edited in place on every review. */
export const WALKTHROUGH_MARKER = "<!-- code-review:walkthrough -->";
/** Marks answers to /ask questions. */
export const CHAT_MARKER = "<!-- code-review:chat -->";
/** Starts and ends the note in the walkthrough while automatic reviews are paused. */
export const PAUSED_MARKER = "<!-- code-review:paused -->";
const PAUSED_END = "<!-- code-review:paused-end -->";

const STATE_PATTERN = /<!-- code-review:state (.*?) -->/s;
const FINDING_PATTERN = /<!-- code-review:finding ([\w.-]+) -->/;

export type Verdict = "APPROVE" | "REQUEST_CHANGES";

/** What the walkthrough comment remembers between reviews. */
export interface ReviewState {
	sha: string;
	verdict: Verdict;
	findings: PreviousFinding[];
}

/** A finding with the id its line comment carries from push to push. */
export interface Tracked extends Finding {
	id: string;
}

/** Every icon in .github/assets/icons, by file name. */
export const ICON_NAMES = [
	"blocker",
	"suggestion",
	"nit",
	"approved",
	"changes",
	"met",
	"not-met",
	"unclear",
	"reviewing",
	"failed",
	"paused",
	"learned",
	"fixed",
	"logo",
] as const;
export type IconName = (typeof ICON_NAMES)[number];

function iconBase(): string {
	const base =
		process.env.CODE_REVIEW_ICON_BASE ??
		`https://raw.githubusercontent.com/Joelorbit/code-review/v${VERSION}/.github/assets/icons`;
	return base.replace(/\/+$/, "");
}

/** An icon from this release's tag. The words next to it carry the meaning, so its alt text is empty. */
export function icon(name: IconName, size = 16): string {
	return `<img src="${iconBase()}/${name}.svg" width="${size}" height="${size}" alt="">`;
}

const SEVERITY_NAME: Record<Finding["severity"], string> = {
	blocker: "Blocker",
	suggestion: "Suggestion",
	nit: "Nit",
};

const CATEGORY_LABEL: Record<Finding["category"], string> = {
	bug: "Bug",
	security: "Security",
	data: "Data",
	"error-handling": "Error handling",
	performance: "Performance",
	tests: "Tests",
	requirements: "Requirements",
	maintainability: "Maintainability",
	docs: "Docs",
	style: "Style",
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
export function fence(code: string): string {
	const longest = Math.max(2, ...[...code.matchAll(/`+/g)].map((m) => m[0].length));
	return "`".repeat(longest + 1);
}

function cell(text: string): string {
	return text.replace(/\|/g, "\\|").replace(/\r?\n/g, "<br>");
}

function shortSha(sha: string): string {
	return sha.slice(0, 7);
}

export function plural(n: number, word: string): string {
	return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function sortBySeverity<T extends { severity: Finding["severity"] }>(items: T[]): T[] {
	return [...items].sort((a, b) => ORDER.indexOf(a.severity) - ORDER.indexOf(b.severity));
}

function counts(findings: Finding[]): string {
	return ORDER.map((s) => plural(findings.filter((f) => f.severity === s).length, s)).join(" · ");
}

/**
 * Give every finding an id: its own stable id (built-in checks have one), the
 * id of the previous finding it repeats, or a new one made from the commit.
 * Each id is used at most once.
 */
export function assignIds(
	findings: (Finding & { id?: string })[],
	previous: PreviousFinding[],
	sha: string,
): Tracked[] {
	const known = new Set(previous.map((p) => p.id));
	const used = new Set<string>();
	let n = 0;
	return findings.map((f) => {
		let id = "";
		if (f.id && !used.has(f.id)) id = f.id;
		else if (f.previous_id && known.has(f.previous_id) && !used.has(f.previous_id)) id = f.previous_id;
		while (!id || used.has(id)) {
			n += 1;
			id = `${shortSha(sha)}-${n}`;
			if (known.has(id)) id = "";
		}
		used.add(id);
		return { ...f, id };
	});
}

/** The finding id a line comment carries, or null. */
export function findingId(body: string | null | undefined): string | null {
	return (body && FINDING_PATTERN.exec(body)?.[1]) || null;
}

/** Ends the reviewer's reply in a thread it closes, so it replies only once. */
export const CLOSED_MARKER = "<!-- code-review:closed -->";

/** Ends a /docstrings suggestion, so /resolve knows the thread is the reviewer's. */
export const DOCSTRING_MARKER = "<!-- code-review:docstring -->";

/**
 * Whether the reviewer's closing reply is a thread's last comment: the thread is
 * done and nobody argued since. Such a thread stays open only when the workflow
 * token was not allowed to resolve it.
 */
export function closedByReviewer(comments: { body: string }[]): boolean {
	const last = comments[comments.length - 1];
	return comments.length > 1 && last !== undefined && last.body.includes(CLOSED_MARKER);
}

/** Whether every line from start to end can carry a multi-line comment. */
function rangeCommentable(lines: Set<number> | undefined, start: number, end: number): boolean {
	if (!lines || start <= 0 || end < start) return false;
	for (let line = start; line <= end; line++) if (!lines.has(line)) return false;
	return true;
}

function findingBody(f: Finding & { id?: string }, committable: boolean): string {
	const parts = [
		`${icon(f.severity)} ${SEVERITY_NAME[f.severity]} · ${CATEGORY_LABEL[f.category]}`,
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
	if (f.id) parts.push("", `<!-- code-review:finding ${f.id} -->`);
	return parts.join("\n");
}

export interface Placed {
	inline: ReviewComment[];
	outside: Tracked[];
	nits: Tracked[];
	/** Findings whose line comment from an earlier review is still open on the current diff. */
	still: Tracked[];
}

/**
 * Split findings into inline comments (on lines GitHub accepts) and the rest.
 * Nits never go inline, to keep the diff readable. A finding whose earlier
 * line comment is still open is not posted again. A fix becomes a one-click
 * suggestion only when its whole line range is in the diff.
 */
export function placeFindings(
	findings: Tracked[],
	commentable: Map<string, Set<number>>,
	open: Set<string> = new Set(),
): Placed {
	const placed: Placed = { inline: [], outside: [], nits: [], still: [] };
	for (const f of sortBySeverity(findings)) {
		const lines = commentable.get(f.path);
		if (f.severity === "nit") {
			placed.nits.push(f);
			continue;
		}
		if (open.has(f.id)) {
			placed.still.push(f);
			continue;
		}
		if (f.line <= 0 || !lines?.has(f.line)) {
			placed.outside.push(f);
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
		placed.inline.push(comment);
	}
	return placed;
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

function verdictHeading(decision: Verdict, blockers: number): string {
	return decision === "APPROVE"
		? `### ${icon("approved", 20)} Approved: no blocking problems found`
		: `### ${icon("changes", 20)} Changes requested: ${plural(blockers, "blocker")} to fix`;
}

export interface ReviewExtras {
	/** Earlier line comments resolved by this review. */
	resolved: number;
	/** Links to the open line comments of findings in placed.still, by finding id. */
	links: Map<string, string>;
}

export function reviewBody(
	result: ReviewResult,
	decision: Verdict,
	placed: Placed,
	model: string,
	extras: ReviewExtras = { resolved: 0, links: new Map() },
): string {
	const blockers = result.findings.filter((f) => f.severity === "blocker").length;
	const lines = [
		MARKER,
		verdictHeading(decision, blockers),
		"",
		`Actionable comments posted: ${placed.inline.length} · ${counts(result.findings)}`,
	];
	const earlier: string[] = [];
	if (extras.resolved > 0) earlier.push(`${icon("fixed")} ${plural(extras.resolved, "earlier comment")} resolved.`);
	if (placed.still.length > 0) {
		earlier.push(
			`${placed.still.length === 1 ? "1 earlier comment still applies" : `${placed.still.length} earlier comments still apply`}.`,
		);
	}
	if (earlier.length > 0) lines.push("", earlier.join(" "));
	if (placed.still.length > 0) {
		lines.push("", "<details>", `<summary>Earlier comments that still apply (${placed.still.length})</summary>`, "");
		for (const f of placed.still) {
			const link = extras.links.get(f.id);
			const title = link ? `[${f.title}](${link})` : f.title;
			lines.push(`- ${icon(f.severity)} \`${location(f)}\` ${title}`);
		}
		lines.push("", "</details>");
	}
	lines.push(...detailsList(`${icon("suggestion")} Comments outside the diff`, placed.outside));
	lines.push(...detailsList(`${icon("nit")} Nitpicks`, placed.nits));
	lines.push(
		"",
		"The walkthrough comment above has the summary of this pull request.",
		"",
		`<sub>Reviewed by ${model}. Every push is reviewed again. Comment <code>/help</code> for the commands.</sub>`,
	);
	return lines.join("\n");
}

const STATUS_LABEL = {
	met: () => `${icon("met")} Met`,
	not_met: () => `${icon("not-met")} Not met`,
	unclear: () => `${icon("unclear")} Unclear`,
} as const;

export interface IssueInfo {
	title: string;
	url?: string;
}

/** The linked issue a requirement names, allowing "12" for "#12" and any letter case. */
function issueFor(ref: string, issues: Map<string, IssueInfo>): { ref: string; info?: IssueInfo } {
	const candidates = [ref, /^\d+$/.test(ref) ? `#${ref}` : "", ref.toUpperCase()];
	for (const candidate of candidates) {
		const info = candidate ? issues.get(candidate) : undefined;
		if (info) return { ref: candidate, info };
	}
	return { ref };
}

function pausedNote(): string {
	return [
		PAUSED_MARKER,
		"",
		"> [!NOTE]",
		`> ${icon("paused")} Automatic reviews are paused. New pushes are not reviewed, so the check fails until reviews resume. Comment \`/resume\` to review the latest commit.`,
		"",
		PAUSED_END,
	].join("\n");
}

export function isPaused(body: string | null | undefined): boolean {
	return Boolean(body?.includes(PAUSED_MARKER));
}

/** The walkthrough with the paused note added after its heading, or removed. */
export function setPaused(body: string, paused: boolean): string {
	const clean = body.replace(/\n*<!-- code-review:paused -->[\s\S]*?<!-- code-review:paused-end -->\n*/g, "\n\n");
	if (!paused) return clean.replace(/\n{3,}/g, "\n\n");
	const lines = clean.split("\n");
	const heading = lines.findIndex((line) => line.startsWith("## "));
	const at = heading === -1 ? Math.min(1, lines.length) : heading + 1;
	lines.splice(at, 0, "", pausedNote(), "");
	return lines.join("\n").replace(/\n{3,}/g, "\n\n");
}

/** A walkthrough with only its heading, for notes such as "paused" before the first review. */
export function emptyWalkthrough(): string {
	return `${WALKTHROUGH_MARKER}\n## ${icon("logo", 24)} Walkthrough\n`;
}

/** A short walkthrough for a status that comes before or instead of a review. */
export function walkthroughNotice(kind: IconName, text: string, saved = "", paused = false): string {
	const body = [WALKTHROUGH_MARKER, `## ${icon("logo", 24)} Walkthrough`, "", `${icon(kind)} ${text}`, saved]
		.filter((line, i, all) => line !== "" || all[i - 1] !== "")
		.join("\n");
	return paused ? setPaused(body, true) : body;
}

export interface WalkthroughInfo {
	sha: string;
	model: string;
	issues: Map<string, IssueInfo>;
	/** The findings with their ids; the non-nits are saved for the next review. */
	findings: Tracked[];
	paused?: boolean;
}

export function walkthroughBody(result: ReviewResult, decision: Verdict, info: WalkthroughInfo): string {
	const lines = [WALKTHROUGH_MARKER, `## ${icon("logo", 24)} Walkthrough`, "", result.summary.trim()];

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
			const { ref, info: issue } = issueFor(item.issue, info.issues);
			const name = issue?.url && !ref.startsWith("#") ? `[${cell(ref)}](${issue.url})` : cell(ref);
			const label = issue ? `${name} ${cell(issue.title)}` : name;
			lines.push(`| ${label} | ${cell(item.requirement)} | ${STATUS_LABEL[item.status]()} | ${cell(item.note)} |`);
		}
	}

	const effort = Math.min(5, Math.max(1, Math.round(result.effort)));
	const minutes = Math.max(1, Math.round(result.effort_minutes));
	lines.push(
		"",
		"## Estimated review effort",
		"",
		`${effort} of 5, ${(EFFORT_LABEL[effort] ?? "").toLowerCase()} · about ${minutes} minutes`,
	);

	const status =
		decision === "APPROVE"
			? `${icon("approved")} Approved. No blocking problems found.`
			: `${icon("changes")} Changes requested. Fix the blockers in the review comments, then push again.`;
	lines.push("", "## Review status", "", `${status} ${counts(result.findings)} on commit \`${shortSha(info.sha)}\`.`);

	lines.push(
		"",
		"<details>",
		"<summary>Commands</summary>",
		"",
		...COMMANDS.map(([command, where, what]) => `- \`${command}\`${where ? ` ${where}` : ""} ${what}`),
		"",
		"</details>",
		"",
		`<sub>Reviewed by ${info.model}.</sub>`,
	);

	const state: ReviewState = {
		sha: info.sha,
		verdict: decision,
		findings: info.findings
			.filter((f) => f.severity !== "nit")
			.slice(0, 30)
			.map((f) => ({ id: f.id, path: f.path, line: f.line, severity: f.severity, title: f.title })),
	};
	// "--" cannot appear inside an HTML comment.
	lines.push(`<!-- code-review:state ${JSON.stringify(state).replace(/--/g, "\\u002d\\u002d")} -->`);
	const body = lines.join("\n");
	return info.paused ? setPaused(body, true) : body;
}

/** The state saved in a walkthrough comment, or null when there is none. Findings saved before ids existed get one. */
export function readState(body: string | null | undefined): ReviewState | null {
	const match = body ? STATE_PATTERN.exec(body) : null;
	if (!match?.[1]) return null;
	try {
		const state = JSON.parse(match[1]) as ReviewState;
		if (typeof state.sha !== "string" || !Array.isArray(state.findings)) return null;
		if (state.verdict !== "APPROVE" && state.verdict !== "REQUEST_CHANGES") return null;
		state.findings = state.findings.map((f, i) => ({ ...f, id: f.id || `earlier-${i + 1}` }));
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

/** A short status reply, such as "Reviews are paused", with its icon. */
export function noticeBody(kind: IconName, text: string): string {
	return [CHAT_MARKER, `${icon(kind)} ${text}`].join("\n");
}

/** Each command: what to type, where to type it when that matters, and what it does. */
const COMMANDS: [string, string, string][] = [
	["/ask <question>", "", "answers a question about this pull request, its diff, or the review."],
	["/ask <question>", "in a reply to a line comment", "discusses that line and its finding."],
	["/review", "", "reviews the latest commit again; a new push does the same."],
	[
		"/pause",
		"",
		"stops automatic reviews of new pushes. The check fails while paused, so unreviewed code cannot pass.",
	],
	["/resume", "", "reviews the latest commit and every push after it."],
	["/resolve", "", "resolves every open line comment from the reviewer."],
	["/learn <rule>", "", "remembers a rule for every future review in this repository."],
	["/tests", "", "writes tests for this change and opens them as a pull request into this branch."],
	["/docstrings", "", "suggests docstrings for changed functions that lack them, as one-click suggestions."],
	["/help", "", "lists these commands."],
];

export function helpBody(reviewJob: string): string {
	return [
		CHAT_MARKER,
		`### ${icon("logo", 20)} Reviewer commands`,
		"",
		"| Command | What it does |",
		"| --- | --- |",
		...COMMANDS.map(([command, where, what]) => {
			const text = what.charAt(0).toUpperCase() + what.slice(1);
			const typed = `\`${command}\`${where ? ` ${where}` : ""}`;
			return `| ${typed} | ${command === "/review" ? `${text} Updates the **${reviewJob}** check.` : text} |`;
		}),
		"",
		"Every push is reviewed automatically. Any blocker requests changes; suggestions and nits never block.",
		"Only collaborators can use these commands.",
	].join("\n");
}

/** The review for the job's summary page on the Actions tab. */
export function stepSummary(
	result: ReviewResult,
	decision: Verdict,
	sha: string,
	model: string,
	pull: { number: number; url: string },
): string {
	const blockers = result.findings.filter((f) => f.severity === "blocker").length;
	const lines = [
		verdictHeading(decision, blockers),
		"",
		`Pull request [#${pull.number}](${pull.url}) · commit \`${shortSha(sha)}\` · ${counts(result.findings)}`,
		"",
		result.summary.trim(),
	];
	const shown = sortBySeverity(result.findings.filter((f) => f.severity !== "nit")).slice(0, 25);
	if (shown.length > 0) {
		lines.push("", "| Severity | Where | Finding |", "| --- | --- | --- |");
		for (const f of shown) {
			lines.push(`| ${icon(f.severity)} ${SEVERITY_NAME[f.severity]} | \`${cell(location(f))}\` | ${cell(f.title)} |`);
		}
	}
	lines.push("", `<sub>Reviewed by ${model}.</sub>`, "");
	return lines.join("\n");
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
			? paint.green(paint.bold("✓ Looks good: no blocking problems."))
			: paint.red(
					paint.bold(`✗ Changes needed: ${result.findings.filter((f) => f.severity === "blocker").length} blocker(s).`),
				),
		paint.dim(`Reviewed by ${model}.`),
	);
	return out.join("\n");
}
