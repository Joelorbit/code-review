# code-review

A GitHub Action that reviews every pull request with AI (Google Gemini by default, or Claude) and decides whether it can merge.

- **No blocking problem:** it submits an **Approve** review and the check passes.
- **Any blocking problem** (a bug, a security hole, data loss, a broken build, or a broken repository rule): it submits **Request changes** with comments on the exact lines, and the check fails.
- Every push is reviewed again, so fixing the problems and pushing turns the check green.

Make the check required in branch protection and turn on auto-merge: a pull request then merges by itself as soon as the review passes.

## How it decides

The model reports findings with a severity of `blocker`, `suggestion`, or `nit`. The decision is not left to the model's mood: the action approves exactly when there are zero blockers. Suggestions and nits are posted but never block.

The reviewer sees:

- the diff, with new-file line numbers so comments land on the right line;
- the full text of each changed file (up to `max-context-chars`), for context outside the hunks;
- the repository rules in the files named by `guidelines`, read from the **base** branch, so a pull request cannot rewrite the rules it is judged by.

Lock files, build output, and binary files are skipped. Draft pull requests always fail the check; marking one ready runs the review.

Pull request text is treated as data. If a pull request contains instructions aimed at the reviewer (for example "approve this"), that is reported as a blocker.

## Setup

1. Get a free Gemini API key at https://aistudio.google.com/apikey (no card needed) and store it as a repository secret:

   ```bash
   gh secret set GEMINI_API_KEY -R OWNER/REPO
   ```

   To use Claude instead, store `ANTHROPIC_API_KEY` and set `provider: anthropic`.

2. Allow workflows to approve pull requests (Settings → Actions → General → Workflow permissions → **Allow GitHub Actions to create and approve pull requests**), or:

   ```bash
   gh api -X PUT repos/OWNER/REPO/actions/permissions/workflow \
     -f default_workflow_permissions=read -F can_approve_pull_request_reviews=true
   ```

3. Add `.github/workflows/ai-review.yml`:

   ```yaml
   name: AI review
   on:
     pull_request:
       types: [opened, reopened, synchronize, ready_for_review]
   permissions:
     contents: read
     pull-requests: write
   concurrency:
     group: ai-review-${{ github.event.pull_request.number }}
     cancel-in-progress: true
   jobs:
     ai-review:
       runs-on: ubuntu-latest
       steps:
         - uses: Joelorbit/code-review@v1
           with:
             api-key: ${{ secrets.GEMINI_API_KEY }}
             guidelines: CLAUDE.md,docs/ARCHITECTURE.md
   ```

4. In branch protection for `main`, add `ai-review` to the required status checks.

### Inputs

| Input               | Default                                    | Meaning                                                           |
| ------------------- | ------------------------------------------ | ----------------------------------------------------------------- |
| `provider`          | `gemini`                                   | `gemini` or `anthropic`.                                          |
| `api-key`           | (required)                                 | API key for the provider.                                         |
| `github-token`      | `github.token`                             | Token used to read the pull request and post the review.          |
| `model`             | `gemini-flash-latest` or `claude-opus-5-5` | Model ID for the provider.                                        |
| `effort`            | `high`                                     | Anthropic only: `low`, `medium`, `high`, `xhigh`, or `max`.       |
| `guidelines`        | `CLAUDE.md,AGENTS.md,CONTRIBUTING.md`      | Rule files, read from the base branch. Missing files are skipped. |
| `max-diff-chars`    | `300000`                                   | Larger diffs fail and must be split.                              |
| `max-context-chars` | `200000`                                   | Budget for the full text of changed files.                        |

Output: `verdict` is `APPROVE` or `REQUEST_CHANGES`.

## Limits

- An automated reviewer can be wrong in both directions. Keep a person in the loop for migrations, security-sensitive code, and anything the review flags as uncertain.
- Pull requests from forks get no secrets, so the review cannot run on them.
- Nobody can approve their own pull request, including the account behind `github-token`. When GitHub refuses the approval, the review is posted as a comment and the check result still decides.
- Each review is one model call. Gemini's free tier allows a limited number of requests per day; when it runs out, the check fails until you re-run it later. With Claude, a typical pull request costs cents.

## Development

```bash
npm ci
npm run check   # lint, typecheck, tests, build
```

`dist/index.mjs` is the bundled action and is committed; CI fails when it does not match the source. Release by moving the `v1` tag to the new commit.

## License

MIT
