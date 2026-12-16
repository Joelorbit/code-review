/**
 * Review local changes from the command line, before they reach a pull request.
 *
 *   code-review                 committed and uncommitted work since the base branch
 *   code-review --staged        only what is staged, for a pre-commit hook
 *   code-review --base develop  compare against another branch
 *
 * Exit code 1 means blocking problems, so it works as a git hook or CI step.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { ignoredBy, splitGitDiff } from "./diff.js";
import { buildDiff, gatherContext, reviewable, type Source } from "./gather.js";
import { DEFAULT_MODEL, generateReview, type Provider, ReviewError } from "./providers.js";
import { COLOR, PLAIN, textReport } from "./report.js";
import { verdict } from "./review.js";

const HELP = `Review your local changes with Gemini (free) or Claude before you open a pull request.

Usage: code-review [options]

Options:
  --base <ref>        Branch to compare with. Default: the remote's default branch, main, or master.
  --staged            Review only staged changes (for a pre-commit hook).
  --provider <name>   gemini or anthropic. Default: whichever key is set, Gemini first.
  --model <id>        Model ID. Default: newest Gemini Flash, or claude-opus-5-5.
  --effort <level>    Anthropic only: low, medium, high, xhigh, or max. Default: high.
  --ignore <globs>    Comma-separated paths to skip, such as "docs/**,*.snap".
  --guidelines <list> Comma-separated rule files. Default: .github/code-review.md,CLAUDE.md,AGENTS.md,CONTRIBUTING.md
  --json              Print the review as JSON.
  --no-fail           Exit 0 even when there are blockers.
  -h, --help          Show this help.

Keys: set GEMINI_API_KEY (free at https://aistudio.google.com/apikey) or ANTHROPIC_API_KEY.
Exit codes: 0 no blockers, 1 blockers found, 2 the review could not run.`;

function git(args: string[]): string {
	return execFileSync("git", args, {
		encoding: "utf8",
		maxBuffer: 256 * 1024 * 1024,
		stdio: ["ignore", "pipe", "pipe"],
	});
}

function tryGit(args: string[]): string | null {
	try {
		return git(args).trim();
	} catch {
		return null;
	}
}

/** A diff that adds each untracked file, so brand-new work is reviewed too. */
function untrackedDiff(): string {
	const paths = git(["ls-files", "--others", "--exclude-standard", "-z"]).split("\0").filter(Boolean);
	return paths
		.map((path) => {
			try {
				return git(["diff", "--no-color", "--no-ext-diff", "--no-index", "--", "/dev/null", path]);
			} catch (error) {
				// --no-index exits 1 when the files differ, which is always here.
				return String((error as { stdout?: string }).stdout ?? "");
			}
		})
		.join("\n");
}

