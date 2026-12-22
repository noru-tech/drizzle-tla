<!--
This repository is public, and so is this pull request: no credentials, no customer data, no schema
or trace from a private codebase. Read CONTRIBUTING.md first.
-->

## What

<!-- The behaviour change, in one or two sentences. -->

## Why

<!-- The problem it solves. Link an issue if there is one. -->

## How it was tested

<!-- Every claim gets a test. Name the test that asserts the new behaviour. For a change in
src/engine/, give the last lines that `npm run conformance` printed. -->

## Checklist

- [ ] `npm run typecheck` and `npm test` pass
- [ ] For a change in `src/engine/`: `npm run conformance` reports 0 differences
- [ ] Anything unsupported still stops the check with status 2
- [ ] `git diff --check` is clean
- [ ] `CHANGELOG.md` has an entry under `## Unreleased` for anything user-visible
- [ ] `KNOWN-LIMITATIONS.md` is still true
