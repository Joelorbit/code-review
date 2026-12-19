import { appendFileSync, readFileSync } from "node:fs";
import { builtInChecks, maskSecrets, mergeChecks } from "./checks.js";
import { linkedIssues, parseCommand, ticketKeys } from "./context.js";
import { ignoredBy } from "./diff.js";
import {
	buildDocstringsPrompt,
	buildTestsPrompt,
	DOCSTRINGS_SYSTEM_PROMPT,
	DocstringsResult,
	exampleTests,
	safeTestFiles,
	TESTS_SYSTEM_PROMPT,
	TestsResult,
} from "./extras.js";
import {
	buildDiff,
	type Changed,
	type Gathered,
	gatherContext,
	readGuidelines,
	reviewable,
	type Source,
} from "./gather.js";
import {
	GitHub,
	GitHubError,
	type Issue,
	type IssueComment,
	type PullRequest,
	type ReviewComment,
	type ReviewThread,
} from "./github.js";
import {
	addLearning,
	LEARNINGS_LABEL,
	LEARNINGS_MARKER,
	LEARNINGS_TITLE,
	learningsBody,
	MAX_LEARNINGS,
	parseLearnings,
} from "./learnings.js";
import {
	DEFAULT_CONTEXT_CHARS,
	DEFAULT_EFFORT,
	DEFAULT_MODEL,
	EFFORTS,
	type Effort,
	generateAnswer,
	generateReview,
	generateStructured,
	PROVIDER_INFO,
	PROVIDERS,
	type Provider,
	type ProviderOptions,
	ReviewError,
} from "./providers.js";
import {
	assignIds,
	CLOSED_MARKER,
	chatBody,
	closedByReviewer,
	DOCSTRING_MARKER,
	emptyWalkthrough,
	fence,
	findingId,
	helpBody,
	type IconName,
	icon,
	isPaused,
	noticeBody,
	placeFindings,
	plural,
	type ReviewState,
	readState,
	reviewBody,
	setPaused,
	stepSummary,
	type Verdict,
	WALKTHROUGH_MARKER,
	walkthroughBody,
	walkthroughNotice,
} from "./report.js";
import { type LinkedIssue, type PreviousFinding, type ReviewResult, type SourceFile, verdict } from "./review.js";
import { fetchTickets, type TicketConfig } from "./tickets.js";

/** Read an action input the way GitHub passes it: INPUT_<NAME>. */
function input(name: string, fallback = ""): string {
	const value = process.env[`INPUT_${name.toUpperCase().replace(/ /g, "_")}`]?.trim();
	return value ? value : fallback;
}

function setOutput(name: string, value: string): void {
	const file = process.env.GITHUB_OUTPUT;
	if (file) appendFileSync(file, `${name}=${value}\n`);
}

/** Markdown for the job's summary page on the Actions tab. */
function appendSummary(markdown: string): void {
	const file = process.env.GITHUB_STEP_SUMMARY;
	if (!file) return;
	try {
		appendFileSync(file, `${markdown}\n`);
	} catch {
		// A summary is a nicety; never fail a review over it.
	}
}

