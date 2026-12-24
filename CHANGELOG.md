# Changelog

All notable changes to this project are documented here. This project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## Unreleased

## 0.1.0 — 2026-12-24

First version. Not on npm yet.

- `drizzle-tla check <directory>` runs exported async functions against a model of Postgres at
  `read committed`, in every order their statements can take. It reports races and broken
  invariants with the SQL steps that lead to them.
- `--replace` loads a model of the app's `db` module in its place, without changing the app.
- Unsupported SQL, isolation levels and column types, and skipped functions, exit with status 2.
- The model is compared with Postgres 16 in CI, and its SQL parser is fuzzed.
- Installing from GitHub builds the package.
