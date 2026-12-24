# Prototype: search on a real Postgres

An experiment, not part of the package. It asks whether `drizzle-tla` should run your functions natively against a real
Postgres, instead of interpreting them against an in-memory model.

```bash
cd prototype
npm ci
node src/cli.ts checks/oversell.ts
```

It starts a temporary Postgres by itself. A check file exports the calls to run at once, and how to fill the database:

```ts
import { bookSeat } from "../src/booking";

export const migrations = "../drizzle"; // a drizzle-kit folder, or `setup` with SQL, or a `before` function
export const setup = `insert into events values (1, 1)`;
export const calls = { "bookSeat(1)": () => bookSeat(1) };
```

## How it works

1. The app's copy of `pg` is patched, so each statement waits until the search lets it go.
2. The search lets one statement go at a time, and asks Postgres (`pg_blocking_pids`) which ones wait for a lock.
3. After each run it compares the results and all rows with those of running the calls one after the other. Generated
   ids, times and random values may differ.
4. It resets the rows and tries another order. Orders that only swap statements on unrelated tables are skipped.

The app runs in a process of its own. It can't write files or start programs, and can connect only to the temporary
database.

| Option | |
| --- | --- |
| `--only same`, `--only "a,b;c,d"` | Each call against itself, or only these groups. The default is every pair |
| `--calls 3` | How many calls run at once |
| `--workers 4` | Databases to use in parallel |
| `--replace a=b` | Load file `b` instead of file or package `a`, such as `next/headers` |
| `--env NAME` | The variable that holds the app's database URL. The default is `DATABASE_URL` |
| `--mode compare` | Try all orders as well, and fail if skipping some lost an outcome |
| `--show` | Print what each call returns when run alone |
| `--server URL` | Use this Postgres server. It creates databases of its own there, and drops them |

## Checks

`./run-expected.sh` runs 17 checks whose verdict is known, on SQL that the in-memory model refuses: joins, aggregates,
`jsonb`, `numeric`, savepoints, advisory locks, `repeatable read` and `serializable`.

`node src/cli.ts checks/generated.ts --mode compare --workers 4` compares the reduced search with the full one on
random programs.

## Known gaps

- **It reports races that may not matter**, such as two identical password changes that both succeed. There is no way to
  accept one yet.
- Only `pg` is held. With another driver, replace the `db` module by one that uses `drizzle-orm/node-postgres`. A
  connection from another driver stops the check.
- Memory that calls share, such as a cache, is not reset between runs, and is not seen when skipping orders.
- Work that waits for something else, such as an HTTP request, stops the check.
- Triggers, views and functions with side effects turn off skipping for the statements that name them.
- The commands have no tests of their own yet, and Windows and macOS are untested.