function fail(message: string): never {
	console.log(`::error::${message}`);
	process.exit(1);
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function runUrl(): string {
	const server = process.env.GITHUB_SERVER_URL ?? "https://github.com";
	return `${server}/${process.env.GITHUB_REPOSITORY ?? ""}/actions/runs/${process.env.GITHUB_RUN_ID ?? ""}`;
}

/** People allowed to spend the API quota and change review settings with commands. */
const TRUSTED = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

interface Config {
	options: ProviderOptions;
	maxDiffChars: number;
	maxContextChars: number;
	guidelinePaths: string[];
	reviewDrafts: boolean;
	botLogin: string;
	ignored: (path: string) => boolean;
	/** The job /review re-runs. */
	reviewJob: string;
	/** The check run fork mode creates on the pull request's commit. */
	checkName: string;
	/** What the required check is called, for messages. */
	checkLabel: string;
	tickets: TicketConfig;
}

/** A positive whole number from an input, or the fallback when the input is empty. */
function count(name: string, fallback: number): number {
	const raw = input(name);
	if (!raw) return fallback;
	const value = Number(raw);
	if (!Number.isInteger(value) || value <= 0) fail(`${name} must be a positive whole number, not "${raw}".`);
	return value;
}

function readConfig(): Config {
	const provider = input("provider", "gemini") as Provider;
	if (!PROVIDERS.includes(provider)) fail(`provider must be one of ${PROVIDERS.join(", ")}.`);
	const effort = input("effort", DEFAULT_EFFORT[provider]) as Effort;
	if (!EFFORTS.includes(effort)) fail(`effort must be one of ${EFFORTS.join(", ")}.`);
	const reviewJob = input("review-job", "ai-review");
	return {
		options: {
			provider,
			apiKey: input("api-key"),
			model: input("model", DEFAULT_MODEL[provider]),
			effort,
			baseUrl: input("base-url") || undefined,
		},
		maxDiffChars: count("max-diff-chars", 300_000),
		maxContextChars: count("max-context-chars", DEFAULT_CONTEXT_CHARS[provider]),
		guidelinePaths: input("guidelines", ".github/code-review.md,CLAUDE.md,AGENTS.md,CONTRIBUTING.md")
			.split(",")
			.map((p) => p.trim())
			.filter(Boolean),
		reviewDrafts: input("review-drafts", "true") !== "false",
		botLogin: input("bot-login", "github-actions[bot]"),
		ignored: ignoredBy(input("ignore")),
		reviewJob,
		checkName: input("check-name", "ai-review"),
		checkLabel: input("check-name") || reviewJob,
		tickets: {
			jiraUrl: input("jira-url"),
			jiraEmail: input("jira-email"),
			jiraToken: input("jira-token"),
			linearKey: input("linear-api-key"),
		},
	};
}

/** Stop with a clear message when the provider needs a key and none was passed. */
function requireKey(config: Config): void {
	const info = PROVIDER_INFO[config.options.provider];
	if (config.options.apiKey || !info.keyRequired) return;
	throw new ReviewError(
		`The api-key input is empty. Store the key as the repository secret ${info.keyEnv} and pass it as api-key: \${{ secrets.${info.keyEnv} }}. Workflows for pull requests from forks get no secrets; see "Pull requests from forks" in the README to review those.`,
	);
}

/** Reads the pull request's head commit; rules come from the base branch so a pull request cannot rewrite them. */
function pullRequestSource(github: GitHub, pr: PullRequest): Source {
	const headRepo = pr.head.repo?.full_name ?? github.repo;
	return {
		read: (path) => github.fileAt(path, pr.head.sha, headRepo),
		tree: () => github.tree(pr.head.sha, headRepo),
		readGuideline: (path) => github.fileAt(path, pr.base.ref, pr.base.repo.full_name),
	};
}

/** The walkthrough comment this action wrote, ignoring look-alikes posted by people. */
function findWalkthrough(comments: IssueComment[], botLogin: string): IssueComment | undefined {
	return comments.find((c) => c.user?.login === botLogin && c.body?.includes(WALKTHROUGH_MARKER));
}

function stateLine(state: ReviewState | null, body: string | null | undefined): string {
	if (!state || !body) return "";
	return /<!-- code-review:state .*? -->/s.exec(body)?.[0] ?? "";
}

function truncateDiff(diff: string, max: number): string {
	return diff.length > max ? `${diff.slice(0, max)}\n(diff truncated)` : diff;
}

function masked(files: SourceFile[]): SourceFile[] {
	return files.map((f) => ({ ...f, content: maskSecrets(f.content) }));
}

// ---------------------------------------------------------------- outcome

interface Outcome {
	conclusion: "success" | "failure" | "neutral";
	title: string;
	/** Markdown; shown on the check run in fork mode. */
	summary: string;
	decision?: Verdict;
}

/** Where the result of a review goes. Only the first outcome counts. */
interface Gate {
	finish(outcome: Outcome): Promise<void>;
}

/** The job's own result is the check: a failed job is a red check on the pull request. */
function jobGate(): Gate {
	let done = false;
	return {
		async finish(outcome) {
			if (done) return;
			done = true;
			if (outcome.decision) setOutput("verdict", outcome.decision);
			if (outcome.conclusion === "failure") {
				console.log(`::error::${outcome.title}`);
				process.exitCode = 1;
			} else {
				console.log(outcome.conclusion === "neutral" ? `::notice::${outcome.title}` : outcome.title);
			}
		},
	};
}

/**
 * Fork mode reviews from a workflow_run, which belongs to the base branch, not
 * the pull request. It reports through a check run on the pull request's commit.
 */
async function checkRunGate(github: GitHub, name: string, sha: string): Promise<Gate> {
	const url = runUrl();
	let id: number | null = null;
	try {
		id = await github.createCheckRun(name, sha, {
			title: "Reviewing…",
			summary: `The AI review of commit ${sha.slice(0, 7)} is running: ${url}`,
		});
	} catch (error) {
		console.log(
			`::warning::Could not create the ${name} check run (${errorText(error)}). Add "checks: write" to the workflow's permissions. The job result stands in for it.`,
		);
	}
	const fallback = jobGate();
	let done = false;
	return {
		async finish(outcome) {
			if (id === null) return fallback.finish(outcome);
			if (done) return;
			done = true;
			if (outcome.decision) setOutput("verdict", outcome.decision);
			await github.completeCheckRun(id, outcome.conclusion, { title: outcome.title, summary: outcome.summary }, url);
			console.log(`${name}: ${outcome.conclusion}. ${outcome.title}`);
		},
	};
}

function decisionOutcome(decision: Verdict, summary: string): Outcome {
	return decision === "APPROVE"
		? { conclusion: "success", title: "Approved: no blocking problems found.", summary, decision }
		: {
				conclusion: "failure",
				title: "Blocking problems found. See the review on the pull request.",
				summary,
				decision,
			};
}

/** Run a review; whatever happens, the gate gets an outcome, so a check never hangs. */
async function guarded(gate: Gate, work: () => Promise<void>): Promise<void> {
	try {
		await work();
	} catch (error) {
		const message = errorText(error);
		await gate.finish({ conclusion: "failure", title: message, summary: message }).catch(() => undefined);
		throw error;
	}
}

// ---------------------------------------------------------------- threads

function botAuthor(botLogin: string): string {
	// GraphQL names apps without the "[bot]" suffix that REST adds.
	return botLogin.replace(/\[bot\]$/, "");
}

/** The reviewer's line comment threads, by the finding id their first comment carries. */
function botThreads(threads: ReviewThread[], botLogin: string): Map<string, ReviewThread[]> {
	const author = botAuthor(botLogin);
	const out = new Map<string, ReviewThread[]>();
	for (const thread of threads) {
		const first = thread.comments[0];
		if (!first || (first.author !== author && first.author !== botLogin)) continue;
		const id = findingId(first.body);
		if (id) out.set(id, [...(out.get(id) ?? []), thread]);
	}
	return out;
}

async function safeThreads(github: GitHub, number: number): Promise<ReviewThread[]> {
	try {
		return await github.reviewThreads(number);
	} catch (error) {
		console.log(
			`::warning::Could not read the line comment threads, so fixed ones are not resolved: ${errorText(error)}`,
		);
		return [];
	}
}

/**
 * What the last review found, for the model to check again: the saved state,
 * plus open threads the state had no room for, with what people replied.
 */
function previousFindings(
	state: ReviewState | null,
	mine: Map<string, ReviewThread[]>,
	botLogin: string,
): PreviousFinding[] {
	const out = new Map<string, PreviousFinding>();
	for (const f of state?.findings ?? []) out.set(f.id, { ...f });
	for (const [id, threads] of mine) {
		// A thread already answered as fixed is not checked again; it is only resolved.
		const open = threads.find((t) => !t.isResolved && !closedByReviewer(t.comments));
		if (!open || out.has(id)) continue;
		const body = open.comments[0]?.body ?? "";
		const first = body.split("\n")[0] ?? "";
		out.set(id, {
			id,
			path: open.path,
			line: open.line ?? 0,
			severity: /Blocker/.test(first) ? "blocker" : /Nit/.test(first) ? "nit" : "suggestion",
			title: /\*\*(.+?)\*\*/.exec(body)?.[1] ?? "Earlier finding",
		});
	}
	const author = botAuthor(botLogin);
	for (const [id, threads] of mine) {
		const finding = out.get(id);
		if (!finding) continue;
		const replies = threads
			.flatMap((t) => t.comments.slice(1))
			.filter((c) => c.author !== author && c.author !== botLogin)
			.map((c) => `${c.author}: ${c.body}`)
			.slice(-5);
		if (replies.length > 0) finding.replies = replies;
	}
	return [...out.values()];
}

/** Tested: GitHub refuses resolveReviewThread to a workflow token without both permissions. */
const RESOLVE_PERMISSIONS =
	'GitHub lets a workflow resolve conversations only when its permissions include "contents: write" and "pull-requests: write".';

let warnedResolve = false;

/** Reply in a thread once, then resolve it. True when it was resolved. */
async function closeThread(github: GitHub, number: number, thread: ReviewThread, reply: string): Promise<boolean> {
	const first = thread.comments[0];
	try {
		if (first && !closedByReviewer(thread.comments))
			await github.replyToInlineComment(number, first.id, `${reply}\n\n${CLOSED_MARKER}`);
		await github.resolveThread(thread.id);
		return true;
	} catch (error) {
		if (!warnedResolve) {
			warnedResolve = true;
			console.log(`::warning::Could not resolve a line comment thread: ${errorText(error)}. ${RESOLVE_PERMISSIONS}`);
		}
		return false;
	}
}

// ---------------------------------------------------------------- learnings

async function findLearningsIssue(github: GitHub, botLogin: string): Promise<Issue | null> {
	const issues = await github.issuesWithLabel(LEARNINGS_LABEL);
	const mine = issues.filter(
		(i) => i.user?.login === botLogin && i.body?.includes(LEARNINGS_MARKER) && !i.pull_request,
	);
	// The oldest one, in case two were ever opened.
	return mine.sort((a, b) => a.number - b.number)[0] ?? null;
}

async function readLearnings(github: GitHub, botLogin: string): Promise<string[]> {
	try {
		return parseLearnings((await findLearningsIssue(github, botLogin))?.body);
	} catch (error) {
		console.log(`::warning::Could not read the team learnings: ${errorText(error)}`);
		return [];
	}
}

// ---------------------------------------------------------------- review

interface RunInfo {
	/** 1 for the first run of a commit; more when re-run by /review or from the Checks tab. */
	attempt: number;
	gate: Gate;
}

async function review(number: number, config: Config, github: GitHub, run: RunInfo): Promise<void> {
	const { gate } = run;
	const pr = await github.pullRequest(number);
	const sha = pr.head.sha;
	const short = sha.slice(0, 7);
	if (pr.draft && !config.reviewDrafts) {
		await gate.finish({
			conclusion: "neutral",
			title: "Draft pull requests are not reviewed.",
			summary: "Mark the pull request ready for review to start the review.",
		});
		return;
	}

	const walkthrough = findWalkthrough(await github.issueComments(number), config.botLogin);
	const state = readState(walkthrough?.body);
	const paused = isPaused(walkthrough?.body);
	// Marking a draft ready, or reopening, fires again for a commit that was already
	// reviewed. Reuse that verdict; a re-run (attempt 2+) always reviews again.
	if (state?.sha === sha && run.attempt === 1) {
		await gate.finish(decisionOutcome(state.verdict, `Commit ${short} was already reviewed.`));
		return;
	}
	if (paused && run.attempt === 1) {
		await gate.finish({
			conclusion: "failure",
			title: "Reviews are paused on this pull request.",
			summary: `Commit ${short} was not reviewed because reviews are paused. Comment /resume on the pull request to review it.`,
		});
		return;
	}
	requireKey(config);

	const files = reviewable(await github.changedFiles(number), config.ignored);
	const built = buildDiff(files);
	if (built.diff.length === 0) {
		await gate.finish({
			conclusion: "neutral",
			title: "No reviewable changes.",
			summary: "Only lock files, build output, binaries, or ignored paths changed.",
		});
		return;
	}
	const diff = maskSecrets(built.diff);

	const saved = stateLine(state, walkthrough?.body);
	const writeWalkthrough = async (body: string) => {
		if (walkthrough) await github.updateIssueComment(walkthrough.id, body);
		else await github.createIssueComment(number, body);
	};
	if (diff.length > config.maxDiffChars) {
		// Say so on the pull request; a red check with no reason is the worst outcome.
		const largest = [...files]
			.sort((a, b) => b.additions + b.deletions - (a.additions + a.deletions))
			.slice(0, 5)
			.map((f) => `- \`${f.filename}\` (+${f.additions} -${f.deletions})`);
		const text = [
			`This change is too large to review: the diff is ${diff.length} characters, over the ${config.maxDiffChars} limit.`,
			"",
			"Largest files:",
			...largest,
			"",
			'Split the pull request, skip generated files with the `ignore` input (for example `ignore: "generated/**,*.snap"`), or raise `max-diff-chars`.',
		].join("\n");
		await writeWalkthrough(walkthroughNotice("failed", text, saved, paused));
		await gate.finish({
			conclusion: "failure",
			title: `The diff is ${diff.length} characters, over the ${config.maxDiffChars} limit.`,
			summary: text,
		});
		return;
	}
	await writeWalkthrough(walkthroughNotice("reviewing", `Reviewing commit \`${short}\`…`, saved, paused));
	// Later writes must edit the comment just created instead of adding another.
	const current = walkthrough ?? findWalkthrough(await github.issueComments(number), config.botLogin);
	const updateWalkthrough = async (body: string) => {
		if (current) await github.updateIssueComment(current.id, body);
		else await github.createIssueComment(number, body);
	};

	try {
		const [context, learnings, threads] = await Promise.all([
			gatherPullRequest(github, pr, files, config),
			readLearnings(github, config.botLogin),
			safeThreads(github, number),
		]);
		const mine = botThreads(threads, config.botLogin);
		const previous = previousFindings(state, mine, config.botLogin);
		const { value: result, model } = await generateReview(
			{
				title: pr.title,
				description: pr.body ?? "",
				author: pr.user.login,
				diff,
				// Built-in checks judge their own findings again; the model needs only its own.
				previous: previous.filter((p) => !p.id.startsWith("check-")),
				learnings,
				...context,
				files: masked(context.files),
				related: masked(context.related),
			},
			config.options,
		);

		const checks = builtInChecks(files);
		const tracked = assignIds(mergeChecks(result.findings, checks), previous, sha);
		const merged: ReviewResult = { ...result, findings: tracked };
		const decision = verdict(merged);

		const present = new Set(tracked.map((f) => f.id));
		const checkIds = new Set(checks.map((c) => c.id));
		const fixed = new Set(
			[
				...result.fixed.filter((id) => !id.startsWith("check-")),
				...previous.filter((p) => p.id.startsWith("check-") && !checkIds.has(p.id)).map((p) => p.id),
			].filter((id) => !present.has(id)),
		);

		// A finding that already has a line comment is not posted again. One a person
		// resolved stays resolved; it is listed in the review instead.
		const open = new Set<string>();
		const links = new Map<string, string>();
		const moved = new Map<string, ReviewThread[]>();
		for (const f of tracked) {
			if (f.severity === "nit") continue;
			const list = mine.get(f.id) ?? [];
			const keep = list.find((t) => !t.isResolved && !t.isOutdated) ?? list.find((t) => t.isResolved);
			if (keep) {
				open.add(f.id);
				const url = keep.comments[0]?.url;
				if (url) links.set(f.id, url);
			} else {
				const old = list.filter((t) => !t.isResolved && t.isOutdated);
				if (old.length > 0) moved.set(f.id, old);
			}
		}

		let resolved = 0;
		for (const [id, threads] of mine) {
			for (const thread of threads) {
				// Fixed now, or answered by an earlier run whose token was not allowed to resolve it.
				if (thread.isResolved || !(fixed.has(id) || closedByReviewer(thread.comments))) continue;
				if (await closeThread(github, number, thread, `${icon("fixed")} Fixed in ${sha}.`)) resolved += 1;
			}
		}

		const placed = placeFindings(tracked, built.commentable, open);
		await postReview(
			github,
			number,
			sha,
			decision,
			reviewBody(merged, decision, placed, model, { resolved, links }),
			placed.inline,
		);
		// Outdated threads whose finding moved to a new line comment: point to it and close them.
		const posted = new Set(placed.inline.map((c) => findingId(c.body)));
		for (const [id, threads] of moved) {
			if (!posted.has(id)) continue;
			for (const thread of threads) {
				await closeThread(
					github,
					number,
					thread,
					"The code changed; this is still open in a new comment on the latest commit.",
				);
			}
		}

		const issues = new Map(context.issues.map((i) => [i.ref, { title: i.title, url: i.url }]));
		await updateWalkthrough(walkthroughBody(merged, decision, { sha, model, issues, findings: tracked, paused }));
		const summary = stepSummary(merged, decision, sha, model, { number, url: pr.html_url });
		appendSummary(summary);
		console.log(
			`Verdict: ${decision}. ${plural(tracked.length, "finding")}, ${plural(placed.inline.length, "new line comment")}, ${resolved} resolved.`,
		);
		await gate.finish(decisionOutcome(decision, summary));
	} catch (error) {
		const message = errorText(error);
		await updateWalkthrough(
			walkthroughNotice(
				"failed",
				`The review of commit \`${short}\` failed: ${message}\n\nComment \`/review\` to try again, re-run the **${config.checkLabel}** check, or push a new commit.`,
				saved,
				paused,
			),
		).catch(() => undefined);
		await gate.finish({
			conclusion: "failure",
			title: error instanceof ReviewError ? `${message} The check stays red until a review succeeds.` : message,
			summary: message,
		});
		if (!(error instanceof ReviewError)) throw error;
	}
}

async function gatherPullRequest(
	github: GitHub,
	pr: PullRequest,
	files: Changed[],
	config: Config,
): Promise<Gathered & { issues: LinkedIssue[] }> {
	const gathered = await gatherContext(pullRequestSource(github, pr), files, config);
	const issues: LinkedIssue[] = [];
	for (const link of linkedIssues(`${pr.title}\n${pr.body ?? ""}`, github.repo, pr.number).slice(0, 3)) {
		const issue = await github.issue(link.number);
		if (!issue || issue.pull_request) continue;
		issues.push({
			ref: `#${issue.number}`,
			title: issue.title,
			body: (issue.body ?? "").slice(0, 8000),
			closes: link.closes,
			url: issue.html_url,
		});
	}
	issues.push(...(await fetchTickets(ticketKeys(`${pr.title}\n${pr.body ?? ""}`, pr.head.ref), config.tickets)));
	return { ...gathered, issues };
}

async function postReview(
	github: GitHub,
	number: number,
	sha: string,
	decision: Verdict,
	body: string,
	inline: ReviewComment[],
): Promise<void> {
	try {
		await github.createReview(number, sha, decision, body, inline);
		return;
	} catch (error) {
		// Approving needs "Allow GitHub Actions to create and approve pull requests",
		// and nobody can approve their own pull request. The check result still counts.
		if (!(error instanceof GitHubError) || error.status !== 422) throw error;
		console.log(`::warning::Could not submit a ${decision} review (${error.message}). Posting it as a comment.`);
	}
	await postComments(github, number, sha, body, inline);
}

/** A COMMENT review; line comments GitHub will not place move into the body. */
async function postComments(
	github: GitHub,
	number: number,
	sha: string,
	body: string,
	inline: ReviewComment[],
): Promise<void> {
	try {
		await github.createReview(number, sha, "COMMENT", body, inline);
	} catch (error) {
		if (!(error instanceof GitHubError) || error.status !== 422) throw error;
		const extra = inline.map((c) => `\n---\n\`${c.path}:${c.line}\`\n\n${c.body}`).join("\n");
		await github.createReview(number, sha, "COMMENT", `${body}\n${extra}`, []);
	}
}

// ---------------------------------------------------------------- chat

interface CommentEvent {
	issue?: { number: number; pull_request?: unknown };
	pull_request?: { number: number };
	comment: {
		id: number;
		body: string;
		path?: string;
		line?: number | null;
		diff_hunk?: string;
		in_reply_to_id?: number;
		author_association: string;
		user: { login: string; type: string };
	};
}

async function chat(event: CommentEvent, inline: boolean, config: Config, github: GitHub): Promise<void> {
	const { comment } = event;
	const command = parseCommand(comment.body);
	if (command === null || comment.user.type === "Bot") return;
	const number = inline ? event.pull_request?.number : event.issue?.pull_request ? event.issue.number : undefined;
	if (!number) return;
	if (!TRUSTED.has(comment.author_association)) {
		console.log(`::notice::Ignoring /${command.name} from ${comment.user.login}, who is not a collaborator.`);
		return;
	}

	const reply = async (body: string) => {
		if (!body) return;
		try {
			if (inline) await github.replyToInlineComment(number, comment.in_reply_to_id ?? comment.id, body);
			else await github.createIssueComment(number, body);
		} catch (error) {
			if (error instanceof GitHubError && error.status === 403) {
				console.log(
					"::warning::Cannot comment: the token is read-only. Line-comment events on pull requests from forks get read-only tokens; use commands in the conversation tab there.",
				);
				return;
			}
			throw error;
		}
	};
	// A reaction shows the command was seen while the answer is written.
	await github.react(comment.id, inline, "eyes").catch(() => undefined);

	try {
		switch (command.name) {
			case "help":
				return await reply(helpBody(config.checkLabel));
			case "review": {
				const rerun = await rerunReview(github, number, config.reviewJob, config.checkLabel);
				return await reply(noticeBody(rerun.kind, rerun.text));
			}
			case "pause":
				return await reply(await pause(github, number, config));
			case "resume":
				return await reply(await resume(github, number, config));
			case "resolve":
				return await reply(await resolveAll(github, number, config));
			case "learn":
				return await reply(await learn(github, number, config, command.rule, comment, inline));
			case "tests":
				return await reply(await writeTests(github, number, config));
			case "docstrings":
				return await reply(await writeDocstrings(github, number, config));
			case "ask":
				return await reply(await answer(github, number, config, event, inline, command.question));
		}
	} catch (error) {
		if (error instanceof ReviewError) {
			await reply(noticeBody("failed", `I could not finish \`/${command.name}\`: ${error.message}`));
			return;
		}
		throw error;
	}
}

async function answer(
	github: GitHub,
	number: number,
	config: Config,
	event: CommentEvent,
	inline: boolean,
	question: string,
): Promise<string> {
	const { comment } = event;
	if (!question) return noticeBody("unclear", "Add a question after `/ask`, for example `/ask why is this a blocker?`");
	requireKey(config);
	const pr = await github.pullRequest(number);
	const files = reviewable(await github.changedFiles(number), config.ignored);
	const diff = maskSecrets(truncateDiff(buildDiff(files).diff, config.maxDiffChars));

	const conversation = await github.issueComments(number);
	const state = readState(findWalkthrough(conversation, config.botLogin)?.body);

	let thread: string;
	let location: string | undefined;
	if (inline) {
		const root = comment.in_reply_to_id ?? comment.id;
		const comments = (await github.inlineComments(number))
			.filter((c) => c.id === root || c.in_reply_to_id === root)
			.sort((a, b) => a.id - b.id);
		location = comment.path ? `${comment.path}:${comment.line ?? ""}` : undefined;
		thread = [
			comment.diff_hunk ? `Code under discussion:\n${comment.diff_hunk}` : "",
			...comments
				.filter((c) => c.id !== comment.id)
				.map((c) => `${c.user?.login ?? "someone"}: ${c.body.slice(0, 3000)}`),
		]
			.filter(Boolean)
			.join("\n\n");
	} else {
		thread = conversation
			.filter((c) => c.id !== comment.id && !c.body?.includes(WALKTHROUGH_MARKER))
			.slice(-8)
			.map((c) => `${c.user?.login ?? "someone"}: ${(c.body ?? "").slice(0, 2000)}`)
			.join("\n\n");
	}

	const { value, model } = await generateAnswer(
		{
			question,
			asker: comment.user.login,
			title: pr.title,
			description: pr.body ?? "",
			diff,
			guidelines: await readGuidelines(pullRequestSource(github, pr), config.guidelinePaths),
			learnings: await readLearnings(github, config.botLogin),
			previous: state?.findings ?? [],
			thread: maskSecrets(thread),
			location,
		},
		config.options,
	);
	const quoted = question
		.split("\n")
		.slice(0, 3)
		.map((line) => `> ${line}`)
		.join("\n");
	return chatBody(`${quoted}\n\n${value}`, model);
}

async function pause(github: GitHub, number: number, config: Config): Promise<string> {
	const walkthrough = findWalkthrough(await github.issueComments(number), config.botLogin);
	if (isPaused(walkthrough?.body)) {
		return noticeBody("paused", "Reviews are already paused. Comment `/resume` to review the latest commit.");
	}
	const body = setPaused(walkthrough?.body ?? emptyWalkthrough(), true);
	if (walkthrough) await github.updateIssueComment(walkthrough.id, body);
	else await github.createIssueComment(number, body);
	return noticeBody(
		"paused",
		`Automatic reviews are paused. New pushes are not reviewed, and the **${config.checkLabel}** check fails until reviews resume, so unreviewed code cannot pass. Comment \`/resume\` to review the latest commit, or \`/review\` for a single review.`,
	);
}

async function resume(github: GitHub, number: number, config: Config): Promise<string> {
	const walkthrough = findWalkthrough(await github.issueComments(number), config.botLogin);
	const wasPaused = isPaused(walkthrough?.body);
	if (walkthrough && wasPaused)
		await github.updateIssueComment(walkthrough.id, setPaused(walkthrough.body ?? "", false));
	const rerun = await rerunReview(github, number, config.reviewJob, config.checkLabel);
	const lead = wasPaused ? "Automatic reviews resumed." : "Automatic reviews were not paused.";
	return noticeBody(rerun.kind, `${lead} ${rerun.text}`);
}

async function resolveAll(github: GitHub, number: number, config: Config): Promise<string> {
	const threads = await github.reviewThreads(number);
	const author = botAuthor(config.botLogin);
	const docstrings = threads.filter((t) => {
		const first = t.comments[0];
		return first?.body.includes(DOCSTRING_MARKER) && (first.author === author || first.author === config.botLogin);
	});
	const open = [...[...botThreads(threads, config.botLogin).values()].flat(), ...docstrings].filter(
		(t) => !t.isResolved,
	);
	if (open.length === 0) return noticeBody("fixed", "There are no open line comments from the reviewer.");
	let done = 0;
	for (const thread of open) {
		try {
			await github.resolveThread(thread.id);
			done += 1;
		} catch (error) {
			if (error instanceof GitHubError && error.status === 403) {
				return noticeBody(
					"failed",
					`I could not resolve the comments. ${RESOLVE_PERMISSIONS} Add both to the chat workflow.`,
				);
			}
			throw error;
		}
	}
	return noticeBody(
		"fixed",
		`Resolved ${plural(done, "open line comment")} from the reviewer. The verdict does not change; the next review checks the code again.`,
	);
}

async function learn(
	github: GitHub,
	number: number,
	config: Config,
	rule: string,
	comment: CommentEvent["comment"],
	inline: boolean,
): Promise<string> {
	const text = rule.replace(/\s+/g, " ").trim();
	if (!text) {
		return noticeBody(
			"unclear",
			"Add the rule after `/learn`, for example `/learn We use snake_case for database columns.`",
		);
	}
	if (text.length > 500)
		return noticeBody("failed", "Keep a rule under 500 characters, so every review can include it.");
	const full = inline && comment.path ? `${text} (about ${comment.path})` : text;
	let issue = await findLearningsIssue(github, config.botLogin);
	if (!issue) {
		await github.ensureLabel(LEARNINGS_LABEL, "1F6F4A", "Rules the AI reviewer follows in every review");
		issue = await github.createIssue(LEARNINGS_TITLE, learningsBody(), [LEARNINGS_LABEL]);
	}
	if (parseLearnings(issue.body).length >= MAX_LEARNINGS) {
		return noticeBody("failed", `#${issue.number} already holds ${MAX_LEARNINGS} rules. Delete some there first.`);
	}
	await github.updateIssueBody(issue.number, addLearning(issue.body, full, comment.user.login, number));
	return noticeBody(
		"learned",
		`Learned: ${full}\n\nEvery future review in this repository follows this rule. See, edit, or delete the rules in #${issue.number}.`,
	);
}

async function writeTests(github: GitHub, number: number, config: Config): Promise<string> {
	requireKey(config);
	const pr = await github.pullRequest(number);
	const files = reviewable(await github.changedFiles(number), config.ignored);
	const raw = buildDiff(files).diff;
	if (!raw) return noticeBody("unclear", "There are no reviewable changes to write tests for.");
	const source = pullRequestSource(github, pr);
	const gathered = await gatherContext(source, files, config);
	const examples: SourceFile[] = [];
	for (const path of exampleTests(
		files.map((f) => f.filename),
		gathered.tree,
	)) {
		const content = await source.read(path);
		if (content && content.length < 30_000) examples.push({ path, content });
	}
	const { value, model } = await generateStructured(
		{
			system: TESTS_SYSTEM_PROMPT,
			prompt: buildTestsPrompt({
				title: pr.title,
				description: pr.body ?? "",
				diff: maskSecrets(truncateDiff(raw, config.maxDiffChars)),
				files: masked(gathered.files),
				examples: masked(examples),
				tree: gathered.tree,
			}),
			schema: TestsResult,
			maxTokens: 32000,
		},
		config.options,
	);
	const tests = safeTestFiles(value.files);
	if (tests.length === 0) return noticeBody("unclear", `No tests written. ${value.summary}`);
	const short = pr.head.sha.slice(0, 7);
	const list = tests.map((t) => `- \`${t.path}\``).join("\n");
	if ((pr.head.repo?.full_name ?? "") !== github.repo) {
		return testsComment(
			value,
			tests,
			model,
			"This pull request comes from a fork, so the tests are here instead of in a branch.",
		);
	}
	const branch = `code-review/tests-${number}-${short}`;
	try {
		await github.commitFiles(branch, pr.head.sha, `test: add tests for #${number}\n\n${value.summary}`, tests);
	} catch (error) {
		if (!(error instanceof GitHubError) || (error.status !== 403 && error.status !== 404)) throw error;
		return testsComment(
			value,
			tests,
			model,
			'To get them as a pull request next time, give the chat workflow "contents: write".',
		);
	}
	const body = [
		`Tests for #${number}, written by the AI reviewer for commit ${pr.head.sha}.`,
		"",
		value.summary,
		"",
		list,
		"",
		"Run them before merging: generated tests can be wrong. Merge this pull request into the branch of #" +
			`${number} to add them there.`,
		"",
		"> [!NOTE]",
		"> Pull requests opened by GitHub Actions do not start workflows. Push a commit to this branch, or close and reopen this pull request, to run CI.",
		"",
		`<sub>Written by ${model}.</sub>`,
	].join("\n");
	try {
		const created = await github.createPullRequest(`Tests for #${number}: ${pr.title}`, body, branch, pr.head.ref);
		return noticeBody(
			"approved",
			`Opened #${created.number} with ${plural(tests.length, "test file")} (${value.framework}) for this branch.\n\n${list}\n\n<sub>Written by ${model}.</sub>`,
		);
	} catch (error) {
		if (!(error instanceof GitHubError) || (error.status !== 403 && error.status !== 422)) throw error;
		const server = process.env.GITHUB_SERVER_URL ?? "https://github.com";
		const compare = `${server}/${github.repo}/compare/${encodeURI(pr.head.ref)}...${encodeURI(branch)}?expand=1`;
		return noticeBody(
			"approved",
			`The tests are on branch \`${branch}\`, but I could not open the pull request. [Open it here](${compare}). To let me open it next time, turn on **Allow GitHub Actions to create and approve pull requests** under Settings, Actions, General.\n\n${list}`,
		);
	}
}

function testsComment(value: TestsResult, tests: TestsResult["files"], model: string, why: string): string {
	const blocks = tests.flatMap((t) => {
		const marks = fence(t.content);
		const lang = t.path.split(".").pop() ?? "";
		return [
			"<details>",
			`<summary><code>${t.path}</code></summary>`,
			"",
			`${marks}${lang}`,
			t.content.replace(/\n$/, ""),
			marks,
			"",
			"</details>",
		];
	});
	return noticeBody(
		"approved",
		[
			`Tests for this change (${value.framework}). ${why}`,
			"",
			value.summary,
			"",
			...blocks,
			"",
			`<sub>Written by ${model}.</sub>`,
		].join("\n"),
	);
}

async function writeDocstrings(github: GitHub, number: number, config: Config): Promise<string> {
	requireKey(config);
	const pr = await github.pullRequest(number);
	const files = reviewable(await github.changedFiles(number), config.ignored);
	const built = buildDiff(files);
	if (!built.diff) return noticeBody("unclear", "There are no reviewable changes to document.");
	const source = pullRequestSource(github, pr);
	const contents = new Map<string, string>();
	const shown: SourceFile[] = [];
	let budget = config.maxContextChars;
	for (const f of files) {
		if (f.status === "removed" || !f.patch) continue;
		const content = await source.read(f.filename);
		if (content === null) continue;
		contents.set(f.filename, content);
		if (content.length <= budget) {
			budget -= content.length;
			shown.push({ path: f.filename, content: maskSecrets(content) });
		}
	}
	const { value, model } = await generateStructured(
		{
			system: DOCSTRINGS_SYSTEM_PROMPT,
			prompt: buildDocstringsPrompt({
				title: pr.title,
				diff: maskSecrets(truncateDiff(built.diff, config.maxDiffChars)),
				files: shown,
			}),
			schema: DocstringsResult,
			maxTokens: 16000,
		},
		config.options,
	);
	const comments: ReviewComment[] = [];
	for (const item of value.docstrings.slice(0, 30)) {
		const original = contents.get(item.path)?.split("\n")[item.line - 1]?.replace(/\r$/, "");
		const doc = item.docstring.replace(/\r/g, "").replace(/\s+$/, "");
		if (original === undefined || !doc.trim() || !built.commentable.get(item.path)?.has(item.line)) continue;
		const suggestion = item.position === "below" ? `${original}\n${doc}` : `${doc}\n${original}`;
		const marks = fence(suggestion);
		comments.push({
			path: item.path,
			line: item.line,
			side: "RIGHT",
			body: `Docstring for \`${item.name}\`.\n\n${marks}suggestion\n${suggestion}\n${marks}\n\n${DOCSTRING_MARKER}`,
		});
	}
	if (comments.length === 0) {
		return noticeBody(
			"approved",
			"Every changed definition already has a docstring, or none sits on a line in the diff.",
		);
	}
	await postComments(
		github,
		number,
		pr.head.sha,
		`${icon("logo")} Docstrings for ${plural(comments.length, "changed definition")}. Use **Commit suggestion** on the ones you want, or add several to a batch.\n\n<sub>Written by ${model}.</sub>`,
		comments,
	);
	return "";
}

/**
 * Start the review again by re-running the workflow run that holds the review
 * job, so the required check itself gets the new verdict. A review run inside
 * the comment workflow would leave the required check untouched.
 */
async function rerunReview(
	github: GitHub,
	number: number,
	jobName: string,
	checkLabel: string,
): Promise<{ kind: IconName; text: string }> {
	const pr = await github.pullRequest(number);
	const short = pr.head.sha.slice(0, 7);
	try {
		for (const run of await github.workflowRuns(pr.head.sha)) {
			const jobs = await github.runJobs(run.id);
			if (!jobs.some((job) => job.name === jobName)) continue;
			if (run.status !== "completed") {
				return { kind: "reviewing", text: `The review of commit \`${short}\` is already running: ${run.html_url}` };
			}
			await github.rerunWorkflow(run.id);
			return {
				kind: "reviewing",
				text: `Reviewing commit \`${short}\` again. The walkthrough and the **${checkLabel}** check update when it finishes.`,
			};
		}
	} catch (error) {
		if (error instanceof GitHubError && (error.status === 403 || error.status === 404)) {
			return {
				kind: "failed",
				text: 'I could not restart the review. Add "actions: write" to the permissions of the chat workflow, or re-run the job from the Checks tab.',
			};
		}
		throw error;
	}
	return {
		kind: "failed",
		text: `No **${jobName}** run was found for commit \`${short}\`. Push a commit, or check that the review workflow is installed.`,
	};
}

// ---------------------------------------------------------------- fork mode

interface WorkflowRun {
	event: string;
	conclusion: string | null;
	head_sha: string;
	head_branch: string | null;
	run_attempt?: number;
	head_repository?: { full_name: string; owner: { login: string } } | null;
	pull_requests?: { number: number }[];
}

/** The open pull request whose head is the run's commit. Fork runs carry no pull request list, so search for it. */
async function findPullForRun(github: GitHub, run: WorkflowRun): Promise<PullRequest | null> {
	for (const { number } of run.pull_requests ?? []) {
		const pr = await github.pullRequest(number);
		if (pr.head.sha === run.head_sha) return pr;
	}
	const owner = run.head_repository?.owner.login;
	if (owner && run.head_branch) {
		const match = (await github.pullsByHead(owner, run.head_branch)).find((p) => p.head.sha === run.head_sha);
		if (match) return match;
	}
	return (await github.openPulls()).find((p) => p.head.sha === run.head_sha) ?? null;
}

// ---------------------------------------------------------------- entry

async function main(): Promise<void> {
	const eventName = process.env.GITHUB_EVENT_NAME ?? "";
	const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH ?? "", "utf8")) as Partial<CommentEvent> & {
		pull_request?: { number: number };
		workflow_run?: WorkflowRun;
	};
	const config = readConfig();
	const github = new GitHub(input("github-token", process.env.GITHUB_TOKEN ?? ""), process.env.GITHUB_REPOSITORY ?? "");

	if (eventName === "issue_comment" || eventName === "pull_request_review_comment") {
		if (!event.comment) fail("The comment event has no comment.");
		await chat(event as CommentEvent, eventName === "pull_request_review_comment", config, github);
		return;
	}

	if (eventName === "workflow_run") {
		const run = event.workflow_run;
		if (!run) fail("The workflow_run event has no run.");
		if (run.event !== "pull_request") {
			console.log(`::notice::Only runs for pull_request events are reviewed, not ${run.event}.`);
			return;
		}
		if (run.conclusion !== "success") {
			console.log(`::notice::The request run ended as ${run.conclusion}; there is nothing to review.`);
			return;
		}
		const pr = await findPullForRun(github, run);
		if (!pr) {
			console.log(
				`::notice::No open pull request has commit ${run.head_sha.slice(0, 7)} as its head; a newer commit gets its own review.`,
			);
			return;
		}
		const gate = await checkRunGate(github, config.checkName, run.head_sha);
		// A re-run of either workflow (/review re-runs the request) reviews again.
		const attempt = Math.max(run.run_attempt ?? 1, runAttempt());
		await guarded(gate, () => review(pr.number, config, github, { attempt, gate }));
		return;
	}

	const number = event.pull_request?.number;
	if (!number) {
		fail("This action runs on pull_request, workflow_run, issue_comment, and pull_request_review_comment events.");
	}
	const gate = jobGate();
	await guarded(gate, () => review(number, config, github, { attempt: runAttempt(), gate }));
}

/** Which attempt of this workflow run this is: 2 or more after "Re-run jobs" or /review. */
function runAttempt(): number {
	return Number(process.env.GITHUB_RUN_ATTEMPT ?? "1") || 1;
}

main().catch((error: unknown) => {
	fail(errorText(error));
});
