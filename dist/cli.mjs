#!/usr/bin/env node
import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);
import {
  COLOR,
  DEFAULT_CONTEXT_CHARS,
  DEFAULT_EFFORT,
  DEFAULT_MODEL,
  EFFORTS,
  PLAIN,
  PROVIDERS,
  PROVIDER_INFO,
  ReviewError,
  VERSION,
  buildDiff,
  builtInChecks,
  gatherContext,
  generateReview,
  ignoredBy,
  isSecretFile,
  isSkippedFile,
  maskSecrets,
  mergeChecks,
  ollamaBase,
  reviewable,
  splitGitDiff,
  textReport,
  verdict
} from "./chunks/chunk-OPT4FFMW.mjs";
import "./chunks/chunk-AEMU7U56.mjs";
import "./chunks/chunk-STAD5K65.mjs";

// src/cli.ts
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
var DETECT = [
  "gemini",
  "groq",
  "openrouter",
  "openai",
  "anthropic",
  "deepseek",
  "mistral",
  "xai",
  "cerebras"
];
function keyLines() {
  return PROVIDERS.filter((p) => PROVIDER_INFO[p].keyRequired).map((p) => {
    const info = PROVIDER_INFO[p];
    const note = info.free ? `free: ${info.free}` : "paid";
    return `  ${info.keyEnv.padEnd(20)}${info.label}, ${note}. ${info.keyUrl}`;
  }).join("\n");
}
var HELP = `Review your local changes with AI before you open a pull request.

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
function git(args) {
  return execFileSync("git", ["-c", "core.quotePath=false", ...args], {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"]
  });
}
function tryGit(args) {
  try {
    return git(args).trim();
  } catch {
    return null;
  }
}
var MAX_UNTRACKED = 100;
function untrackedDiff(ignored) {
  let paths = git(["ls-files", "--others", "--exclude-standard", "-z"]).split("\0").filter((p) => p && !isSkippedFile(p) && !ignored(p));
  for (const path of paths.filter(isSecretFile)) {
    console.error(
      `Skipped ${path}: it looks like a secrets file and is not in .gitignore. Add it there so it is never committed.`
    );
  }
  paths = paths.filter((p) => !isSecretFile(p));
  if (paths.length > MAX_UNTRACKED) {
    console.error(
      `Reviewing only the first ${MAX_UNTRACKED} of ${paths.length} untracked files. Add the rest to .gitignore or commit them.`
    );
  }
  return paths.slice(0, MAX_UNTRACKED).map((path) => {
    try {
      return git(["diff", "--no-color", "--no-ext-diff", "--no-index", "--", "/dev/null", path]);
    } catch (error) {
      return String(error.stdout ?? "");
    }
  }).join("\n");
}
function defaultBase() {
  const remoteHead = tryGit(["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
  if (remoteHead) return remoteHead;
  for (const ref of ["origin/main", "origin/master", "main", "master"]) {
    if (tryGit(["rev-parse", "--verify", "--quiet", ref])) return ref;
  }
  throw new ReviewError("Could not find a base branch. Pass one with --base.");
}
async function ollamaRunning() {
  try {
    const response = await fetch(`${ollamaBase()}/models`, { signal: AbortSignal.timeout(1500) });
    return response.ok;
  } catch {
    return false;
  }
}
function stop(message) {
  console.error(`code-review: ${message}`);
  process.exit(2);
}
async function run() {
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
      version: { type: "boolean", short: "v", default: false }
    }
  });
  if (values.help) {
    console.log(HELP);
    return 0;
  }
  if (values.version) {
    console.log(VERSION);
    return 0;
  }
  const provider = values.provider ?? DETECT.find((p) => process.env[PROVIDER_INFO[p].keyEnv]) ?? (await ollamaRunning() ? "ollama" : void 0) ?? stop(
    `Set an API key, or start Ollama for free local reviews. Gemini and Groq have free keys:
