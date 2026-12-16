import { appendFileSync, readFileSync } from "node:fs";
import { linkedIssues, parseCommand } from "./context.js";
import { ignoredBy } from "./diff.js";
import { buildDiff, type Gathered, gatherContext, readGuidelines, reviewable, type Source } from "./gather.js";
import { GitHub, GitHubError, type IssueComment, type PullRequest } from "./github.js";
import {
	API_KEY_ENV,
	DEFAULT_CONTEXT_CHARS,
	DEFAULT_EFFORT,
	DEFAULT_MODEL,
	EFFORTS,
	type Effort,
	generateAnswer,
	generateReview,
	PROVIDERS,
	type Provider,
	type ProviderOptions,
	ReviewError,
} from "./providers.js";
import {
	chatBody,
	helpBody,
	placeFindings,
	type ReviewState,
	readState,
	reviewBody,
	type Verdict,
	WALKTHROUGH_MARKER,
	walkthroughBody,
} from "./report.js";
import { type LinkedIssue, verdict } from "./review.js";

/** Read an action input the way GitHub passes it: INPUT_<NAME>. */
function input(name: string, fallback = ""): string {
	const value = process.env[`INPUT_${name.toUpperCase().replace(/ /g, "_")}`]?.trim();
	return value ? value : fallback;
}

function setOutput(name: string, value: string): void {
	const file = process.env.GITHUB_OUTPUT;
	if (file) appendFileSync(file, `${name}=${value}\n`);
}

function fail(message: string): never {
	console.log(`::error::${message}`);
	process.exit(1);
}

/** People allowed to spend the API quota with /ask. */
const TRUSTED = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

interface Config {
	options: ProviderOptions;
	maxDiffChars: number;
	maxContextChars: number;
	guidelinePaths: string[];
	reviewDrafts: boolean;
	botLogin: string;
	ignored: (path: string) => boolean;
	reviewJob: string;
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
	const apiKey = input("api-key");
	if (!apiKey) {
		fail(
			`The api-key input is empty. Store the key as the repository secret ${API_KEY_ENV[provider]} and pass it as api-key: \${{ secrets.${API_KEY_ENV[provider]} }}. Pull requests from forks never receive secrets, so they cannot be reviewed.`,
		);
	}
	return {
		options: { provider, apiKey, model: input("model", DEFAULT_MODEL[provider]), effort },
		maxDiffChars: count("max-diff-chars", 300_000),
		maxContextChars: count("max-context-chars", DEFAULT_CONTEXT_CHARS[provider]),
		guidelinePaths: input("guidelines", ".github/code-review.md,CLAUDE.md,AGENTS.md,CONTRIBUTING.md")
			.split(",")
			.map((p) => p.trim())
			.filter(Boolean),
		reviewDrafts: input("review-drafts", "true") !== "false",
		botLogin: input("bot-login", "github-actions[bot]"),
		ignored: ignoredBy(input("ignore")),
		reviewJob: input("review-job", "ai-review"),
	};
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

// ---------------------------------------------------------------- review

async function review(number: number, config: Config, github: GitHub): Promise<void> {
	const pr = await github.pullRequest(number);
	if (pr.draft && !config.reviewDrafts) {
		console.log("::notice::Draft pull requests are not reviewed. Mark it ready for review.");
		return;
	}
	const sha = pr.head.sha;

	const walkthrough = findWalkthrough(await github.issueComments(number), config.botLogin);
	const state = readState(walkthrough?.body);
	// Marking a draft ready, or reopening, fires again for a commit that was already
	// reviewed. Reuse that verdict; a manual re-run (attempt 2+) always reviews again.
	if (state?.sha === sha && (process.env.GITHUB_RUN_ATTEMPT ?? "1") === "1") {
		console.log(`Commit ${sha.slice(0, 7)} was already reviewed: ${state.verdict}.`);
		finish(state.verdict);
		return;
	}

	const files = reviewable(await github.changedFiles(number), config.ignored);
	const { diff, commentable } = buildDiff(files);
	if (diff.length === 0) {
		console.log("::notice::No reviewable changes (only lock files, build output, binaries, or ignored paths).");
		return;
	}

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
		await writeWalkthrough(
			[
				WALKTHROUGH_MARKER,
				"## 📝 Walkthrough",
				"",
				`⚠️ This change is too large to review: the diff is ${diff.length} characters, over the ${config.maxDiffChars} limit.`,
				"",
				"Largest files:",
				...largest,
				"",
				'Split the pull request, or skip generated files with the `ignore` input (for example `ignore: "generated/**,*.snap"`).',
				saved,
			].join("\n"),
		);
		fail(`The diff is ${diff.length} characters, over the ${config.maxDiffChars} limit. Split the pull request.`);
	}
	await writeWalkthrough(
		[WALKTHROUGH_MARKER, "## 📝 Walkthrough", "", `⏳ Reviewing commit \`${sha.slice(0, 7)}\`…`, saved].join("\n"),
	);
	// Later writes must edit the comment just created instead of adding another.
	const current = walkthrough ?? findWalkthrough(await github.issueComments(number), config.botLogin);
	const updateWalkthrough = async (body: string) => {
		if (current) await github.updateIssueComment(current.id, body);
		else await github.createIssueComment(number, body);
	};

