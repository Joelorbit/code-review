#!/usr/bin/env node
import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);
import {
  API_KEY_ENV,
  DEFAULT_CONTEXT_CHARS,
  DEFAULT_EFFORT,
  DEFAULT_MODEL,
  EFFORTS,
  PROVIDERS,
  ReviewError,
  WALKTHROUGH_MARKER,
  buildDiff,
  chatBody,
  gatherContext,
  generateAnswer,
  generateReview,
  helpBody,
  ignoredBy,
  linkedIssues,
  parseCommand,
  placeFindings,
  readGuidelines,
  readState,
  reviewBody,
  reviewable,
  verdict,
  walkthroughBody
} from "./chunks/chunk-NL5AV7LZ.mjs";
import "./chunks/chunk-AEMU7U56.mjs";
import "./chunks/chunk-STAD5K65.mjs";

// src/main.ts
import { appendFileSync, readFileSync } from "node:fs";

// src/github.ts
var API = process.env.GITHUB_API_URL ?? "https://api.github.com";
var MAX_BODY = 65536;
function fitBody(body, max = MAX_BODY) {
  if (body.length <= max) return body;
  const state = /\n<!-- code-review:state .*? -->$/s.exec(body)?.[0] ?? "";
  const note = "\n\n_(Cut to fit GitHub's comment size limit.)_";
  return body.slice(0, max - note.length - state.length) + note + state;
}
var GitHub = class {
  constructor(token, repo) {
    this.token = token;
    this.repo = repo;
  }
  token;
  repo;
  async send(path, init = {}) {
    const response = await fetch(`${API}${path}`, {
      ...init,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${this.token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        ...init.body ? { "Content-Type": "application/json" } : {},
        ...init.headers
      }
    });
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 500);
      throw new GitHubError(response.status, `${init.method ?? "GET"} ${path}: ${detail}`);
    }
    return response;
  }
  async request(path, init = {}) {
    const response = await this.send(path, init);
    return response.status === 204 ? void 0 : await response.json();
  }
  /** Every page of a list endpoint, up to maxPages pages of 100. */
  async paginate(path, maxPages = 30) {
    const items = [];
    const separator = path.includes("?") ? "&" : "?";
    for (let page = 1; page <= maxPages; page += 1) {
      const batch = await this.request(`${path}${separator}per_page=100&page=${page}`);
      items.push(...batch);
      if (batch.length < 100) break;
    }
    return items;
  }
  pullRequest(number) {
    return this.request(`/repos/${this.repo}/pulls/${number}`);
  }
  /** GitHub lists at most 3,000 files for a pull request. */
  changedFiles(number) {
    return this.paginate(`/repos/${this.repo}/pulls/${number}/files`);
  }
  /** File text at a commit, or null when it does not exist there. */
  async fileAt(path, ref, repo = this.repo) {
    try {
      const encoded = path.split("/").map(encodeURIComponent).join("/");
      const response = await this.send(`/repos/${repo}/contents/${encoded}?ref=${encodeURIComponent(ref)}`, {
        headers: { Accept: "application/vnd.github.raw+json" }
      });
      return await response.text();
    } catch (error) {
      if (error instanceof GitHubError && error.status === 404) return null;
      throw error;
    }
  }
  /** Every file path at a commit. */
  async tree(sha, repo = this.repo) {
    const result = await this.request(
      `/repos/${repo}/git/trees/${sha}?recursive=1`
    );
    return result.tree.filter((entry) => entry.type === "blob").map((entry) => entry.path);
  }
  /** An issue, or null when it does not exist or cannot be read. */
  async issue(number) {
    try {
      return await this.request(`/repos/${this.repo}/issues/${number}`);
    } catch (error) {
      if (error instanceof GitHubError && (error.status === 404 || error.status === 410)) return null;
      throw error;
    }
  }
  issueComments(number) {
    return this.paginate(`/repos/${this.repo}/issues/${number}/comments`, 10);
  }
  async createIssueComment(number, body) {
    await this.request(`/repos/${this.repo}/issues/${number}/comments`, {
      method: "POST",
      body: JSON.stringify({ body: fitBody(body) })
    });
  }
  async updateIssueComment(id, body) {
    await this.request(`/repos/${this.repo}/issues/comments/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ body: fitBody(body) })
    });
  }
  inlineComments(number) {
    return this.paginate(`/repos/${this.repo}/pulls/${number}/comments`, 10);
  }
  async replyToInlineComment(number, commentId, body) {
    await this.request(`/repos/${this.repo}/pulls/${number}/comments/${commentId}/replies`, {
      method: "POST",
      body: JSON.stringify({ body: fitBody(body) })
    });
  }
  /** Pull request workflow runs for a commit, newest first. */
  async workflowRuns(headSha) {
    const result = await this.request(
      `/repos/${this.repo}/actions/runs?head_sha=${encodeURIComponent(headSha)}&event=pull_request&per_page=50`
    );
    return result.workflow_runs;
  }
  /** Jobs of a workflow run's latest attempt. */
  async runJobs(runId) {
    const result = await this.request(
      `/repos/${this.repo}/actions/runs/${runId}/jobs?per_page=100`
    );
    return result.jobs;
  }
  async rerunWorkflow(runId) {
    await this.request(`/repos/${this.repo}/actions/runs/${runId}/rerun`, { method: "POST" });
  }
  /** Add an emoji reaction to a comment, as a quick "seen". */
  async react(commentId, inline, content) {
    const kind = inline ? "pulls" : "issues";
    await this.request(`/repos/${this.repo}/${kind}/comments/${commentId}/reactions`, {
      method: "POST",
      body: JSON.stringify({ content })
    });
  }
  async createReview(number, commitId, event, body, comments) {
    await this.request(`/repos/${this.repo}/pulls/${number}/reviews`, {
      method: "POST",
      body: JSON.stringify({
        commit_id: commitId,
        event,
        body: fitBody(body),
        comments: comments.map((c) => ({ ...c, body: fitBody(c.body) }))
      })
    });
  }
};
var GitHubError = class extends Error {
  constructor(status, message) {
    super(`GitHub API ${status}: ${message}`);
    this.status = status;
  }
  status;
};

// src/main.ts
function input(name, fallback = "") {
  const value = process.env[`INPUT_${name.toUpperCase().replace(/ /g, "_")}`]?.trim();
  return value ? value : fallback;
}
function setOutput(name, value) {
  const file = process.env.GITHUB_OUTPUT;
  if (file) appendFileSync(file, `${name}=${value}
`);
}
function fail(message) {
  console.log(`::error::${message}`);
  process.exit(1);
}
var TRUSTED = /* @__PURE__ */ new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
function count(name, fallback) {
  const raw = input(name);
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) fail(`${name} must be a positive whole number, not "${raw}".`);
  return value;
}
function readConfig() {
  const provider = input("provider", "gemini");
  if (!PROVIDERS.includes(provider)) fail(`provider must be one of ${PROVIDERS.join(", ")}.`);
  const effort = input("effort", DEFAULT_EFFORT[provider]);
  if (!EFFORTS.includes(effort)) fail(`effort must be one of ${EFFORTS.join(", ")}.`);
  const apiKey = input("api-key");
  if (!apiKey) {
    fail(
      `The api-key input is empty. Store the key as the repository secret ${API_KEY_ENV[provider]} and pass it as api-key: \${{ secrets.${API_KEY_ENV[provider]} }}. Pull requests from forks never receive secrets, so they cannot be reviewed.`
    );
  }
  return {
    options: { provider, apiKey, model: input("model", DEFAULT_MODEL[provider]), effort },
    maxDiffChars: count("max-diff-chars", 3e5),
    maxContextChars: count("max-context-chars", DEFAULT_CONTEXT_CHARS[provider]),
    guidelinePaths: input("guidelines", ".github/code-review.md,CLAUDE.md,AGENTS.md,CONTRIBUTING.md").split(",").map((p) => p.trim()).filter(Boolean),
    reviewDrafts: input("review-drafts", "true") !== "false",
    botLogin: input("bot-login", "github-actions[bot]"),
    ignored: ignoredBy(input("ignore")),
    reviewJob: input("review-job", "ai-review")
  };
}
function pullRequestSource(github, pr) {
  const headRepo = pr.head.repo?.full_name ?? github.repo;
  return {
    read: (path) => github.fileAt(path, pr.head.sha, headRepo),
    tree: () => github.tree(pr.head.sha, headRepo),
    readGuideline: (path) => github.fileAt(path, pr.base.ref, pr.base.repo.full_name)
  };
}
function findWalkthrough(comments, botLogin) {
  return comments.find((c) => c.user?.login === botLogin && c.body?.includes(WALKTHROUGH_MARKER));
}
function stateLine(state, body) {
  if (!state || !body) return "";
  return /<!-- code-review:state .*? -->/s.exec(body)?.[0] ?? "";
}
async function review(number, config, github) {
  const pr = await github.pullRequest(number);
  if (pr.draft && !config.reviewDrafts) {
    console.log("::notice::Draft pull requests are not reviewed. Mark it ready for review.");
    return;
  }
  const sha = pr.head.sha;
  const walkthrough = findWalkthrough(await github.issueComments(number), config.botLogin);
  const state = readState(walkthrough?.body);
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
  const writeWalkthrough = async (body) => {
    if (walkthrough) await github.updateIssueComment(walkthrough.id, body);
    else await github.createIssueComment(number, body);
  };
  if (diff.length > config.maxDiffChars) {
    const largest = [...files].sort((a, b) => b.additions + b.deletions - (a.additions + a.deletions)).slice(0, 5).map((f) => `- \`${f.filename}\` (+${f.additions} -${f.deletions})`);
    await writeWalkthrough(
      [
        WALKTHROUGH_MARKER,
        "## \u{1F4DD} Walkthrough",
        "",
        `\u26A0\uFE0F This change is too large to review: the diff is ${diff.length} characters, over the ${config.maxDiffChars} limit.`,
        "",
        "Largest files:",
        ...largest,
        "",
        'Split the pull request, or skip generated files with the `ignore` input (for example `ignore: "generated/**,*.snap"`).',
        saved
      ].join("\n")
    );
    fail(`The diff is ${diff.length} characters, over the ${config.maxDiffChars} limit. Split the pull request.`);
  }
  await writeWalkthrough(
    [WALKTHROUGH_MARKER, "## \u{1F4DD} Walkthrough", "", `\u23F3 Reviewing commit \`${sha.slice(0, 7)}\`\u2026`, saved].join("\n")
  );
  const current = walkthrough ?? findWalkthrough(await github.issueComments(number), config.botLogin);
  const updateWalkthrough = async (body) => {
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
        ...context
      },
      config.options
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
        "## \u{1F4DD} Walkthrough",
        "",
        `\u26A0\uFE0F The review of commit \`${sha.slice(0, 7)}\` failed: ${message}`,
        "",
        `Comment \`/review\` to try again, re-run the **${config.reviewJob}** job from the Checks tab, or push a new commit.`,
        saved
      ].join("\n")
    ).catch(() => void 0);
    if (error instanceof ReviewError) fail(`${message} The check stays red until a review succeeds.`);
    throw error;
  }
}
async function gatherPullRequest(github, pr, files, config) {
  const gathered = await gatherContext(pullRequestSource(github, pr), files, config);
  const issues = [];
  for (const link of linkedIssues(`${pr.title}
${pr.body ?? ""}`, github.repo, pr.number).slice(0, 3)) {
    const issue = await github.issue(link.number);
    if (!issue || issue.pull_request) continue;
    issues.push({
      number: issue.number,
      title: issue.title,
      body: (issue.body ?? "").slice(0, 8e3),
      closes: link.closes
    });
  }
  return { ...gathered, issues };
}
async function postReview(github, number, sha, decision, body, inline) {
  try {
    await github.createReview(number, sha, decision, body, inline);
    return;
  } catch (error) {
    if (!(error instanceof GitHubError) || error.status !== 422) throw error;
    console.log(`::warning::Could not submit a ${decision} review (${error.message}). Posting it as a comment.`);
  }
  try {
    await github.createReview(number, sha, "COMMENT", body, inline);
  } catch (error) {
    if (!(error instanceof GitHubError) || error.status !== 422) throw error;
    const extra = inline.map((c) => `
---
\`${c.path}:${c.line}\`

${c.body}`).join("\n");
    await github.createReview(number, sha, "COMMENT", `${body}
${extra}`, []);
  }
}
function finish(decision) {
  setOutput("verdict", decision);
  if (decision === "REQUEST_CHANGES") fail("Blocking problems found. See the review on the pull request.");
}
async function chat(event, inline, config, github) {
  const { comment } = event;
  const command = parseCommand(comment.body);
  if (command === null || comment.user.type === "Bot") return;
  const number = inline ? event.pull_request?.number : event.issue?.pull_request ? event.issue.number : void 0;
  if (!number) return;
  if (!TRUSTED.has(comment.author_association)) {
    console.log(`::notice::Ignoring /${command.name} from ${comment.user.login}, who is not a collaborator.`);
    return;
  }
  const reply = async (body) => {
    if (inline) await github.replyToInlineComment(number, comment.in_reply_to_id ?? comment.id, body);
    else await github.createIssueComment(number, body);
  };
  await github.react(comment.id, inline, "eyes").catch(() => void 0);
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
  if (diff.length > config.maxDiffChars) diff = `${diff.slice(0, config.maxDiffChars)}
(diff truncated)`;
  const conversation = await github.issueComments(number);
  const state = readState(findWalkthrough(conversation, config.botLogin)?.body);
  let thread;
  let location;
  if (inline) {
    const root = comment.in_reply_to_id ?? comment.id;
    const comments = (await github.inlineComments(number)).filter((c) => c.id === root || c.in_reply_to_id === root).sort((a, b) => a.id - b.id);
    location = comment.path ? `${comment.path}:${comment.line ?? ""}` : void 0;
    thread = [
      comment.diff_hunk ? `Code under discussion:
${comment.diff_hunk}` : "",
      ...comments.filter((c) => c.id !== comment.id).map((c) => `${c.user?.login ?? "someone"}: ${c.body.slice(0, 3e3)}`)
    ].filter(Boolean).join("\n\n");
  } else {
    thread = conversation.filter((c) => c.id !== comment.id && !c.body?.includes(WALKTHROUGH_MARKER)).slice(-8).map((c) => `${c.user?.login ?? "someone"}: ${(c.body ?? "").slice(0, 2e3)}`).join("\n\n");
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
        location
      },
      config.options
    );
    const quoted = question.split("\n").slice(0, 3).map((line) => `> ${line}`).join("\n");
    await reply(chatBody(`${quoted}

${answer}`, model));
  } catch (error) {
    if (error instanceof ReviewError) {
      await reply(`\u26A0\uFE0F I could not answer: ${error.message}`);
      return;
    }
    throw error;
  }
}
async function rerunReview(github, number, jobName) {
  const pr = await github.pullRequest(number);
  const short = pr.head.sha.slice(0, 7);
  try {
    for (const run of await github.workflowRuns(pr.head.sha)) {
      const jobs = await github.runJobs(run.id);
      if (!jobs.some((job) => job.name === jobName)) continue;
      if (run.status !== "completed") {
        return `\u23F3 The review of commit \`${short}\` is already running: ${run.html_url}`;
      }
      await github.rerunWorkflow(run.id);
      return `\u{1F501} Reviewing commit \`${short}\` again. The walkthrough and the **${jobName}** check update when it finishes.`;
    }
  } catch (error) {
    if (error instanceof GitHubError && (error.status === 403 || error.status === 404)) {
      return "\u26A0\uFE0F I could not restart the review. Add `actions: write` to the permissions of the chat workflow, or re-run the job from the Checks tab.";
    }
    throw error;
  }
  return `\u26A0\uFE0F No **${jobName}** run was found for commit \`${short}\`. Push a commit, or check that the review workflow is installed.`;
}
async function main() {
  const eventName = process.env.GITHUB_EVENT_NAME ?? "";
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH ?? "", "utf8"));
  const config = readConfig();
  const github = new GitHub(input("github-token", process.env.GITHUB_TOKEN ?? ""), process.env.GITHUB_REPOSITORY ?? "");
  if (eventName === "issue_comment" || eventName === "pull_request_review_comment") {
    if (!event.comment) fail("The comment event has no comment.");
    await chat(event, eventName === "pull_request_review_comment", config, github);
    return;
  }
  const number = event.pull_request?.number;
  if (!number) fail("This action runs on pull_request, issue_comment, and pull_request_review_comment events.");
  await review(number, config, github);
}
main().catch((error) => {
  fail(error instanceof Error ? error.message : String(error));
});
