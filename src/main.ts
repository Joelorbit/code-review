import { appendFileSync, readFileSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import { commentableLines, isSkippedFile, numberPatch } from "./diff.js";
import { GitHub, GitHubError } from "./github.js";
import { placeFindings, reviewBody } from "./report.js";
import { type ReviewInput, type ReviewOptions, ReviewRefusedError, runReview, verdict } from "./review.js";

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

async function main(): Promise<void> {
	const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH ?? "", "utf8")) as {
		pull_request?: { number: number };
	};
	const number = event.pull_request?.number;
	if (!number) fail("This action runs on pull_request events only.");

	const effort = input("effort", "high");
	if (!(EFFORTS as readonly string[]).includes(effort)) fail(`effort must be one of ${EFFORTS.join(", ")}.`);
	const options: ReviewOptions = {
		model: input("model", "claude-opus-5-5"),
		effort: effort as ReviewOptions["effort"],
	};
	const maxDiffChars = Number(input("max-diff-chars", "300000"));
	const maxFileChars = Number(input("max-context-chars", "200000"));
	const guidelinePaths = input("guidelines", "CLAUDE.md,AGENTS.md,CONTRIBUTING.md")
		.split(",")
		.map((p) => p.trim())
		.filter(Boolean);

	const apiKey = input("anthropic-api-key");
	if (!apiKey) fail("Set the anthropic-api-key input (store the key as a repository secret).");
	const github = new GitHub(input("github-token", process.env.GITHUB_TOKEN ?? ""), process.env.GITHUB_REPOSITORY ?? "");

	const pr = await github.pullRequest(number);
	// Fail closed: a draft never passes, and marking it ready runs the review.
	if (pr.draft) fail("Draft pull requests are not reviewed. Mark it ready for review.");
	const headRepo = pr.head.repo?.full_name ?? github.repo;

	const files = (await github.changedFiles(number)).filter((f) => !isSkippedFile(f.filename));
	const commentable = new Map<string, Set<number>>();
	const diffParts: string[] = [];
	for (const f of files) {
		const header = `diff --git a/${f.filename} b/${f.filename} (${f.status}, +${f.additions} -${f.deletions})`;
		if (!f.patch) {
			diffParts.push(`${header}\n(binary or too large for GitHub to show)`);
			continue;
		}
		commentable.set(f.filename, commentableLines(f.patch));
		diffParts.push(`${header}\n${numberPatch(f.patch)}`);
	}
	const diff = diffParts.join("\n\n");
	if (diff.length === 0) {
		await github.createReview(
			number,
			pr.head.sha,
			"APPROVE",
			"No reviewable changes (only lock files, build output, or binaries).",
			[],
		);
		setOutput("verdict", "APPROVE");
		return;
	}
	if (diff.length > maxDiffChars) {
		fail(`The diff is ${diff.length} characters, over the ${maxDiffChars} limit. Split it into smaller pull requests.`);
	}

	// Full text of changed files gives the reviewer context outside the hunks.
	let budget = maxFileChars;
	const fullFiles: ReviewInput["files"] = [];
	for (const f of files) {
		if (f.status === "removed" || !f.patch) continue;
		const content = await github.fileAt(f.filename, pr.head.sha, headRepo);
		if (content === null || content.length > budget) continue;
		budget -= content.length;
		fullFiles.push({ path: f.filename, content });
	}

	const guidelines: ReviewInput["guidelines"] = [];
	for (const path of guidelinePaths) {
		// Read from the base branch so a pull request cannot rewrite its own rules.
		const content = await github.fileAt(path, pr.base.ref, pr.base.repo.full_name);
		if (content) guidelines.push({ path, content: content.slice(0, 60000) });
	}

	const client = new Anthropic({ apiKey });
	let result: Awaited<ReturnType<typeof runReview>>;
	try {
		result = await runReview(
			client,
			{
				title: pr.title,
				description: pr.body ?? "",
				author: pr.user.login,
				diff,
				files: fullFiles,
				guidelines,
			},
			options,
		);
	} catch (error) {
		if (error instanceof ReviewRefusedError) fail(`${error.message} A person must review this pull request.`);
		if (error instanceof Anthropic.AuthenticationError) fail("The Anthropic API key was rejected.");
		if (error instanceof Anthropic.RateLimitError) fail("Anthropic rate limit reached. Re-run the job later.");
		if (error instanceof Anthropic.APIError) fail(`Anthropic API error ${error.status}: ${error.message}`);
		throw error;
	}

	const decision = verdict(result);
	const { inline, general } = placeFindings(result.findings, commentable);
	const body = reviewBody(result, decision, general, options.model);
	try {
		await github.createReview(number, pr.head.sha, decision, body, inline);
	} catch (error) {
		// Approving needs "Allow GitHub Actions to create and approve pull requests",
		// and nobody can approve their own pull request. The check result still counts.
		if (!(error instanceof GitHubError) || error.status !== 422) throw error;
		console.log(`::warning::Could not submit a ${decision} review (${error.message}). Posting it as a comment.`);
		await github.createReview(number, pr.head.sha, "COMMENT", body, inline);
	}

	setOutput("verdict", decision);
	console.log(body);
	if (decision === "REQUEST_CHANGES") fail("Blocking problems found. See the review on the pull request.");
}

main().catch((error: unknown) => {
	fail(error instanceof Error ? error.message : String(error));
});
