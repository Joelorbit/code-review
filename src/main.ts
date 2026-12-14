import { appendFileSync, readFileSync } from "node:fs";
import { aliasesFromTsconfig, askedQuestion, importedFiles, linkedIssues, listableTree } from "./context.js";
import { commentableLines, isSkippedFile, numberPatch } from "./diff.js";
import { type ChangedFile, GitHub, GitHubError, type IssueComment, type PullRequest } from "./github.js";
import {
	DEFAULT_MODEL,
	generateAnswer,
	generateReview,
	type Provider,
	type ProviderOptions,
	ReviewError,
} from "./providers.js";
import {
	chatBody,
	placeFindings,
	type ReviewState,
	readState,
	reviewBody,
	type Verdict,
	WALKTHROUGH_MARKER,
	walkthroughBody,
} from "./report.js";
import { type LinkedIssue, type SourceFile, verdict } from "./review.js";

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

const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
/** People allowed to spend the API quota with /ask. */
const TRUSTED = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

interface Config {
	options: ProviderOptions;
	maxDiffChars: number;
	maxContextChars: number;
	guidelinePaths: string[];
	reviewDrafts: boolean;
	botLogin: string;
}

function readConfig(): Config {
	const effort = input("effort", "high");
	if (!(EFFORTS as readonly string[]).includes(effort)) fail(`effort must be one of ${EFFORTS.join(", ")}.`);
	const provider = input("provider", "gemini");
	if (provider !== "gemini" && provider !== "anthropic") fail("provider must be gemini or anthropic.");
	const apiKey = input("api-key");
	if (!apiKey) fail("Set the api-key input from a repository secret (GEMINI_API_KEY or ANTHROPIC_API_KEY).");
	return {
		options: {
			provider: provider as Provider,
			apiKey,
			model: input("model", DEFAULT_MODEL[provider as Provider]),
			effort: effort as ProviderOptions["effort"],
		},
		maxDiffChars: Number(input("max-diff-chars", "300000")),
		maxContextChars: Number(input("max-context-chars", "200000")),
		guidelinePaths: input("guidelines", ".github/code-review.md,CLAUDE.md,AGENTS.md,CONTRIBUTING.md")
			.split(",")
			.map((p) => p.trim())
			.filter(Boolean),
		reviewDrafts: input("review-drafts", "true") !== "false",
		botLogin: input("bot-login", "github-actions[bot]"),
	};
}

function buildDiff(files: ChangedFile[]): { diff: string; commentable: Map<string, Set<number>> } {
	const commentable = new Map<string, Set<number>>();
	const parts: string[] = [];
	for (const f of files) {
		const header = `diff --git a/${f.filename} b/${f.filename} (${f.status}, +${f.additions} -${f.deletions})`;
		if (!f.patch) {
			parts.push(`${header}\n(binary or too large for GitHub to show)`);
			continue;
		}
		commentable.set(f.filename, commentableLines(f.patch));
		parts.push(`${header}\n${numberPatch(f.patch)}`);
	}
	return { diff: parts.join("\n\n"), commentable };
}

