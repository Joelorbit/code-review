# Changelog

Workflows that use `@v2` always get the newest 2.x release. Pin `@v2.1.0` (or a commit SHA) to stay on one version.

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
