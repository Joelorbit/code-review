<p align="center">
  <img src=".github/assets/logo.svg" width="96" height="96" alt="code-review logo: a check mark in a speech bubble">
</p>

<h1 align="center">code-review</h1>

<p align="center">
  <a href="https://github.com/Joelorbit/code-review/actions/workflows/ci.yml"><img src="https://github.com/Joelorbit/code-review/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/Joelorbit/code-review/releases/latest"><img src="https://img.shields.io/github/v/release/Joelorbit/code-review?color=1F6F4A" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/Joelorbit/code-review?color=1F6F4A" alt="MIT license"></a>
</p>

A free AI code reviewer for GitHub pull requests and for your terminal, in the spirit of CodeRabbit. It reviews like a careful senior engineer, comments on the exact lines with problems, offers one-click fixes, and approves or blocks the merge. It runs as a GitHub Action in your own repository with Google Gemini or Groq, both free, or with Claude.

```
Open a pull request ──▶ walkthrough + line comments + one-click fixes ──▶ ✅ approve  or  ❌ request changes
Run code-review     ──▶ the same review in your terminal, before you push
```

## Quickstart: one command

In your repository's folder, with the [GitHub CLI](https://cli.github.com) signed in:

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/Joelorbit/code-review/v2/setup.sh)
```

It asks which AI to use and for its key, stores the key as a repository secret, lets workflows approve pull requests, and writes the workflows and a rules file. Then commit, push, and open a pull request. Skip the question with `--provider gemini`, `--provider groq`, or `--provider anthropic`.

## Which AI to pick

| Provider           | Cost               | Get a key                                   | Good for                                                                                                                                                                                                                                                                             |
| ------------------ | ------------------ | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `gemini` (default) | Free tier, no card | https://aistudio.google.com/apikey          | Most repositories. Its free tier allows big prompts, so the reviewer reads whole files and their imports.                                                                                                                                                                            |
| `groq`             | Free tier, no card | https://console.groq.com/keys               | Very fast answers. The free tier allows only about 8,000 tokens a minute, so it fits small pull requests; for bigger ones the reviewer drops context automatically, and a diff too big on its own fails with a clear message. Groq's paid Developer plan raises it to about 250,000. |
| `anthropic`        | Paid               | https://console.anthropic.com/settings/keys | The deepest reviews, for code where a missed bug is expensive.                                                                                                                                                                                                                       |

Free tiers change; check each provider's limits page for today's numbers.

The [manual setup](#manual-setup) lists the same steps.

## What you get on every pull request

- **Walkthrough comment:** a summary, a table of what changed in each file, a sequence diagram when a flow changes, a check of the linked issue's requirements, and an estimate of the review effort. It is edited in place on each push, so the pull request stays tidy.
- **Line comments like a senior engineer:** it reads the full changed files, the files they import, the repository's file list, the linked issues, and your rules, then comments on the exact lines with problems. When the fix is certain, the comment carries a one-click **Commit suggestion**.
- **A binding verdict:** no blocker means it **approves** and the `ai-review` check passes. Any blocker means it **requests changes** and the check fails, so the pull request cannot merge until a new push fixes it.
- **Follow-ups that remember:** on a new push it checks what its previous review found, confirms fixes, and repeats only what is still broken.
- **Chat commands** in pull request comments:

| Command                                        | What it does                                                        |
| ---------------------------------------------- | ------------------------------------------------------------------- |
| `/ask <question>`                              | Answers a question about the pull request, its diff, or the review. |
| `/ask <question>` in a reply to a line comment | Discusses that line and its finding.                                |
| `/review`                                      | Reviews the latest commit again and updates the `ai-review` check.  |
| `/help`                                        | Lists the commands.                                                 |

## Use cases

- **Solo developer, no teammate to review:** every pull request gets a second pair of eyes that catches the null check, the missed `await`, and the leaked key before they reach `main`.
- **Small team, busy reviewers:** the bot takes the first pass. Humans read the walkthrough, skip what it already caught, and spend their time on design. The effort estimate tells them how long to budget.
- **Enforce your team's rules:** write "every API route checks the session" or "migrations are never edited" in `.github/code-review.md` and mark it a blocker. The merge stays blocked until it is followed; rules come from the base branch, so a pull request cannot loosen them.
- **Ship what the issue asked for:** write `Closes #12` in the pull request and each requirement of issue 12 is listed as met, not met, or unclear. A clearly unmet requirement blocks.
- **Open-source maintainer:** contributors get specific feedback within minutes, and `/ask` answers "why is this a blocker?" without waiting for you.
- **Learning and onboarding:** new developers get line-by-line explanations with the fix, and can `/ask` follow-up questions without feeling they are bothering anyone.
- **Before you push:** run `code-review` in your terminal, or as a git hook, so the pull request is clean on the first try. See below.

