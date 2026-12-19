# Changelog

Workflows that use `@v2` always get the newest 2.x release. Pin `@v2.2.3` (or a commit SHA) to stay on one version.

## 2.2.3 (2026-12-19)

- The footer of each comment links to the project: "Reviewed by _model_ with code-review". People who see a review in a pull request can find where it came from.

## 2.2.2 (2026-12-19)

Security fixes; upgrading needs no change to your workflows.

- Files that look like secrets (`.env`, `*.pem`, `credentials.json`, and the others in the README) now reach the provider by name only from the GitHub Action too, as they already did from the command line. Before, their contents went into reviews, `/ask`, `/tests`, and `/docstrings`. An imported secrets file is never read as context. The built-in checks still scan them for leaked keys.
- Known key formats are masked in the whole prompt, not only in the diff and files: the title, description, linked issues and tickets, rules files, learnings, and commit messages on the command line.
- Text in a pull request can no longer close the tags that mark it as data in the prompt, so it cannot pass itself off as instructions.
- The first line of each run's log names the version, for bug reports. A new Discussions form takes questions.
- Releases are verified with read-only access before a separate job publishes them, and the workflows' actions are pinned to commits.

## 2.2.1 (2026-12-19)

- Removed the `ollama` provider and the command line's local Ollama fallback, both added in 2.2.0. For a model on your own server, use `provider: openai-compatible` with `base-url`.

## 2.2.0 (2026-12-19)

- **Every major AI provider**: `openai`, `openrouter` (free models), `deepseek`, `mistral`, `xai`, `cerebras`, `ollama` (local, no key), and `openai-compatible` for any OpenAI-style server, next to `gemini`, `groq`, and `anthropic`. With `model` empty the reviewer picks a strong model the key can use. New `base-url` input for proxies, Azure OpenAI, and self-hosted servers.
- **Follow-ups without repeats**: line comments carry an id. On a new push, fixed findings get a reply and their thread is resolved, open ones are not posted again, and replies in a thread are weighed as the author's arguments.
- **New commands**: `/pause`, `/resume`, `/resolve`, `/learn <rule>` (team rules kept in an issue), `/tests` (opens a pull request with tests), and `/docstrings` (one-click suggestions).
- **Large pull requests are reviewed in parts** and merged into one review when the diff does not fit the provider's limit, instead of failing.
- **Built-in checks that need no AI**: leaked keys, merge conflict markers, focused tests, and leftover debugger statements. Known key formats are masked before any text is sent to a provider.
- **Pull requests from forks** (fork mode): a request workflow without secrets plus a `workflow_run` review that reports the `ai-review` check. `setup.sh --forks` writes it.
- **Jira and Linear**: linked tickets are checked like GitHub issues (`jira-url`, `jira-email`, `jira-token`, `linear-api-key`).
- **Icons instead of emoji** in every comment, and a review summary on the Actions run page.
- `setup.sh` offers every provider with a key.
- The command line tries a local Ollama when no key is set and accepts `--base-url` and `--version`.

Upgrading from 2.1: nothing breaks. For the new commands, copy the new [`examples/ai-chat.yml`](examples/ai-chat.yml): its `if:` lists them, and it adds `contents: write` for `/tests` and `/resolve` and `issues: write` for `/learn`. To have fixed comments resolved automatically, also copy the new [`examples/ai-review.yml`](examples/ai-review.yml): it asks for `contents: write`, which GitHub requires to resolve a conversation. Without it the reviewer replies in the fixed threads and leaves them open.

## 2.1.0 (2026-12-16)

- **Groq provider** (`provider: groq`): free tier, very fast. Uses `openai/gpt-oss-120b`, then `llama-3.3-70b-versatile` or `openai/gpt-oss-20b`.
- **One-command setup**: `setup.sh` stores the key, lets workflows approve, and writes the workflows and rules file.
- **Terminal reviewer**: `npx -y github:Joelorbit/code-review#v2` reviews local work before you push; exit code 1 on blockers.
- **Commands**: `/review` re-runs the required check; `/help` lists the commands.
- **`ignore` input** to skip paths by glob.
- When a provider refuses a prompt as too large, the review retries with less context and says so. The diff is never cut.
- Too-large pull requests, failed reviews, and empty keys explain themselves on the pull request.
- Comments are cut to GitHub's size limit instead of failing.
- The terminal reviewer never sends files that look like secrets.

## 2.0.0

- Walkthrough comment, line comments with one-click fixes, a binding verdict, and `/ask` chat.
- Gemini free tier by default, Claude optional.
