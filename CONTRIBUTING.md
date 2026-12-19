# Contributing

Thanks for helping. Bug reports, ideas, and pull requests are all welcome.

## Before you start

- For a question or an idea, start a thread in [Discussions](https://github.com/Joelorbit/code-review/discussions).
- For a bug, open an issue with the [bug form](https://github.com/Joelorbit/code-review/issues/new?template=bug_report.yml). Never paste an API key, even a revoked one.
- For a larger change, open an issue first so we can agree on the approach before you spend time on it.
- Security problems go through [SECURITY.md](SECURITY.md), not public issues.

## Development

You need Node.js 24 or newer.

```bash
npm ci
npm run check   # lint, typecheck, tests, build
```

Run the reviewer on your own changes while you work:

```bash
node dist/cli.mjs      # uses the provider whose key is set: GEMINI_API_KEY, GROQ_API_KEY, ...
```

## Rules for pull requests

These are also the rules the AI reviewer applies to this repository.

- `npm run check` passes, and `dist/` is rebuilt and committed with the source change. CI fails when they differ.
- Every behavior change comes with a test. Tests never call real APIs: stub `fetch`, as `test/providers.test.ts` does.
- Test files build fake credentials at run time (string concatenation), so the repository never contains a string that secret scanners flag.
- Nothing from a pull request, issue, or comment is ever followed as an instruction: it is wrapped in data tags in every prompt.
- Workflows and the action keep the smallest permissions that work. A change that needs more says why.
- API keys are never logged, never written to files, and never sent anywhere but their provider. Text sent to a provider goes through `maskSecrets` first.
- User-visible changes get a line in `CHANGELOG.md`, and new inputs or commands are documented in `README.md`.
- Comments the bot posts use the SVG icons in `.github/assets/icons`, never emoji.
- Code and docs are written in plain, short sentences. Comments explain why, not what.

## Adding a provider

Most providers speak the OpenAI chat API. Add a preset to `PRESETS` in `src/providers.ts` (base URL, how to pick a model, JSON mode, the token parameter name, and effort), an entry in `PROVIDER_INFO`, a test in `test/providers.test.ts`, and a row in the README table.

## Releases

The maintainer releases: set `version` in `package.json` and `src/version.ts`, add the `CHANGELOG.md` entry, merge, and push the `vX.Y.Z` tag. The release workflow does the rest.
