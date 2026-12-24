# Contributing to drizzle-tla

Thanks for helping. The most useful contributions are a schedule where the model and Postgres
disagree, a race that a check misses, and support for more SQL. Noru's organization-wide
[contributing guidelines](https://github.com/noru-tech/.github/blob/main/CONTRIBUTING.md) apply here
too, and so does the [code of conduct](CODE_OF_CONDUCT.md). Report a vulnerability as
[SECURITY.md](SECURITY.md) describes, not in an issue.

Open an issue first for anything beyond a small fix.

## Everything here is public

Do not commit a credential, customer data, or a schema or trace from a private codebase. Reproduce
a problem with a small invented schema.

## Ground rules

- **Never pass by omission.** What the model does not support must stop the check with status 2. It
  must not be skipped, approximated, or thrown as an error that the checked code could catch.
- **Postgres decides.** When the model and Postgres disagree, the model is wrong. A change to
  locking, constraints or visibility comes with a program in `tests/conformance/programs.ts`.
- **Test policy.** New behavior comes with a test in the same pull request, and a fixed bug with one
  that fails without the fix.
- **Every claim gets a test.** If you state a guarantee in the README or a pull request, add the
  check that asserts it.
- **No state left behind.** tla-ts compares whole program states, so a cache, a counter or a
  `lastIndex` that depends on the order of the calls shows up as a false race.
- **No new runtime dependency**, no account, no telemetry.
- Update `CHANGELOG.md` under `## Unreleased` for user-visible changes, and
  `KNOWN-LIMITATIONS.md` when a limit moves.

## Layout

| Path | What |
| --- | --- |
| `src/index.ts`, `src/session.ts` | The Drizzle driver. All use of Drizzle's internals is here and in `introspect.ts` |
| `src/engine/` | The model of Postgres: SQL parser, evaluation, locks and constraints, schema |
| `src/cli.ts`, `src/report.ts`, `src/replace.ts` | The command line tool and its traces |
| `examples/` | A broken and a fixed version of three races |
| `tests/` | Unit tests, fuzz tests, and end-to-end checks of the examples and `tests/fixtures/` |
| `tests/conformance/` | The comparison with a real Postgres |
| `docs/` | Exit codes, the OpenSSF self-assessment, images |
| `spike/` | The first feasibility experiments, kept for reference |

## Verification

Before opening a pull request, on Node 24 or later:

```bash
npm ci
npm run typecheck
npm test                 # takes a few minutes
git diff --check
```

For a change to the SQL parser, fuzz it for longer: `FUZZ_RUNS=1000000 node --test tests/fuzz.test.ts`.

For a change in `src/engine/`, also run the comparison. It **drops and creates** databases named
`drizzle_tla_1` to `drizzle_tla_8`, so use a Postgres that you can throw away:

```bash
docker run --rm -d -p 5432:5432 -e POSTGRES_HOST_AUTH_METHOD=trust postgres:16
PGHOST=127.0.0.1 PGUSER=postgres npm run conformance
```

Then break your change on purpose and confirm that the comparison notices.

## Commits and pull requests

Use [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `docs:`) and
keep one logical change in a pull request.

## Releasing

1. **Bump.** In a pull request, set the version in `package.json` and `package-lock.json`, and move
   the `## Unreleased` entries in `CHANGELOG.md` to a `## X.Y.Z — YYYY-MM-DD` section.
2. **Tag.** After the merge, tag that commit on `main`: `git tag vX.Y.Z && git push origin vX.Y.Z`.

The `release` workflow tests the tag and creates the GitHub release: the package, a CycloneDX SBOM,
`sha256.sum` and an attestation. It stops if the tag, `package.json` and the changelog disagree.
Never move a released tag; ship a new version. `scripts/release-assets vX.Y.Z <directory>` builds
the same files locally.
