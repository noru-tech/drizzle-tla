# Roadmap

The goal is one question, answered for real code: can two calls of these functions, running at once, do something that
running them one after the other cannot? Items are ordered by intent, not by date. See the
[issues](https://github.com/noru-tech/drizzle-tla/issues) for status.

## Next

- **More SQL**: joins first, then subqueries and `group by`. Each comes with programs in the Postgres comparison.
- **`repeatable read`**, with its serialization errors.
- **Savepoints**, which Drizzle uses for a transaction inside a transaction.
- **Replay a trace on a real Postgres**, to confirm a race outside the model.
- **Publish to npm.**

## Later, on demand

- `serializable`
- MySQL and SQLite
- More than two calls of a function at once

## Not planned

- **Approximating SQL that the model does not support.** It stops the check instead.
- **Load testing.** The tool searches orders. It does not measure how likely one is.
