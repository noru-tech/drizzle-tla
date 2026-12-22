// Spike only: one table, read committed, row locks, three SQL shapes.
import { request } from "tla-ts:io";
import { PgAsyncDatabase, PgAsyncPreparedQuery, PgAsyncSession, PgAsyncTransaction } from "drizzle-orm/pg-core/async";
import { PgDialect } from "drizzle-orm/pg-core/dialect";
import { and, eq, gt, sql } from "drizzle-orm";
import { seats } from "./schema.ts";
import { NoopLogger } from "drizzle-orm/logger";

// tla-ts has no Error.captureStackTrace, which DrizzleQueryError calls.
(Error as any).captureStackTrace = () => {};

type Row = { id: number; left: number };
type Tx = { writes: Row[] };
let committed: Row[] = [{ id: 1, left: 1 }];
let locks: { id: number; tx: Tx }[] = [];
let waiters: (() => void)[] = [];

const see = (tx: Tx, id: number) => tx.writes.find((r) => r.id === id) ?? committed.find((r) => r.id === id);
const lock = async (tx: Tx, id: number) => {
  while (locks.some((l) => l.id === id && l.tx !== tx)) await new Promise<void>((wake) => { waiters.push(wake); });
  if (!locks.some((l) => l.id === id)) locks.push({ id, tx });
};
const end = (tx: Tx, isCommit: boolean) => {
  if (isCommit) committed = committed.map((r) => tx.writes.find((w) => w.id === r.id) ?? r);
  locks = locks.filter((l) => l.tx !== tx);
  const woken = waiters;
  waiters = [];
  for (const wake of woken) wake();
};
const run = async (tx: Tx, text: string, params: any[]): Promise<any[][]> => {
  if (text === 'select "left" from "seats" where "seats"."id" = $1') return [[see(tx, params[0])!.left]];
  if (text === 'select "left" from "seats" where "seats"."id" = $1 for update') {
    await lock(tx, params[0]);
    return [[see(tx, params[0])!.left]];
  }
  const write = (id: number, left: number) => { tx.writes = [...tx.writes.filter((r) => r.id !== id), { id, left }]; };
  if (text === 'update "seats" set "left" = $1 where "seats"."id" = $2') {
    await lock(tx, params[1]);
    write(params[1], params[0]);
    return [];
  }
  if (text === 'update "seats" set "left" = "seats"."left" - 1 where ("seats"."id" = $1 and "seats"."left" > $2) returning "left"'
    || text === 'update "seats" set "left" = "seats"."left" - 1 where (("seats"."id" = $1) and ("seats"."left" > $2)) returning "left"') {
    await lock(tx, params[0]);
    const row = see(tx, params[0])!;
    if (row.left <= params[1]) return [];
    write(row.id, row.left - 1);
    return [[row.left - 1]];
  }
  // App code could catch a throw and hide this. tla-ts always stops on process.exit; the trace shows the SQL.
  process.exit(1);
};

const logger = new NoopLogger();
class Session extends PgAsyncSession<any, any> {
  tx: Tx | undefined;
  constructor(dialect: any, tx?: Tx) { super(dialect); this.tx = tx; }
  prepareQuery(query: any, mode: any, _name: any, mapper: any): any {
    const execute = async (params: any[] = []) =>
      request(`${query.sql} [${params.join(", ")}]`, async () => {
        if (this.tx) return run(this.tx, query.sql, params);
        const tx: Tx = { writes: [] };
        const rows = await run(tx, query.sql, params);
        end(tx, true);
        return rows;
      });
    return new PgAsyncPreparedQuery(execute as any, query, mapper, mode, logger, false);
  }
  async transaction(body: any): Promise<any> {
    const tx: Tx = { writes: [] };
    const dialect = (this as any).dialect;
    try {
      const result = await body(new Transaction(dialect, new Session(dialect, tx) as any, {} as any, undefined, false));
      await request("commit", () => end(tx, true));
      return result;
    } catch (error) {
      await request("rollback", () => end(tx, false));
      throw error;
    }
  }
}
class Transaction extends PgAsyncTransaction<any, any> {
  async transaction(): Promise<any> { throw new TypeError("drizzle-tla: savepoints are not supported"); }
}
const dialect = new PgDialect();
export const db = new (PgAsyncDatabase as any)(dialect, new Session(dialect), {}) as PgAsyncDatabase<any, any>;

// Drizzle fills module-level caches on first use. Fill them now, so the order of calls leaves no mark on the state.
const id = eq(seats.id, 1);
const change = { left: sql`${seats.left} - 1` };
db.select({ left: seats.left }).from(seats).where(id).for("update").toSQL();
db.update(seats).set(change).where(and(id, gt(seats.left, 0))).returning({ left: seats.left }).toSQL();
db.update(seats).set({ left: 1 }).where(id).toSQL();
db.insert(seats).values({ id: 1, left: 1 }).toSQL();
db.delete(seats).where(id).toSQL();

export const getLeft = () => committed[0].left;
