import { request } from "tla-ts:io";
import { PgAsyncDatabase, PgAsyncPreparedQuery, PgAsyncSession, PgAsyncTransaction } from "drizzle-orm/pg-core/async";
import { PgDialect } from "drizzle-orm/pg-core/dialect";
import { NoopLogger } from "drizzle-orm/logger";

const logger = new NoopLogger();
class StubSession extends PgAsyncSession<any, any> {
  prepareQuery(query: any, mode: any, _name: any, mapper: any): any {
    const run = async () => request(query.sql, () => (mode === "arrays" ? [[2]] : []));
    return new PgAsyncPreparedQuery(run as any, query, mapper, mode, logger, false);
  }
  async transaction(body: any): Promise<any> {
    await request("begin", () => {});
    const result = await body(new StubTransaction((this as any).dialect, this as any, {} as any, undefined, false));
    await request("commit", () => {});
    return result;
  }
}
class StubTransaction extends PgAsyncTransaction<any, any> {
  async transaction(): Promise<any> { throw new Error("savepoints are not supported"); }
}
const dialect = new PgDialect();
export const db = new (PgAsyncDatabase as any)(dialect, new (StubSession as any)(dialect), {}) as PgAsyncDatabase<any, any>;
