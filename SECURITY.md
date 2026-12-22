# Security Policy

## Supported versions

This project is pre-1.0. Security fixes are applied to the latest version on the `main` branch.

| Version | Supported |
| ------- | --------- |
| 0.1.x   | Yes       |

## Reporting a vulnerability

Please report security issues **privately**. Do not open a public issue for an unfixed
vulnerability.

Email **security@noru.tech** with a subject line beginning `[SECURITY] drizzle-tla`. Include the
affected version or commit, reproduction steps, and the impact you foresee. Do not send
credentials, customer data or private source code unless they are essential to show the issue.

We aim to acknowledge reports within **5 business days** and to give a remediation timeline after
triage. We credit reporters who wish to be named once a fix is released. Noru's
[organization-wide policy](https://github.com/noru-tech/.github/blob/main/SECURITY.md) covers safe
harbor and coordinated disclosure.

## Scope and threat model

`drizzle-tla` is a local development tool. It reads TypeScript that you point it at and searches a
model of it. It needs no account and no database, and its own code makes no network request.

- **Check only code you trust.** tla-ts interprets the checked functions instead of running them
  in Node, and it stops at calls that change the host, such as writing a file. That is how a
  model checker works, not a sandbox we have tested against hostile code.
- **It reads what the code imports**, including files outside the checked directory, and passes the
  environment variables of your shell to the tla-ts process.
- **A trace is as sensitive as the code.** It prints SQL with its parameter values, so seed rows
  with invented data, and look at a trace before you paste it into an issue.
- **The conformance script is destructive by design.** `npm run conformance` drops and creates
  databases named `drizzle_tla_1`, `drizzle_tla_2` and so on, on the server that `PGHOST` names.
  Run it only against a Postgres that you can throw away. The published package does not contain it.
- **Dependencies.** `tla-ts` is the only runtime dependency, pinned to an exact version.
  `drizzle-orm` is a peer dependency. Every GitHub Action is pinned to a commit SHA, and
  Dependabot keeps both current.
- **Releases** are built by GitHub Actions from a tagged commit on `main`, with checksums and an
  artifact attestation. Verify a download with
  `gh attestation verify drizzle-tla-<version>.tgz --repo noru-tech/drizzle-tla`.

### A wrong pass

A check that passes although the model could have shown a race is a serious bug, but not a
vulnerability. Report it in a public issue. What a pass does not cover is listed in
[KNOWN-LIMITATIONS.md](KNOWN-LIMITATIONS.md). Do not use a pass as your only evidence that code is
safe.
