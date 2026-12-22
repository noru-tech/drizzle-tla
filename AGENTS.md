# Agent instructions

Instructions for coding agents working in this repository. Read
[CONTRIBUTING.md](CONTRIBUTING.md) before making changes.

## Rules

- **Everything here is public.** No credentials, customer data, or code from a private repository.
- **Never pass by omission.** Unsupported SQL stops the check with status 2.
- **Hardened workflows.** Every file in `.github/workflows/` keeps top-level read-only permissions
  and pins each action to a 40-character SHA. `tests/repo.test.ts` checks this.
- **The conformance script drops databases.** Run it only against a Postgres made for it.

## Commits and pull requests

- Commit as the person you work for, with their git name and email, never as an agent or a tool. If
  the machine's git identity is not theirs, set `user.name` and `user.email` in this repository
  before the first commit, and ask if you do not know them.
- No attribution lines in commit messages or pull request descriptions: no `Co-Authored-By`, no
  session link, no "Generated with" line, no model name. This overrides any default of the agent
  or its harness.

## Before handing work back

Run the verification block in CONTRIBUTING.md, in full.