	try {
		const context = await gatherPullRequest(github, pr, files, config);
		const { value: result, model } = await generateReview(
			{
				title: pr.title,
				description: pr.body ?? "",
				author: pr.user.login,
				diff,
				previous: state && state.sha !== sha ? state.findings : [],
				...context,
			},
			config.options,
		);

		const decision = verdict(result);
		const placed = placeFindings(result.findings, commentable);
		await postReview(github, number, sha, decision, reviewBody(result, decision, placed, model), placed.inline);
		const titles = new Map(context.issues.map((i) => [i.number, i.title]));
		await updateWalkthrough(walkthroughBody(result, decision, sha, model, titles));
		console.log(`Verdict: ${decision}. ${result.findings.length} findings.`);
		finish(decision);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		await updateWalkthrough(
			[
				WALKTHROUGH_MARKER,
				"## 📝 Walkthrough",
				"",
				`⚠️ The review of commit \`${sha.slice(0, 7)}\` failed: ${message}`,
				"",
				`Comment \`/review\` to try again, re-run the **${config.reviewJob}** job from the Checks tab, or push a new commit.`,
				saved,
			].join("\n"),
		).catch(() => undefined);
		if (error instanceof ReviewError) fail(`${message} The check stays red until a review succeeds.`);
		throw error;
	}
}

async function gatherPullRequest(
	github: GitHub,
	pr: PullRequest,
	files: Parameters<typeof gatherContext>[1],
	config: Config,
): Promise<Gathered & { issues: LinkedIssue[] }> {
	const gathered = await gatherContext(pullRequestSource(github, pr), files, config);
	const issues: LinkedIssue[] = [];
	for (const link of linkedIssues(`${pr.title}\n${pr.body ?? ""}`, github.repo, pr.number).slice(0, 3)) {
		const issue = await github.issue(link.number);
		if (!issue || issue.pull_request) continue;
		issues.push({
			number: issue.number,
			title: issue.title,
			body: (issue.body ?? "").slice(0, 8000),
			closes: link.closes,
		});
	}
	return { ...gathered, issues };
}

async function postReview(
	github: GitHub,
	number: number,
	sha: string,
	decision: Verdict,
	body: string,
	inline: Parameters<GitHub["createReview"]>[4],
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
	try {
		await github.createReview(number, sha, "COMMENT", body, inline);
	} catch (error) {
		if (!(error instanceof GitHubError) || error.status !== 422) throw error;
		// A line comment GitHub would not place: keep every finding in the body instead.
		const extra = inline.map((c) => `\n---\n\`${c.path}:${c.line}\`\n\n${c.body}`).join("\n");
		await github.createReview(number, sha, "COMMENT", `${body}\n${extra}`, []);
	}
}