/** Rules are read from the base branch, so a pull request cannot rewrite its own rules. */
async function readGuidelines(github: GitHub, pr: PullRequest, paths: string[]): Promise<SourceFile[]> {
	const guidelines: SourceFile[] = [];
	for (const path of paths) {
		const content = await github.fileAt(path, pr.base.ref, pr.base.repo.full_name);
		if (content) guidelines.push({ path, content: content.slice(0, 60000) });
	}
	return guidelines;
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
	const headRepo = pr.head.repo?.full_name ?? github.repo;

	const walkthrough = findWalkthrough(await github.issueComments(number), config.botLogin);
	const state = readState(walkthrough?.body);
	// Marking a draft ready, or reopening, fires again for a commit that was already
	// reviewed. Reuse that verdict; a manual re-run (attempt 2+) always reviews again.
	if (state?.sha === sha && (process.env.GITHUB_RUN_ATTEMPT ?? "1") === "1") {
		console.log(`Commit ${sha.slice(0, 7)} was already reviewed: ${state.verdict}.`);
		finish(state.verdict);
		return;
	}

	const files = (await github.changedFiles(number)).filter((f) => !isSkippedFile(f.filename));
	const { diff, commentable } = buildDiff(files);
	if (diff.length === 0) {
		console.log("::notice::No reviewable changes (only lock files, build output, or binaries).");
		return;
	}
	if (diff.length > config.maxDiffChars) {
		fail(
			`The diff is ${diff.length} characters, over the ${config.maxDiffChars} limit. Split it into smaller pull requests.`,
		);
	}

	const saved = stateLine(state, walkthrough?.body);
	const writeWalkthrough = async (body: string) => {
		if (walkthrough) await github.updateIssueComment(walkthrough.id, body);
		else await github.createIssueComment(number, body);
	};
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
		const context = await gatherContext(github, pr, files, headRepo, config);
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
				"Re-run the **ai-review** job from the Checks tab, or push a new commit.",
				saved,
			].join("\n"),
		).catch(() => undefined);
		if (error instanceof ReviewError) fail(`${message} The check stays red until a review succeeds.`);
		throw error;
	}
}

async function gatherContext(
	github: GitHub,
	pr: PullRequest,
	files: ChangedFile[],
	headRepo: string,
	config: Config,
): Promise<{
	files: SourceFile[];
	related: SourceFile[];
	tree: string[];
	issues: LinkedIssue[];
	guidelines: SourceFile[];
}> {
	const sha = pr.head.sha;
	let paths: string[] = [];
	try {
		paths = await github.tree(sha, headRepo);
	} catch (error) {
		console.log(`::warning::Could not list repository files: ${error instanceof Error ? error.message : error}`);
	}
	const treeSet = new Set(paths);

	// Full text of changed files gives the reviewer context outside the hunks.
	let budget = config.maxContextChars;
	const full: SourceFile[] = [];
	for (const f of files) {
		if (f.status === "removed" || !f.patch) continue;
		const content = await github.fileAt(f.filename, sha, headRepo);
		if (content === null || content.length > budget) continue;
		budget -= content.length;
		full.push({ path: f.filename, content });
	}

	// Files the changed code imports, so calls into them can be checked.
	const related: SourceFile[] = [];
	if (treeSet.size > 0) {
		const aliases = treeSet.has("tsconfig.json")
			? aliasesFromTsconfig(await github.fileAt("tsconfig.json", sha, headRepo))
			: {};
		const changed = new Set(files.map((f) => f.filename));
		const wanted = new Set<string>();
		for (const f of full) for (const path of importedFiles(f.path, f.content, treeSet, aliases)) wanted.add(path);
		let relatedBudget = Math.min(budget, 120_000);
		for (const path of wanted) {
			if (related.length >= 20) break;
			if (changed.has(path) || isSkippedFile(path)) continue;
			const content = await github.fileAt(path, sha, headRepo);
			if (content === null || content.length > relatedBudget) continue;
			relatedBudget -= content.length;
			related.push({ path, content });
		}
	}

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

	return {
		files: full,
		related,
		tree: listableTree(paths),
		issues,
		guidelines: await readGuidelines(github, pr, config.guidelinePaths),
	};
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
	const question = askedQuestion(comment.body);
	if (question === null || comment.user.type === "Bot") return;
	const number = inline ? event.pull_request?.number : event.issue?.pull_request ? event.issue.number : undefined;
	if (!number) return;
	if (!TRUSTED.has(comment.author_association)) {
		console.log(`::notice::Ignoring /ask from ${comment.user.login}, who is not a collaborator.`);
		return;
	}

	const reply = async (body: string) => {
		if (inline) await github.replyToInlineComment(number, comment.in_reply_to_id ?? comment.id, body);
		else await github.createIssueComment(number, body);
	};
	if (!question) {
		await reply("Add a question after `/ask`, for example `/ask why is this a blocker?`");
		return;
	}

	const pr = await github.pullRequest(number);
	const files = (await github.changedFiles(number)).filter((f) => !isSkippedFile(f.filename));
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
				guidelines: await readGuidelines(github, pr, config.guidelinePaths),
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
