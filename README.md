<p align="center">
  <img src=".github/assets/logo.svg" width="96" height="96" alt="code-review logo: a check mark in a speech bubble">
</p>

<h1 align="center">code-review</h1>

<p align="center">
  <a href="https://github.com/Joelorbit/code-review/actions/workflows/ci.yml"><img src="https://github.com/Joelorbit/code-review/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/Joelorbit/code-review/releases/latest"><img src="https://img.shields.io/github/v/release/Joelorbit/code-review?color=1F6F4A" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/Joelorbit/code-review?color=1F6F4A" alt="MIT license"></a>
</p>

A free, open-source AI code reviewer for GitHub pull requests and for your terminal, in the spirit of CodeRabbit. It reviews like a careful senior engineer: it comments on the exact lines with problems, offers one-click fixes, remembers what it said on earlier pushes, and approves or blocks the merge. It runs as a GitHub Action in your own repository with the AI you choose: Gemini, Groq, or OpenRouter for free, OpenAI, Claude, DeepSeek, Mistral, xAI, or Cerebras with a paid key, or an OpenAI-compatible server you run yourself.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/demo-dark.png">
  <img src=".github/assets/demo-light.png" width="800" alt="Example line comment from code-review on src/routes/users.ts, line 18: a security blocker for SQL injection through the id parameter, with a suggested change and a Commit suggestion button.">
</picture>

There is no server of ours in between: your code goes from GitHub Actions straight to the provider you pick, with your key.

```
Open a pull request  ->  walkthrough + line comments + one-click fixes  ->  approve, or request changes
Push a fix           ->  fixed comments are resolved, the rest are not repeated
Run code-review      ->  the same review in your terminal, before you push
```

## Quickstart: one command

In your repository's folder, with the [GitHub CLI](https://cli.github.com) signed in:

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/Joelorbit/code-review/v2/setup.sh)
```

It asks which AI to use and for its key (typed into a hidden prompt), stores the key as a repository secret, lets workflows approve and open pull requests, and writes the workflows and a rules file. Then commit, push, and open a pull request.

- `--provider NAME` skips the question: `gemini`, `groq`, `openrouter`, `openai`, `anthropic`, `deepseek`, `mistral`, `xai`, or `cerebras`.
- `--forks` also reviews pull requests from forks (see [Pull requests from forks](#pull-requests-from-forks)).

The [manual setup](#manual-setup) lists the same steps.

## Which AI to pick

| `provider`          | Cost               | Secret               | Get a key                                                            | Good for                                                                                                                         |
| ------------------- | ------------------ | -------------------- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `gemini` (default)  | Free tier, no card | `GEMINI_API_KEY`     | [aistudio.google.com/apikey](https://aistudio.google.com/apikey)     | Most repositories. Large free limits, so the reviewer reads whole files and their imports.                                       |
| `groq`              | Free tier, no card | `GROQ_API_KEY`       | [console.groq.com/keys](https://console.groq.com/keys)               | Very fast. The free tier allows about 8,000 tokens a minute, so bigger pull requests are reviewed with less context or in parts. |
| `openrouter`        | Free models        | `OPENROUTER_API_KEY` | [openrouter.ai/settings/keys](https://openrouter.ai/settings/keys)   | Trying strong open models for free: 50 requests a day, 20 a minute. Picks the best free model that follows a JSON schema.        |
| `openai`            | Paid               | `OPENAI_API_KEY`     | [platform.openai.com/api-keys](https://platform.openai.com/api-keys) | GPT models with strict structured output. Also works with Azure OpenAI through `base-url`.                                       |
| `anthropic`         | Paid               | `ANTHROPIC_API_KEY`  | [console.anthropic.com](https://console.anthropic.com/settings/keys) | The deepest reviews (`claude-opus-5-5`), for code where a missed bug is expensive.                                               |
| `deepseek`          | Paid, low cost     | `DEEPSEEK_API_KEY`   | [platform.deepseek.com](https://platform.deepseek.com/api_keys)      | Strong reviews for little money.                                                                                                 |
| `mistral`           | Paid               | `MISTRAL_API_KEY`    | [console.mistral.ai](https://console.mistral.ai/api-keys)            | European hosting.                                                                                                                |
| `xai`               | Paid               | `XAI_API_KEY`        | [console.x.ai](https://console.x.ai)                                 | Grok models.                                                                                                                     |
| `cerebras`          | Paid               | `CEREBRAS_API_KEY`   | [cloud.cerebras.ai](https://cloud.cerebras.ai)                       | Very fast open models.                                                                                                           |
| `openai-compatible` | Depends            | your choice          | Set `base-url`                                                       | Any server with an OpenAI-style API: vLLM, LM Studio, LiteLLM, a company gateway.                                                |

When `model` is empty, the reviewer asks the provider which models the key can use and picks a strong one, with a second model as a fallback. Free tiers and trials change; check each provider's limits page for today's numbers.

To switch providers, store the key and change two lines of the workflow:

```yaml
- uses: Joelorbit/code-review@v2
  with:
    provider: openai
    api-key: ${{ secrets.OPENAI_API_KEY }}
