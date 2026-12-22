# drizzle-tla

Finds race conditions in Drizzle ORM code. It runs your real functions against an in-memory model of Postgres, and
[tla-ts](https://github.com/aidenybai/tla-ts) tries every order that their SQL statements can take.

This is an experiment (0.1). It covers Postgres at `read committed`, Drizzle's default there, and a small part of SQL.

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

## Use

It needs Node 24 or later and `drizzle-orm` 1.0.0-rc.6.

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

| Exit status | Meaning |
| --- | --- |
| 0 | No race found |
| 1 | A race or a broken invariant, with a trace |
| 2 | The check could not cover the code: unsupported SQL, a skipped function, or an error in tla-ts |

**Races.** Without any setup, a check fails when the results and final rows match no order of running the calls one at a
time. An error that a call throws only under concurrency, such as a unique violation or a deadlock, counts too.

**Invariants.** An exported function without parameters that returns a boolean must be true in every state.
`db.committed(table)` gives it the committed rows. [examples/write-skew](examples/write-skew) has one.

## What a pass does not prove

- It covers at most **two calls of each function at once**, the parameter values you listed, and the rows you seeded.
- It covers what the model covers. The clock stands still at 2000-01-01, serial ids have no gaps, rows are read in
  primary key order, and waiting transactions get a lock in the order they asked. Code that depends on any of these is
  not tested for it.
- A statement runs in one piece between its lock waits. In Postgres, `on conflict (email)` can still fail on *another*
  unique index of the same row when two inserts overlap. The model does not show that failure.
- It says nothing about lost connections, timeouts, retries, or other services.

A deadlock is reported once, against the call that closed the cycle. Traces show Drizzle's message, "Failed query", and
not Postgres's reason, which is in `error.cause`.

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

## Development

```
npm ci
npm run typecheck
npm test
npm run conformance -- 1/2   # one half, to run on two machines
```