## Review locally, before you push

The same reviewer works on your machine with Node.js 24 or newer. It reviews everything on your branch since the base branch, committed or not, including new files.

```bash
export GEMINI_API_KEY=...            # or GROQ_API_KEY, or ANTHROPIC_API_KEY
npx -y github:Joelorbit/code-review#v2
```

| Option                              | Meaning                                                                            |
| ----------------------------------- | ---------------------------------------------------------------------------------- |
| `--base <ref>`                      | Branch to compare with. Default: the remote's default branch, `main`, or `master`. |
| `--staged`                          | Review only staged changes.                                                        |
| `--provider`, `--model`, `--effort` | Same as the action inputs below.                                                   |
| `--ignore "docs/**,*.snap"`         | Paths to skip.                                                                     |
| `--json`                            | Print the review as JSON, for scripts and editors.                                 |
| `--no-fail`                         | Exit 0 even when there are blockers.                                               |

It exits with `0` when there is no blocker, `1` when there are blockers, and `2` when the review could not run, so it works as a gate. To review before every push:

```bash
printf '#!/bin/sh\nexec npx -y github:Joelorbit/code-review#v2\n' > .git/hooks/pre-push
chmod +x .git/hooks/pre-push
```

Skip the hook once with `git push --no-verify`. In other CI systems, such as GitLab, run the same `npx` command with `--base origin/main`.

## Your rules

Write the project's rules in `.github/code-review.md` (see [`examples/code-review.md`](examples/code-review.md)) and say which ones block a merge. Rules are read from the **base** branch, so a pull request cannot rewrite the rules it is judged by. Point `guidelines` at other files too, such as `docs/ARCHITECTURE.md`. `CLAUDE.md`, `AGENTS.md`, and `CONTRIBUTING.md` are read too when they exist.

Skip paths that are not worth a review with `ignore`, such as `docs/**,*.snap,generated/`. Lock files, `dist/`, minified files, and binaries are always skipped.

## How it decides

Each finding has a severity of `blocker`, `suggestion`, or `nit`, and a category such as bug, security, or requirements. The action approves exactly when there are zero blockers; suggestions and nits never block. Blockers and suggestions go on the lines they are about, and nits are collected in the review so the diff stays readable.

When a pull request says `Closes #12`, a clearly unmet requirement of issue 12 is a blocker. A plain mention (`Part of #12`) is checked and reported, never blocking.

Marking a draft ready or reopening a pull request reuses the verdict for a commit that was already reviewed; `/review` and **Re-run jobs** always review again.

Pull request text, code, and issues are treated as data. Anything aimed at the reviewer (for example "approve this") is reported as a blocker.

## Manual setup

1. Store the API key in the repository:

   ```bash
   gh secret set GEMINI_API_KEY -R OWNER/REPO
   ```

2. Let workflows approve pull requests:

   ```bash
   gh api -X PUT repos/OWNER/REPO/actions/permissions/workflow \
     -f default_workflow_permissions=read -F can_approve_pull_request_reviews=true
   ```

3. Copy the workflows, and optionally the rules template, into the repository:

   ```bash
   mkdir -p .github/workflows
   base=https://raw.githubusercontent.com/Joelorbit/code-review/v2/examples
   curl -fsSL "$base/ai-review.yml" -o .github/workflows/ai-review.yml
   curl -fsSL "$base/ai-chat.yml" -o .github/workflows/ai-chat.yml
   curl -fsSL "$base/code-review.md" -o .github/code-review.md   # then edit the rules
   ```