${keyLines()}
Run code-review --help for more.`
  );
  if (!PROVIDERS.includes(provider)) stop(`--provider must be one of ${PROVIDERS.join(", ")}.`);
  const info = PROVIDER_INFO[provider];
  const apiKey = process.env[info.keyEnv] ?? "";
  if (!apiKey && info.keyRequired) stop(`Set ${info.keyEnv}. Create a key at ${info.keyUrl}`);
  const baseUrl = values["base-url"] ?? (provider === "openai-compatible" ? process.env.OPENAI_COMPATIBLE_BASE_URL : void 0);
  const effort = values.effort ?? DEFAULT_EFFORT[provider];
  if (!EFFORTS.includes(effort)) stop(`--effort must be one of ${EFFORTS.join(", ")}.`);
  const root = tryGit(["rev-parse", "--show-toplevel"]);
  if (!root) stop("Run this inside a git repository.");
  process.chdir(root);
  const diffArgs = ["diff", "--no-color", "--no-ext-diff", "-M"];
  let title;
  let description = "";
  if (values.staged) {
    diffArgs.push("--cached");
    title = "Staged changes";
  } else {
    const base = values.base ?? defaultBase();
    const mergeBase = tryGit(["merge-base", base, "HEAD"]);
    if (!mergeBase) stop(`Could not compare with ${base}. Check the branch name, or fetch it first.`);
    diffArgs.push(mergeBase);
    const branch = tryGit(["rev-parse", "--abbrev-ref", "HEAD"]) ?? "HEAD";
    title = `Changes on ${branch} compared with ${base}`;
    description = tryGit(["log", "--format=- %s%n%b", `${mergeBase}..HEAD`]) ?? "";
  }
  const ignored = ignoredBy(values.ignore ?? "");
  const raw = values.staged ? git(diffArgs) : `${git(diffArgs)}
${untrackedDiff(ignored)}`;
  const all = reviewable(splitGitDiff(raw), ignored);
  const secrets = all.filter((f) => isSecretFile(f.filename) && f.status !== "removed");
  for (const f of secrets) {
    console.error(
      `Skipped ${f.filename}: it looks like a secrets file. Make sure it is meant to be in git; if not, run git rm --cached ${f.filename} and add it to .gitignore.`
    );
  }
  const files = all.filter((f) => !isSecretFile(f.filename));
  if (files.length === 0) {
    console.error("Nothing to review.");
    return 0;
  }
  const diff = maskSecrets(buildDiff(files).diff);
  if (diff.length > 3e5)
    stop(`The diff is ${diff.length} characters, over the 300000 limit. Review a smaller part.`);
  const staged = values.staged;
  const source = {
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
    }
  };
  console.log = (...args) => console.error(...args);
  console.error(`Reviewing ${files.length} file${files.length === 1 ? "" : "s"} with ${info.label}\u2026`);
  const context = await gatherContext(source, files, {
    maxContextChars: DEFAULT_CONTEXT_CHARS[provider],
    guidelinePaths: (values.guidelines ?? "").split(",").map((p) => p.trim()).filter(Boolean)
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
      related: context.related.map((f) => ({ ...f, content: maskSecrets(f.content) }))
    },
    { provider, apiKey, model: values.model ?? DEFAULT_MODEL[provider], effort, baseUrl }
  );
  const findings = mergeChecks(reviewed.findings, builtInChecks(files)).map((f) => {
    const { id: _id, ...rest } = f;
    return rest;
  });
  const result = { ...reviewed, findings };
  const decision = verdict(result);
  if (values.json) {
    process.stdout.write(`${JSON.stringify({ verdict: decision, model, ...result }, null, 2)}
`);
  } else {
    const color = process.stdout.isTTY && !process.env.NO_COLOR;
    process.stdout.write(`
${textReport(result, decision, model, color ? COLOR : PLAIN)}
`);
  }
  return decision === "REQUEST_CHANGES" && !values["no-fail"] ? 1 : 0;
}
run().then((code) => process.exit(code)).catch((error) => {
  if (error instanceof ReviewError) stop(error.message);
  stop(error instanceof Error ? error.message : String(error));
});
