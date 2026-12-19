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
import { builtInChecks, maskSecrets, mergeChecks } from "./checks.js";
import { ignoredBy, isSecretFile, isSkippedFile, splitGitDiff } from "./diff.js";
import { buildDiff, gatherContext, reviewable, type Source } from "./gather.js";
import {
	DEFAULT_CONTEXT_CHARS,
	DEFAULT_EFFORT,
	DEFAULT_MODEL,
	EFFORTS,
	type Effort,
	generateReview,
	ollamaBase,
	PROVIDER_INFO,
	PROVIDERS,
	type Provider,
	ReviewError,
} from "./providers.js";
import { COLOR, PLAIN, textReport } from "./report.js";
import { verdict } from "./review.js";
import { VERSION } from "./version.js";

/** Providers tried when --provider is not given: the first whose key is set. Free ones first. */
const DETECT: Provider[] = [
	"gemini",
	"groq",
	"openrouter",
	"openai",
	"anthropic",
	"deepseek",
	"mistral",
	"xai",
	"cerebras",
];

function keyLines(): string {
	return PROVIDERS.filter((p) => PROVIDER_INFO[p].keyRequired)
		.map((p) => {
			const info = PROVIDER_INFO[p];
			const note = info.free ? `free: ${info.free}` : "paid";
			return `  ${info.keyEnv.padEnd(20)}${info.label}, ${note}. ${info.keyUrl}`;
		})
		.join("\n");
}

const HELP = `Review your local changes with AI before you open a pull request.

Usage: code-review [options]

Options:
  --base <ref>        Branch to compare with. Default: the remote's default branch, main, or master.
  --staged            Review only staged changes (for a pre-commit hook).
  --provider <name>   ${PROVIDERS.join(", ")}.
                      Default: the first provider whose key is set, else a local Ollama.
  --model <id>        Model ID. Default: picked for the provider (see the README).
  --base-url <url>    OpenAI-style API to use, for openai-compatible, a proxy, or a remote Ollama.
  --effort <level>    low, medium, high, xhigh, or max, for models that think. Default: per provider.
  --ignore <globs>    Comma-separated paths to skip, such as "docs/**,*.snap".
  --guidelines <list> Comma-separated rule files. Default: .github/code-review.md,CLAUDE.md,AGENTS.md,CONTRIBUTING.md
  --json              Print the review as JSON.
  --no-fail           Exit 0 even when there are blockers.
  -v, --version       Print the version.
  -h, --help          Show this help.

Keys: set one of
${keyLines()}
  Ollama needs no key: it runs on your machine (https://ollama.com). OLLAMA_HOST picks another host.
  openai-compatible takes --base-url, and OPENAI_COMPATIBLE_API_KEY when the server needs a key.

Files that look like secrets (.env, *.pem, *.key, id_rsa, ...) are never sent, and known key formats are masked.
Exit codes: 0 no blockers, 1 blockers found, 2 the review could not run.`;

