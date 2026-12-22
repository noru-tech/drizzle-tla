# Known limitations

What `drizzle-tla` does not do, where its model differs from Postgres, and what a pass does not
prove.

## What a pass is

- **A bounded search, not a proof.** It covers at most two calls of each function at once, the
  parameter values you listed, and the rows you seeded. A race that needs three calls, another
  value or another row is not found.
- **A statement about the database only.** Lost connections, timeouts, retries, queues, caches and
  other services are not modeled.

## Where the model differs from Postgres

- **The clock stands still** at 2000-01-01 00:00:00 UTC.
- **Serial ids have no gaps.** Postgres leaves one after a rollback.
- **Rows are read in primary key order**, and waiting transactions get a lock in the order they
  asked. Postgres promises neither. Code that depends on it can pass here and fail there.
- **A statement runs in one piece between its lock waits.** With `on conflict (email)`, two
  overlapping inserts can still fail in Postgres on *another* unique index of the same row. The
  model does not show that failure. The conformance script counts these cases separately.
- **A deadlock has one victim**, the call that closed the cycle. Postgres can pick another.

## What is not supported

These stop the check with exit status 2, even inside a `try`. They are never skipped.

- Joins, subqueries, `group by`, aggregates other than `count`, and `with`
- Nested transactions, savepoints, and isolation levels other than `read committed`
- Column types other than integer, bigint, serial, text, varchar, boolean, enum, uuid and timestamp
- Comparing or sorting text by order, which depends on the database's collation
- Databases other than Postgres

## Speed

Time grows quickly with the number of exported functions and parameter values. The examples take
between 10 and 90 seconds each. When a violation's trace is ambiguous, the tool searches a second
time to explain it.

## Dependencies

- **tla-ts's support for checking a directory of async functions is not documented** and may change
  without notice, so its version is pinned exactly.
- **Drizzle 1.0 is a release candidate.** The driver extends classes that may still change. A
  nightly job tests the newest release candidate.
- **Traces show Drizzle's message, "Failed query"**, and not Postgres's reason, which is in
  `error.cause`.
