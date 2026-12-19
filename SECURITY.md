# Security policy

## Supported versions

Only the newest 2.x release gets security fixes. Workflows that use `Joelorbit/code-review@v2` get them automatically.

## Reporting a vulnerability

Please report it privately through [GitHub's private vulnerability reporting](https://github.com/Joelorbit/code-review/security/advisories/new), not in a public issue. Include what an attacker can do, the steps to reproduce it, and the version you tested. Never include a real API key.

You will get an answer within a week. Once a fix is released, the advisory is published with credit to you, unless you prefer otherwise.

## What counts

Things we especially want to hear about:

- A pull request, issue, or comment that makes the reviewer approve, run commands, or leak secrets.
- A way for someone who is not a collaborator to run commands or spend the API quota.
- A secret, or a file that looks like one, reaching an AI provider or a log.
- Fork mode running code from a pull request, or giving it the repository's secrets.

The AI giving a wrong review, missing a bug, or flagging correct code is a quality issue: please open a normal issue for that.