function git(args: string[]): string {
	// quotePath=false: paths with non-ASCII letters come out as they are, not quoted.
	return execFileSync("git", ["-c", "core.quotePath=false", ...args], {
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

/** Most untracked files to include; more usually means a missing .gitignore entry. */
const MAX_UNTRACKED = 100;

/** A diff that adds each untracked file, so brand-new work is reviewed too. Secrets and junk are left out. */
function untrackedDiff(ignored: (path: string) => boolean): string {
	let paths = git(["ls-files", "--others", "--exclude-standard", "-z"])
		.split("\0")
		.filter((p) => p && !isSkippedFile(p) && !ignored(p));
	for (const path of paths.filter(isSecretFile)) {
		console.error(
			`Skipped ${path}: it looks like a secrets file and is not in .gitignore. Add it there so it is never committed.`,
		);
	}
	paths = paths.filter((p) => !isSecretFile(p));
	if (paths.length > MAX_UNTRACKED) {
		console.error(
			`Reviewing only the first ${MAX_UNTRACKED} of ${paths.length} untracked files. Add the rest to .gitignore or commit them.`,
		);
	}
	return paths
		.slice(0, MAX_UNTRACKED)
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

/** Whether an Ollama server answers, for free local reviews without a key. */
async function ollamaRunning(): Promise<boolean> {
	try {
		const response = await fetch(`${ollamaBase()}/models`, { signal: AbortSignal.timeout(1500) });
		return response.ok;
	} catch {
		return false;
	}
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
			"base-url": { type: "string" },
			effort: { type: "string" },
			ignore: { type: "string", default: "" },
			guidelines: { type: "string", default: ".github/code-review.md,CLAUDE.md,AGENTS.md,CONTRIBUTING.md" },
			json: { type: "boolean", default: false },
			"no-fail": { type: "boolean", default: false },
			help: { type: "boolean", short: "h", default: false },
			version: { type: "boolean", short: "v", default: false },
		},
	});
	if (values.help) {
		console.log(HELP);
		return 0;
	}
	if (values.version) {
		console.log(VERSION);
		return 0;
	}

	const provider = (values.provider ??
		DETECT.find((p) => process.env[PROVIDER_INFO[p].keyEnv]) ??
		((await ollamaRunning()) ? "ollama" : undefined) ??
		stop(
			`Set an API key, or start Ollama for free local reviews. Gemini and Groq have free keys:\n${keyLines()}\nRun code-review --help for more.`,
		)) as Provider;
	if (!PROVIDERS.includes(provider)) stop(`--provider must be one of ${PROVIDERS.join(", ")}.`);
	const info = PROVIDER_INFO[provider];
	const apiKey = process.env[info.keyEnv] ?? "";
	if (!apiKey && info.keyRequired) stop(`Set ${info.keyEnv}. Create a key at ${info.keyUrl}`);
	const baseUrl =
		values["base-url"] ?? (provider === "openai-compatible" ? process.env.OPENAI_COMPATIBLE_BASE_URL : undefined);
	const effort = (values.effort ?? DEFAULT_EFFORT[provider]) as Effort;
	if (!EFFORTS.includes(effort)) stop(`--effort must be one of ${EFFORTS.join(", ")}.`);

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

	const ignored = ignoredBy(values.ignore ?? "");
	const raw = values.staged ? git(diffArgs) : `${git(diffArgs)}\n${untrackedDiff(ignored)}`;
	const all = reviewable(splitGitDiff(raw), ignored);
	// Never send what looks like a secret. A tracked one deserves a warning of its own.
	const secrets = all.filter((f) => isSecretFile(f.filename) && f.status !== "removed");
	for (const f of secrets) {
		console.error(
			`Skipped ${f.filename}: it looks like a secrets file. Make sure it is meant to be in git; if not, run git rm --cached ${f.filename} and add it to .gitignore.`,
		);
	}
	const files = all.filter((f) => !isSecretFile(f.filename));
	if (files.length === 0) {
		console.error("Nothing to review.");
		return 0;
	}
	const diff = maskSecrets(buildDiff(files).diff);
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
	console.error(`Reviewing ${files.length} file${files.length === 1 ? "" : "s"} with ${info.label}…`);
	const context = await gatherContext(source, files, {
		maxContextChars: DEFAULT_CONTEXT_CHARS[provider],
		guidelinePaths: (values.guidelines ?? "")
			.split(",")
			.map((p) => p.trim())
			.filter(Boolean),
	});
	const { value: reviewed, model } = await generateReview(
		{
			title,
			description,
			author: tryGit(["config", "user.name"]) ?? "you",
			diff,
			previous: [],
			issues: [],
			learnings: [],
			...context,
			files: context.files.map((f) => ({ ...f, content: maskSecrets(f.content) })),
			related: context.related.map((f) => ({ ...f, content: maskSecrets(f.content) })),
		},
		{ provider, apiKey, model: values.model ?? DEFAULT_MODEL[provider], effort, baseUrl },
	);
	// Built-in checks run here too; their ids only matter on GitHub.
	const findings = mergeChecks(reviewed.findings, builtInChecks(files)).map((f) => {
		const { id: _id, ...rest } = f as typeof f & { id?: string };
		return rest;
	});
	const result = { ...reviewed, findings };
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