4. In the branch protection for `main`, add `ai-review` to the required status checks.

Keep `ai-chat.yml` separate from `ai-review.yml`. A comment event would otherwise create a skipped `ai-review` check, and GitHub counts a skipped required check as passed. `/review` re-runs the `ai-review` workflow, so `ai-chat.yml` needs `actions: write`.

## Inputs

| Input               | Default                                                       | Meaning                                                           |
| ------------------- | ------------------------------------------------------------- | ----------------------------------------------------------------- |
| `api-key`           | (required)                                                    | API key for the provider.                                         |
| `provider`          | `gemini`                                                      | `gemini` or `anthropic`.                                          |
| `model`             | newest Gemini Flash, `openai/gpt-oss-120b`, `claude-opus-5-5` | Model ID for the provider.                                        |
| `effort`            | `high` (Groq: `medium`)                                       | Claude and Groq: `low`, `medium`, `high`, `xhigh`, or `max`.      |
| `guidelines`        | `.github/code-review.md,CLAUDE.md,AGENTS.md,CONTRIBUTING.md`  | Rule files, read from the base branch. Missing files are skipped. |
| `ignore`            | (none)                                                        | Comma- or newline-separated globs of paths not to review.         |
| `review-drafts`     | `true`                                                        | Review drafts too, so authors get feedback while they work.       |
| `review-job`        | `ai-review`                                                   | Name of the review job that `/review` re-runs.                    |
| `github-token`      | `github.token`                                                | Token that reads the pull request and posts the review.           |
| `bot-login`         | `github-actions[bot]`                                         | Account that posts the reviews; change it with a different token. |
| `max-diff-chars`    | `300000`                                                      | Larger diffs fail and must be split.                              |
| `max-context-chars` | `200000` (Groq: `24000`)                                      | Budget for the full text of changed and related files.            |

Output: `verdict` is `APPROVE` or `REQUEST_CHANGES`.

To use Groq or Claude, store `GROQ_API_KEY` or `ANTHROPIC_API_KEY`, set `provider: groq` or `provider: anthropic`, and pass `api-key: ${{ secrets.GROQ_API_KEY }}` or `api-key: ${{ secrets.ANTHROPIC_API_KEY }}`.

## Limits

- An automated reviewer can be wrong in both directions. A person should still read migrations, security-sensitive code, and anything the review marks as unclear.
- Pull requests from forks get no secrets, so the review cannot run on them.
- Only collaborators can use the chat commands, so strangers cannot spend the API quota.
- Free tiers limit requests per day. When Gemini or Groq is busy or over a per-minute limit, the action waits and retries, then tries a second model; if all fail, the check stays red and the walkthrough says why, until you re-run it or comment `/review`.
- When a provider refuses a prompt as too large, the review is retried without the file list and imported files, then with the diff only, and the footer says so. The diff itself is never cut: a review of part of a change must not approve all of it.
- A pull request whose diff is over `max-diff-chars` is not reviewed; the walkthrough lists its largest files and suggests `ignore` or splitting it.
- The command line never sends files that look like secrets (`.env`, `*.pem`, `*.key`, `id_rsa`, `credentials.json`, `.npmrc`) and warns about them.
- Related files are found for JavaScript, TypeScript, and Python imports, including `tsconfig.json` path aliases.

## Versions

`Joelorbit/code-review@v2` means "the newest 2.x release". The `v2` tag moves forward with every fix and feature that does not break your workflow, so you get them without editing anything. Breaking changes would come as `v3`, which you opt into.

For a version that never changes, pin an exact release such as `@v2.1.0`, or a commit SHA. The [changelog](CHANGELOG.md) lists what each release changed.

## Development

```bash
npm ci
npm run check   # lint, typecheck, tests, build
```

`dist/` holds the bundled action (`index.mjs`) and command line (`cli.mjs`) and is committed; CI fails when it does not match the source.

To release: set `version` in `package.json`, add a `CHANGELOG.md` entry, merge, then push the tag. The release workflow checks the build, publishes the GitHub release, and moves `v2`.

```bash
git tag v2.1.0 && git push origin v2.1.0
```

## License

MIT
