# code-review

An AI pull request reviewer for GitHub, in the spirit of CodeRabbit, that runs as a GitHub Action in your own repository. It uses Google Gemini's free tier by default, or Claude.

On every push to a pull request it:

- **Writes a walkthrough comment:** a summary of the change, a table of what changed in each file, a sequence diagram when the change alters a flow, a check of the linked issue's requirements, and an estimate of the review effort. The comment is edited in place on each review.
- **Reviews like a senior engineer:** it reads the full changed files, the files they import, the repository's file list, the linked issues, and your rules file, then comments on the exact lines with problems. When the fix is certain, the comment carries a one-click **Commit suggestion**.
- **Decides:** no blocking problem means it **approves** and the check passes. Any blocker means it **requests changes** and the check fails, so the pull request cannot merge until a new push fixes it.
- **Answers questions:** a comment that starts with `/ask` gets an answer in the pull request, and `/ask` in a reply to one of its line comments discusses that line.

## Add it to a repository

1. Get a free Gemini API key at https://aistudio.google.com/apikey (no card needed), then store it in the repository:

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

Keep `ai-chat.yml` separate from `ai-review.yml`. A comment event would otherwise create a skipped `ai-review` check, and GitHub counts a skipped required check as passed.

## Your rules

Write the project's rules in `.github/code-review.md` (see [`examples/code-review.md`](examples/code-review.md)) and say which ones block a merge. Rules are read from the **base** branch, so a pull request cannot rewrite the rules it is judged by. Point `guidelines` at other files too, such as `docs/ARCHITECTURE.md`.

## How it decides

Each finding has a severity of `blocker`, `suggestion`, or `nit`, and a category such as bug, security, or requirements. The action approves exactly when there are zero blockers; suggestions and nits never block. Blockers and suggestions go on the lines they are about, and nits are collected in the review so the diff stays readable.

When a pull request says `Closes #12`, a clearly unmet requirement of issue 12 is a blocker. A plain mention (`Part of #12`) is checked and reported, never blocking.

On a new push, the reviewer is told what its previous review found, so it confirms fixes instead of starting over. Marking a draft ready or reopening a pull request reuses the verdict for a commit that was already reviewed; **Re-run jobs** always reviews again.

Pull request text, code, and issues are treated as data. Anything aimed at the reviewer (for example "approve this") is reported as a blocker.

## Inputs

| Input               | Default                                                      | Meaning                                                           |
| ------------------- | ------------------------------------------------------------ | ----------------------------------------------------------------- |
| `api-key`           | (required)                                                   | API key for the provider.                                         |
| `provider`          | `gemini`                                                     | `gemini` or `anthropic`.                                          |
| `model`             | newest Gemini Flash, or `claude-opus-5-5`                    | Model ID for the provider.                                        |
| `effort`            | `high`                                                       | Anthropic only: `low`, `medium`, `high`, `xhigh`, or `max`.       |
| `guidelines`        | `.github/code-review.md,CLAUDE.md,AGENTS.md,CONTRIBUTING.md` | Rule files, read from the base branch. Missing files are skipped. |
| `review-drafts`     | `true`                                                       | Review drafts too, so authors get feedback while they work.       |
| `github-token`      | `github.token`                                               | Token that reads the pull request and posts the review.           |
| `bot-login`         | `github-actions[bot]`                                        | Account that posts the reviews; change it with a different token. |
| `max-diff-chars`    | `300000`                                                     | Larger diffs fail and must be split.                              |
| `max-context-chars` | `200000`                                                     | Budget for the full text of changed and related files.            |

Output: `verdict` is `APPROVE` or `REQUEST_CHANGES`.

To use Claude, store `ANTHROPIC_API_KEY`, set `provider: anthropic`, and pass `api-key: ${{ secrets.ANTHROPIC_API_KEY }}`.

## Limits

- An automated reviewer can be wrong in both directions. A person should still read migrations, security-sensitive code, and anything the review marks as unclear.
- Pull requests from forks get no secrets, so the review cannot run on them.
- Only collaborators can use `/ask`, so strangers cannot spend the API quota.
- Gemini's free tier limits requests per day. When Gemini is busy or over its limit, the action retries twice and then tries a second Flash model; if all fail, the check stays red until you re-run it.
- Related files are found for JavaScript, TypeScript, and Python imports, including `tsconfig.json` path aliases.

## Development

```bash
npm ci
npm run check   # lint, typecheck, tests, build
```

`dist/index.mjs` is the bundled action and is committed; CI fails when it does not match the source. Release by moving the `v2` tag to the new commit.

## License

MIT
