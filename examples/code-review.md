# Review rules

The AI reviewer reads this file from the base branch on every pull request. Replace these examples with your project's rules. Say for each rule whether breaking it blocks the merge.

## Blockers

- Every input from users is validated on the server before it is used.
- Every page and API route that shows private data checks that the user is signed in and allowed to see it.
- No secrets, keys, or passwords in code, tests, or logs.
- Database changes come as new migration files; existing migrations are never edited.

## Suggestions (do not block)

- New behaviour comes with a test.
- Follow the existing folder structure for new files.

## Nits

- Naming and comments that the formatter does not already catch.
