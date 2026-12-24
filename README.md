<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/drizzle-tla-logo-dark.png">
    <img src="./docs/assets/drizzle-tla-logo.png" alt="drizzle-tla logo" width="480">
  </picture>
</p>

# drizzle-tla

Finds race conditions in Drizzle ORM code. It runs your real functions against an in-memory model of Postgres, while
[tla-ts](https://github.com/aidenybai/tla-ts) tries every order that their SQL statements can take.

> **Can two requests book the last seat?**
>
> Tests run one order of events, and load tests run the likely ones. `drizzle-tla` runs all of them for two calls at
> once, and prints the exact statements that sell the seat twice. No database, no annotations in your code.

[![ci](https://github.com/noru-tech/drizzle-tla/actions/workflows/ci.yml/badge.svg)](https://github.com/noru-tech/drizzle-tla/actions/workflows/ci.yml)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/noru-tech/drizzle-tla/badge)](https://scorecard.dev/viewer/?uri=github.com/noru-tech/drizzle-tla)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**Status: early.** It covers Postgres at `read committed`, its default isolation level, and a small part of SQL.

> **A pass is a bounded search, not a proof.** It covers two calls of each function at once, with the values and rows
> you chose. See [Known limitations](KNOWN-LIMITATIONS.md).

## What a result looks like

```
$ drizzle-tla check checks/broken --replace src/db.ts=model/db.ts
RACE: the calls ran at once, and no order of running them one at a time gives these results.

  A = booking.book(1)
  B = booking.book(1)

    1  A  starts
    2  B  starts
    3  A  select "id", "seats_left" from "events" where "events"."id" = 1
    4  B  select "id", "seats_left" from "events" where "events"."id" = 1
    5  A  update "events" set "seats_left" = 0 where "events"."id" = 1
    6  B  update "events" set "seats_left" = 0 where "events"."id" = 1
          -> B waits for a lock
    7  A  commit
          -> A returns true
    8  B  commit
          -> B returns true
```

## Install

It needs Node 24 or later and `drizzle-orm` 1.0.0-rc.6 or later. It is not on npm yet, so install it from GitHub:

```bash
npm install github:noru-tech/drizzle-tla
```

## Use

1. Write a model of your `db` module. It exports the same names, and seeds a few rows.

   ```ts
   // model/db.ts
   import { drizzle } from "drizzle-tla";
   import * as schema from "../src/schema";

   export const db = drizzle({
     tables: schema,
     seed: (insert) => insert(schema.events, [{ id: 1, seatsLeft: 1 }]),
   });
   ```

2. Export the calls to check from a directory of their own. Parameters need small literal types, because every value is
   tried. Results must be primitives or nothing. File names must be valid identifiers: `onCall.ts`, not `on-call.ts`.

   ```ts
   // checks/booking.ts
   import { bookSeat } from "../src/booking";

   export const book = async (eventId: 1) => bookSeat(eventId);
   ```

3. Run `drizzle-tla check checks --replace src/db.ts=model/db.ts`.

It exits with `0` when it found no race, `1` for a race or a broken invariant, and `2` when it could not check the code.
In CI, fail on both 1 and 2. See [Exit codes](docs/exit-codes.md).

**Races.** Without any setup, a check fails when the results and final rows match no order of running the calls one at a
time. An error that a call throws only under concurrency, such as a unique violation or a deadlock, counts too.

**Invariants.** An exported function without parameters that returns a boolean must be true in every state.
`db.committed(table)` gives it the committed rows. [examples/write-skew](examples/write-skew) has one.

## What is supported

- `select` from one table with `where`, `order by`, `limit`, `offset`, `count(*)`, and `for update` / `no key update` /
  `share` / `key share` with `nowait` or `skip locked`
- `insert` with defaults, `on conflict do nothing` / `do update`; `update`; `delete`; `returning`
- `and`, `or`, `not`, `is null`, `in`, `between`, comparisons, `+ - *`, `coalesce`, `now()`
- integer, bigint, serial, text, varchar, boolean, enum, uuid, timestamp
- Primary keys, not null, unique (also partial and nulls not distinct), checks, foreign keys with their delete actions
- `db.transaction` at `read committed`

Everything else, such as joins, subqueries, nested transactions and other isolation levels, **stops the check with
status 2**, even inside a `try`. It is never skipped. Comparing or sorting text by order stops too, since that depends on
the database's collation.

## How the model is tested

`npm run conformance` runs the same schedules on the model and on a real Postgres. Two-session schedules must match
step by step: rows, errors, and who waits. In three-session schedules Postgres lets waiters race, so there each outcome
that Postgres reaches must be one that the model can reach. It uses `PGHOST`, `PGPORT` and `PGUSER`, and **drops and
creates** databases named `drizzle_tla_1` to `drizzle_tla_8`.

tla-ts's support for checking a directory of async functions is not documented and may change, so its version is pinned.

## Known limitations

[KNOWN-LIMITATIONS.md](KNOWN-LIMITATIONS.md) lists what a pass does not prove, where the model differs from Postgres,
and what is not supported.

[ROADMAP.md](ROADMAP.md) says what comes next.

## Trust

- **Compared with Postgres.** CI runs thousands of schedules on the model and on Postgres 16, and fails on a difference.
- **Fuzzed.** Tests feed changed SQL to the parser and fail if it skips a word that it does not understand.
- **Few dependencies.** `tla-ts` is the only runtime dependency, pinned to an exact version. No account and no telemetry.
- **Pinned and scored.** Every GitHub Action is pinned to a commit SHA and kept current by Dependabot. The repository's
  supply-chain posture is measured by
  [OpenSSF Scorecard](https://scorecard.dev/viewer/?uri=github.com/noru-tech/drizzle-tla).
- **Built in CI, from a tag.** The release workflow attaches checksums, an SBOM and an artifact attestation.

## Contributing and security

Bug reports and fixes are welcome, above all a schedule where the model and Postgres disagree: see
[CONTRIBUTING.md](CONTRIBUTING.md) and the [code of conduct](CODE_OF_CONDUCT.md). Changes are listed in
[CHANGELOG.md](CHANGELOG.md). Report a vulnerability privately as [SECURITY.md](SECURITY.md) describes; it also holds
the threat model.

## License

[MIT](LICENSE). It is standalone and needs no Noru account.

Maintained by [Noru](https://noru.tech), a continuous compliance platform.