function defaultBase(): string {
	const remoteHead = tryGit(["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
	if (remoteHead) return remoteHead;
	for (const ref of ["origin/main", "origin/master", "main", "master"]) {
		if (tryGit(["rev-parse", "--verify", "--quiet", ref])) return ref;
	}
	throw new ReviewError("Could not find a base branch. Pass one with --base.");
}

function stop(message: string): never {
	console.error(`code-review: ${message}`);
	process.exit(2);
}

async function run(): Promise<number> {
	const { values } = parseArgs({
		options: {
			base: { type: "string" },
			staged: { type: "boolean", default: false },
			provider: { type: "string" },
			model: { type: "string" },
			effort: { type: "string", default: "high" },
			ignore: { type: "string", default: "" },
			guidelines: { type: "string", default: ".github/code-review.md,CLAUDE.md,AGENTS.md,CONTRIBUTING.md" },
			json: { type: "boolean", default: false },
			"no-fail": { type: "boolean", default: false },
			help: { type: "boolean", short: "h", default: false },
		},
	});
	if (values.help) {
		console.log(HELP);
		return 0;
	}

	const provider = (values.provider ??
		(process.env.GEMINI_API_KEY ? "gemini" : process.env.ANTHROPIC_API_KEY ? "anthropic" : "gemini")) as Provider;
	if (provider !== "gemini" && provider !== "anthropic") stop("--provider must be gemini or anthropic.");
	const apiKey = provider === "gemini" ? process.env.GEMINI_API_KEY : process.env.ANTHROPIC_API_KEY;
	if (!apiKey) {
		stop(
			provider === "gemini"
				? "Set GEMINI_API_KEY. Get a free key at https://aistudio.google.com/apikey"
				: "Set ANTHROPIC_API_KEY.",
		);
	}
	const effort = values.effort as "low" | "medium" | "high" | "xhigh" | "max";
	if (!["low", "medium", "high", "xhigh", "max"].includes(effort))
		stop("--effort must be low, medium, high, xhigh, or max.");

	const root = tryGit(["rev-parse", "--show-toplevel"]);
	if (!root) stop("Run this inside a git repository.");
	process.chdir(root);

	const diffArgs = ["diff", "--no-color", "--no-ext-diff", "-M"];
	let title: string;
	let description = "";
	if (values.staged) {
		diffArgs.push("--cached");
		title = "Staged changes";
	} else {
		const base = values.base ?? defaultBase();
		const mergeBase = tryGit(["merge-base", base, "HEAD"]);
		if (!mergeBase) stop(`Could not compare with ${base}. Check the branch name, or fetch it first.`);
		// Against the working tree: committed and uncommitted changes together.
		diffArgs.push(mergeBase);
		const branch = tryGit(["rev-parse", "--abbrev-ref", "HEAD"]) ?? "HEAD";
		title = `Changes on ${branch} compared with ${base}`;
		description = tryGit(["log", "--format=- %s%n%b", `${mergeBase}..HEAD`]) ?? "";
	}

	const raw = values.staged ? git(diffArgs) : `${git(diffArgs)}\n${untrackedDiff()}`;
	const files = reviewable(splitGitDiff(raw), ignoredBy(values.ignore ?? ""));
	if (files.length === 0) {
		console.error("Nothing to review.");
		return 0;
	}
	const { diff } = buildDiff(files);
	if (diff.length > 300_000)
		stop(`The diff is ${diff.length} characters, over the 300000 limit. Review a smaller part.`);

	const staged = values.staged;
	const source: Source = {
		read: async (path) => {
			try {
				return staged ? git(["show", `:${path}`]) : readFileSync(path, "utf8");
			} catch {
				return null;
			}
		},
		tree: async () => git(["ls-files"]).split("\n").filter(Boolean),
		readGuideline: async (path) => {
			try {
				return readFileSync(path, "utf8");
			} catch {
				return null;
			}
		},
	};

	// Progress goes to stderr so stdout carries only the review.
	console.log = (...args: unknown[]) => console.error(...args);
	console.error(`Reviewing ${files.length} file${files.length === 1 ? "" : "s"} with ${provider}…`);
	const context = await gatherContext(source, files, {
		maxContextChars: 200_000,
		guidelinePaths: (values.guidelines ?? "")
			.split(",")
			.map((p) => p.trim())
			.filter(Boolean),
	});
	const { value: result, model } = await generateReview(
		{
			title,
			description,
			author: tryGit(["config", "user.name"]) ?? "you",
			diff,
			previous: [],
			issues: [],
			...context,
		},
		{ provider, apiKey, model: values.model ?? DEFAULT_MODEL[provider], effort },
	);
	const decision = verdict(result);

	if (values.json) {
		process.stdout.write(`${JSON.stringify({ verdict: decision, model, ...result }, null, 2)}\n`);
	} else {
		const color = process.stdout.isTTY && !process.env.NO_COLOR;
		process.stdout.write(`\n${textReport(result, decision, model, color ? COLOR : PLAIN)}\n`);
	}
	return decision === "REQUEST_CHANGES" && !values["no-fail"] ? 1 : 0;
}

run()
	.then((code) => process.exit(code))
	.catch((error: unknown) => {
		if (error instanceof ReviewError) stop(error.message);
		stop(error instanceof Error ? error.message : String(error));
	});