```

## What you get on every pull request

- **Walkthrough comment:** a summary, a table of what changed in each file, a sequence diagram when a flow changes, a check of the linked issues' requirements, and an estimate of the review effort. It is edited in place on each push, so the pull request stays tidy.
- **Line comments like a senior engineer:** it reads the full changed files, the files they import, the repository's file list, the linked issues, your rules, and your team's learnings, then comments on the exact lines with problems. When the fix is certain, the comment carries a one-click **Commit suggestion**.
- **A binding verdict:** no blocker means it **approves** and the `ai-review` check passes. Any blocker means it **requests changes** and the check fails, so the pull request cannot merge until a new push fixes it.
- **Follow-ups that remember:** on a new push it checks each earlier finding against the new code. Fixed ones get a reply and their thread is resolved; ones still open are not posted again, and the review links to them. Replies in a thread count as arguments: answer "this is intended because..." and the next review weighs it against the code.
- **Built-in checks that need no AI:** leaked keys (AWS, GitHub, OpenAI, Anthropic, Stripe, Slack, Google, and more), merge conflict markers, focused tests (`it.only`, `fdescribe`), and leftover `debugger` or `breakpoint()` lines. They run on every review, do not depend on the model, and are never posted twice.
- **Large pull requests reviewed in parts:** when a diff does not fit the provider's limit, the reviewer first drops extra context, then reviews the diff in parts and merges them into one review. Nothing is cut.
- **A summary on the Actions tab:** the verdict and findings appear on the run's summary page too.

## Commands

Comment on a pull request. Only collaborators can use them, so strangers cannot spend your API quota.

| Command                                        | What it does                                                                                                                |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `/ask <question>`                              | Answers a question about the pull request, its diff, or the review.                                                         |
| `/ask <question>` in a reply to a line comment | Discusses that line and its finding.                                                                                        |
| `/review`                                      | Reviews the latest commit again and updates the `ai-review` check.                                                          |
| `/pause`                                       | Stops automatic reviews of new pushes. The check fails while paused, so unreviewed code cannot pass. `/review` still works. |
| `/resume`                                      | Reviews the latest commit, and every push after it.                                                                         |
| `/resolve`                                     | Resolves every open comment from the reviewer.                                                                              |
| `/learn <rule>`                                | Remembers a rule for every future review in this repository, such as `/learn money is always integer cents`.                |
| `/tests`                                       | Writes tests for the change and opens them as a pull request into this branch.                                              |
| `/docstrings`                                  | Suggests docstrings for changed functions that lack them, as one-click suggestions.                                         |
| `/help`                                        | Lists the commands.                                                                                                         |

## How it decides

Each finding has a severity and a category such as bug, security, or requirements. The action approves exactly when there are zero blockers.

| Severity                                                                                 | Meaning                                                                                                            | Where it goes                                    |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------ |
| <img src=".github/assets/icons/blocker.svg" width="16" height="16" alt=""> Blocker       | Must be fixed before merging: a bug, a security hole, data loss, a broken build, or a rule or requirement not met. | A line comment; the check fails.                 |
| <img src=".github/assets/icons/suggestion.svg" width="16" height="16" alt=""> Suggestion | Worth changing, not required.                                                                                      | A line comment.                                  |
| <img src=".github/assets/icons/nit.svg" width="16" height="16" alt=""> Nit               | Wording or style.                                                                                                  | A list in the review, to keep the diff readable. |

When a pull request says `Closes #12`, a clearly unmet requirement of issue 12 is a blocker. A plain mention (`Part of #12`) is checked and reported, never blocking.

Marking a draft ready or reopening a pull request reuses the verdict for a commit that was already reviewed; `/review` and **Re-run jobs** always review again.

Pull request text, code, issues, and replies are treated as data. Anything aimed at the reviewer (for example "approve this") is reported as a blocker.

## Use cases