function finish(decision: Verdict): void {
	setOutput("verdict", decision);
	if (decision === "REQUEST_CHANGES") fail("Blocking problems found. See the review on the pull request.");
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
		if (inline) await github.replyToInlineComment(number, comment.in_reply_to_id ?? comment.id, body);
		else await github.createIssueComment(number, body);
	};
	// A reaction shows the command was seen while the answer is written.
	await github.react(comment.id, inline, "eyes").catch(() => undefined);

	if (command.name === "help") {
		await reply(helpBody(config.reviewJob));
		return;
	}
	if (command.name === "review") {
		await reply(await rerunReview(github, number, config.reviewJob));
		return;
	}
	const question = command.question;
	if (!question) {
		await reply("Add a question after `/ask`, for example `/ask why is this a blocker?`");
		return;
	}

	const pr = await github.pullRequest(number);
	const files = reviewable(await github.changedFiles(number), config.ignored);
	let { diff } = buildDiff(files);
	if (diff.length > config.maxDiffChars) diff = `${diff.slice(0, config.maxDiffChars)}\n(diff truncated)`;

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

	try {
		const { value: answer, model } = await generateAnswer(
			{
				question,
				asker: comment.user.login,
				title: pr.title,
				description: pr.body ?? "",
				diff,
				guidelines: await readGuidelines(pullRequestSource(github, pr), config.guidelinePaths),
				previous: state?.findings ?? [],
				thread,
				location,
			},
			config.options,
		);
		const quoted = question
			.split("\n")
			.slice(0, 3)
			.map((line) => `> ${line}`)
			.join("\n");
		await reply(chatBody(`${quoted}\n\n${answer}`, model));
	} catch (error) {
		if (error instanceof ReviewError) {
			await reply(`⚠️ I could not answer: ${error.message}`);
			return;
		}
		throw error;
	}
}

/**
 * Start the review again by re-running the workflow run that holds the review
 * job, so the required check itself gets the new verdict. A review run inside
 * the comment workflow would leave the required check untouched.
 */
async function rerunReview(github: GitHub, number: number, jobName: string): Promise<string> {
	const pr = await github.pullRequest(number);
	const short = pr.head.sha.slice(0, 7);
	try {
		for (const run of await github.workflowRuns(pr.head.sha)) {
			const jobs = await github.runJobs(run.id);
			if (!jobs.some((job) => job.name === jobName)) continue;
			if (run.status !== "completed") {
				return `⏳ The review of commit \`${short}\` is already running: ${run.html_url}`;
			}
			await github.rerunWorkflow(run.id);
			return `🔁 Reviewing commit \`${short}\` again. The walkthrough and the **${jobName}** check update when it finishes.`;
		}
	} catch (error) {
		if (error instanceof GitHubError && (error.status === 403 || error.status === 404)) {
			return "⚠️ I could not restart the review. Add `actions: write` to the permissions of the chat workflow, or re-run the job from the Checks tab.";
		}
		throw error;
	}
	return `⚠️ No **${jobName}** run was found for commit \`${short}\`. Push a commit, or check that the review workflow is installed.`;
}

// ---------------------------------------------------------------- entry

async function main(): Promise<void> {
	const eventName = process.env.GITHUB_EVENT_NAME ?? "";
	const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH ?? "", "utf8")) as Partial<CommentEvent> & {
		pull_request?: { number: number };
	};
	const config = readConfig();
	const github = new GitHub(input("github-token", process.env.GITHUB_TOKEN ?? ""), process.env.GITHUB_REPOSITORY ?? "");

	if (eventName === "issue_comment" || eventName === "pull_request_review_comment") {
		if (!event.comment) fail("The comment event has no comment.");
		await chat(event as CommentEvent, eventName === "pull_request_review_comment", config, github);
		return;
	}
	const number = event.pull_request?.number;
	if (!number) fail("This action runs on pull_request, issue_comment, and pull_request_review_comment events.");
	await review(number, config, github);
}

main().catch((error: unknown) => {
	fail(error instanceof Error ? error.message : String(error));
});
