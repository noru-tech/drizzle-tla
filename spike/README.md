# Phase 0 spike

Real `drizzle-orm@1.0.0-rc.6` code checked by `tla-ts@0.0.24` in service mode.
Run with Node 26 (tla-ts crashed on Node 22.24 here): `./run.sh 3a-oversell 3b-for-update`

| Case | Expected | Result | Time |
|---|---|---|---|
| 1-fixture: tla-ts's own race | violation | violation | 7 s |
| 2a, 2b: Drizzle with a stub driver | pass | pass | 4-5 s |
| 3a: select then update, no lock | violation | violation | 10 s |
| 3b: same with `for("update")` | pass | pass | 8 s |
| 3c: "never sold" on 3b | violation | violation | 8 s |
| 3d: conditional update | pass | pass | 7 s |
| 3e, 4a, 4b: unsupported SQL, also inside `catch` | stops | stops | 6-7 s |
| 4c: locked booking with rollback, plus a reset | pass | pass | 23 s |
| 4e: two locked functions | pass | pass | 29 s |
| 4d: two unlocked functions | violation | violation | 104 s |

## Lessons for the driver

- Warm Drizzle's module caches at load (`kindsByConstructor`, `chunkKindByConstructor`, the escaped-name map).
  Otherwise the order of calls changes the heap and 4c reports a false violation.
- `DrizzleQueryError` calls `Error.captureStackTrace`, which tla-ts lacks. Replace it with a no-op.
- Stop on unsupported SQL with `process.exit`. A thrown error can be swallowed by app code.
- `-workers 4` did not noticeably speed up 4d.

`db.ts` matches fixed SQL strings for one table and has not been compared with real Postgres.