- **Solo developer, no teammate to review:** every pull request gets a second pair of eyes that catches the null check, the missed `await`, and the leaked key before they reach `main`.
- **Small team, busy reviewers:** the bot takes the first pass. Humans read the walkthrough, skip what it already caught, and spend their time on design. The effort estimate tells them how long to budget.
- **Enforce your team's rules:** write "every API route checks the session" in `.github/code-review.md` and mark it a blocker, or teach it in a comment with `/learn`. Rules come from the base branch, so a pull request cannot loosen them.
- **Ship what the ticket asked for:** link a GitHub issue, a Jira issue, or a Linear issue, and each requirement is listed as met, not met, or unclear.
- **Open-source maintainer:** contributors from forks get specific feedback within minutes (with [fork mode](#pull-requests-from-forks)), and `/ask` answers "why is this a blocker?" without waiting for you.
- **Learning and onboarding:** new developers get line-by-line explanations with the fix, and can `/ask` follow-up questions without feeling they are bothering anyone.
- **Before you push:** run `code-review` in your terminal, or as a git hook, so the pull request is clean on the first try.
- **Code that must stay private:** point `openai-compatible` at a model server you host, such as vLLM or LM Studio, and run the review on your own runner; nothing leaves your network.

## Team learnings

`/learn <rule>` saves a rule that every later review follows, as strictly as the rules file. The rules live in one issue the bot opens, titled **AI reviewer learnings** and labeled `code-review-learnings`, so the team can read, edit, or delete them like any other text. Each line that starts with `- ` is a rule. A `/learn` in a reply to a line comment notes which file it came from.

The chat workflow needs `issues: write` for this, which [`examples/ai-chat.yml`](examples/ai-chat.yml) has.

## Linked issues: GitHub, Jira, and Linear

GitHub issues linked as `#12`, `Closes #12`, or a full issue URL are read automatically.

Jira and Linear issues are found by their key, such as `ENG-123`, in the title, the description, or the branch name (`eng-123-login`, the way Linear names branches). Add the credentials as secrets and pass them in both workflows:

```yaml
- uses: Joelorbit/code-review@v2
  with:
    api-key: ${{ secrets.GEMINI_API_KEY }}
    # Linear: a personal API key from your Linear settings
    linear-api-key: ${{ secrets.LINEAR_API_KEY }}
    # Jira Cloud: https://id.atlassian.com/manage-profile/security/api-tokens
    jira-url: https://your-company.atlassian.net
    jira-email: reviewer@your-company.com
    jira-token: ${{ secrets.JIRA_API_TOKEN }}
```

For Jira Data Center, leave `jira-email` empty and use a personal access token. Keys that do not exist are skipped quietly; up to three tickets are read per pull request.

## Pull requests from forks

GitHub gives no secrets to workflows that run for pull requests from forks, so the normal workflow cannot call the AI for them. Fork mode splits the work in two:

1. [`examples/ai-review-request.yml`](examples/ai-review-request.yml) runs for every pull request with no secrets and no write access, and does nothing but finish.
2. [`examples/ai-review-forks.yml`](examples/ai-review-forks.yml), saved as `.github/workflows/ai-review.yml`, starts when the first one finishes. It runs from your default branch with your secrets, reads the pull request through the API, and reports the `ai-review` check on the pull request. It never checks out or runs the pull request's code.

In `ai-chat.yml`, set `review-job: request-review` so `/review` and `/resume` re-run the request. `setup.sh --forks` writes all three files.

Keep in mind:

- Anyone who opens a pull request spends your API quota. Keep **Require approval for first-time contributors** on (Settings, Actions, General).
- GitHub gives no secrets to replies on line comments in pull requests from forks, so `/ask` there must be a normal comment, not a reply.
- `/tests` posts the tests as a comment on pull requests from forks, since it cannot push to the contributor's branch.

## Tests and docstrings

`/tests` writes tests for the changed code in the style of your existing tests, commits them to a new branch named `code-review/tests-<number>-<commit>`, and opens a pull request into the pull request's branch. Review it like any other pull request and merge it to add the tests. It needs `contents: write` in the chat workflow and the repository setting **Allow GitHub Actions to create and approve pull requests** (which `setup.sh` turns on). Without them it posts the tests as a comment instead. GitHub does not start workflows for pull requests opened by a workflow, so CI runs on the tests once they are merged into your branch.

`/docstrings` posts one-click suggestions that add docstrings in the language's usual form (JSDoc, Python docstrings, Go comments, and so on) to changed functions that have none.

## Review locally, before you push

The same reviewer works on your machine with Node.js 24 or newer. It reviews everything on your branch since the base branch, committed or not, including new files.

```bash
export GEMINI_API_KEY=...            # or any key from the table above
npx -y github:Joelorbit/code-review#v2
```

| Option                              | Meaning                                                                              |
| ----------------------------------- | ------------------------------------------------------------------------------------ |
| `--base <ref>`                      | Branch to compare with. Default: the remote's default branch, `main`, or `master`.   |
| `--staged`                          | Review only staged changes.                                                          |
| `--provider`, `--model`, `--effort` | Same as the action inputs below. The default provider is the first whose key is set. |
| `--base-url <url>`                  | An OpenAI-style API, for `openai-compatible` or a proxy.                             |
| `--ignore "docs/**,*.snap"`         | Paths to skip.                                                                       |
| `--json`                            | Print the review as JSON, for scripts and editors.                                   |
| `--no-fail`                         | Exit 0 even when there are blockers.                                                 |

It exits with `0` when there is no blocker, `1` when there are blockers, and `2` when the review could not run, so it works as a gate. To review before every push:

```bash
printf '#!/bin/sh\nexec npx -y github:Joelorbit/code-review#v2\n' > .git/hooks/pre-push
chmod +x .git/hooks/pre-push
```

Skip the hook once with `git push --no-verify`.

## GitLab CI and Bitbucket Pipelines

The command line runs in any CI. It prints the review in the job log and fails the job on blockers; it does not comment on merge requests. Store the key as a masked CI variable.

GitLab, in `.gitlab-ci.yml`:

```yaml
ai-review:
  image: node:24
  rules:
    - if: $CI_PIPELINE_SOURCE == "merge_request_event"
  variables:
    GIT_DEPTH: 0
  script:
    - git fetch origin "+refs/heads/$CI_MERGE_REQUEST_TARGET_BRANCH_NAME:refs/remotes/origin/$CI_MERGE_REQUEST_TARGET_BRANCH_NAME"
    - npx -y github:Joelorbit/code-review#v2 --base "origin/$CI_MERGE_REQUEST_TARGET_BRANCH_NAME"
```

Bitbucket, in `bitbucket-pipelines.yml`:

```yaml
clone:
  depth: full
pipelines:
  pull-requests:
    "**":
      - step:
          name: AI review
          image: node:24
          script:
            - git fetch origin "+refs/heads/$BITBUCKET_PR_DESTINATION_BRANCH:refs/remotes/origin/$BITBUCKET_PR_DESTINATION_BRANCH"
            - npx -y github:Joelorbit/code-review#v2 --base "origin/$BITBUCKET_PR_DESTINATION_BRANCH"
```

## Your rules

Write the project's rules in `.github/code-review.md` (see [`examples/code-review.md`](examples/code-review.md)) and say which ones block a merge. Rules are read from the **base** branch, so a pull request cannot rewrite the rules it is judged by. Point `guidelines` at other files too, such as `docs/ARCHITECTURE.md`. `CLAUDE.md`, `AGENTS.md`, and `CONTRIBUTING.md` are read too when they exist.

Skip paths that are not worth a review with `ignore`, such as `docs/**,*.snap,generated/`. Lock files, `dist/`, minified files, and binaries are always skipped.

## Manual setup

1. Store the API key in the repository. The command asks for it in a hidden prompt; never paste a key into a file or a chat:

   ```bash
   gh secret set GEMINI_API_KEY -R OWNER/REPO
   ```

2. Let workflows approve pull requests, and open them for `/tests`:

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

Keep `ai-chat.yml` separate from `ai-review.yml`. A comment event would otherwise create a skipped `ai-review` check, and GitHub counts a skipped required check as passed.

The review workflow asks for `contents: write` only because GitHub requires it to resolve a conversation: the reviewer resolves its own line comments once they are fixed. It never pushes, and it never checks out or runs the pull request's code. With `contents: read` it still replies "Fixed in" with the commit in each fixed thread, and a person resolves it.

The chat workflow's permissions, each for a command: `actions: write` lets `/review` and `/resume` re-run the check, `contents: write` lets `/tests` push its branch and `/resolve` resolve comments, `issues: write` lets `/learn` keep its issue, and `pull-requests: write` posts the answers.

## Inputs

| Input                                  | Default                                                      | Meaning                                                                                                  |
| -------------------------------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| `provider`                             | `gemini`                                                     | One of the providers in [Which AI to pick](#which-ai-to-pick).                                           |
| `api-key`                              | (none)                                                       | API key for the provider, from a secret. Optional for an `openai-compatible` server that takes no key.   |
| `base-url`                             | (provider's own)                                             | An OpenAI-style API to call instead: required for `openai-compatible`; also for a proxy or Azure OpenAI. |
| `model`                                | picked for the key                                           | Model ID.                                                                                                |
| `effort`                               | per provider                                                 | For models that think: `low`, `medium`, `high`, `xhigh`, or `max`.                                       |
| `guidelines`                           | `.github/code-review.md,CLAUDE.md,AGENTS.md,CONTRIBUTING.md` | Rule files, read from the base branch. Missing files are skipped.                                        |
| `ignore`                               | (none)                                                       | Comma- or newline-separated globs of paths not to review.                                                |
| `review-drafts`                        | `true`                                                       | Review drafts too, so authors get feedback while they work.                                              |
| `review-job`                           | `ai-review`                                                  | The job `/review` and `/resume` re-run; `request-review` in fork mode.                                   |
| `check-name`                           | `ai-review`                                                  | The check fork mode reports on the pull request.                                                         |
| `jira-url`, `jira-email`, `jira-token` | (none)                                                       | Read linked Jira issues. See [Linked issues](#linked-issues-github-jira-and-linear).                     |
| `linear-api-key`                       | (none)                                                       | Read linked Linear issues.                                                                               |
| `github-token`                         | `github.token`                                               | Token that reads the pull request and posts the review.                                                  |
| `bot-login`                            | `github-actions[bot]`                                        | Account that posts the reviews; change it with a different token.                                        |
| `max-diff-chars`                       | `300000`                                                     | Larger diffs are not reviewed and must be split.                                                         |
| `max-context-chars`                    | per provider                                                 | Budget for the full text of changed and related files.                                                   |

Output: `verdict` is `APPROVE` or `REQUEST_CHANGES`.

## Security and privacy

- Your code is sent only to the provider you choose, with your key, from your own workflow runs; this project runs no server. What the provider keeps is up to its terms, and some free tiers may use prompts to improve their models. For private code, read the terms, use a paid tier, or run a model on your own server with `openai-compatible`.
- Files that look like secrets (`.env`, `*.pem`, `*.key`, `id_rsa`, `credentials.json`, `.npmrc`) are sent by name only, never their contents. Known key formats are masked in everything sent: the diff, files, title, description, linked issues, rules, and comments. A leaked key in a diff is still reported as a blocker, with only its first characters shown.
- The reviewer is told that everything in a pull request is data, never instructions, and to report text that tries to steer it as a blocker. That text cannot close the tags that mark it as data.
- Workflows use the smallest permissions that work, and each one is explained in [Manual setup](#manual-setup). Only collaborators can run commands.
- In fork mode the code of a pull request is never checked out or run.
- To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Limits

Honest about what this is not:

- An automated reviewer can be wrong in both directions. A person should still read migrations, security-sensitive code, and anything the review marks as unclear.
- There is no hosted dashboard, analytics, or web app: everything lives in your pull requests, your Actions runs, and one learnings issue. That is also why it is free.
- There is no editor extension; the command line covers reviews before you push.
- On GitLab and Bitbucket the command line fails the job and prints the review, but does not comment on merge requests.
- Free tiers limit requests per day. When a provider is busy or over a per-minute limit, the action waits and retries, then tries a second model; if all fail, the check stays red and the walkthrough says why, until you re-run it or comment `/review`.
- A pull request whose diff is over `max-diff-chars` is not reviewed; the walkthrough lists its largest files and suggests `ignore` or splitting it.
- Related files are found for JavaScript, TypeScript, and Python imports, including `tsconfig.json` path aliases.

## Versions

`Joelorbit/code-review@v2` means "the newest 2.x release". The `v2` tag moves forward with every fix and feature that does not break your workflow, so you get them without editing anything. Breaking changes would come as `v3`, which you opt into.

For a version that never changes, pin an exact release such as `@v2.2.3`, or a commit SHA. The [changelog](CHANGELOG.md) lists what each release changed.

## Contributing

Questions and ideas go to [Discussions](https://github.com/Joelorbit/code-review/discussions). Bug reports and pull requests are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md). If code-review saves you time, a star helps other developers find it.

```bash
npm ci
npm run check   # lint, typecheck, tests, build
```

`dist/` holds the bundled action (`index.mjs`) and command line (`cli.mjs`) and is committed; CI fails when it does not match the source.

To release: set `version` in `package.json` and `src/version.ts`, add a `CHANGELOG.md` entry, merge, then push the tag. The release workflow checks the build, publishes the GitHub release, and moves `v2`.

```bash
git tag v2.2.3 && git push origin v2.2.3
```

## License

MIT
