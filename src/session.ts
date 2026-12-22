import { entityKind } from "drizzle-orm";
import { NoopLogger } from "drizzle-orm/logger";
import type { PgDialect } from "drizzle-orm/pg-core";
import { PgAsyncPreparedQuery, PgAsyncSession, PgAsyncTransaction } from "drizzle-orm/pg-core/async";
import type { PgQueryResultHKT, PgTransactionConfig } from "drizzle-orm/pg-core/session";
import type { Query } from "drizzle-orm";
import { request } from "tla-ts:io";
import { send } from "./labels.ts";
import type { Database, Result, Transaction } from "./engine/database.ts";
import { UnsupportedError } from "./engine/errors.ts";

/** What `db.execute` and a write without `returning` give, as with node-postgres. */
export interface QueryResult<Row = Record<string, unknown>> {
  command: string;
  rowCount: number;
  rows: Row[];
}

export interface QueryResultHKT extends PgQueryResultHKT {
  type: QueryResult<this["row"] extends Record<string, unknown> ? this["row"] : Record<string, unknown>>;
}

type Mode = "arrays" | "objects" | "raw" | "call";

/** Starts the open request whose text the command line tool reports as the reason that a check stopped. */
export const UNSUPPORTED = "unsupported: ";

/**
 * Stops the whole check. An error would not do: the app could catch it, and the check would pass without having
 * covered the statement. tla-ts always stops on process.exit.
 */
const stop = (reason: string): Promise<never> =>
  request(`${UNSUPPORTED}${reason}`, (): never => process.exit(1));

/**
 * Every match sets RegExp.lastMatch and its siblings, which are part of the state that tla-ts compares. This sets them
 * to one value, so which statement or validation ran last leaves no mark.
 */
const forgetMatches = <Value>(value: Value): Value => {
  /(?:)/.test("");
  return value;
};

const orStop = async <Value>(run: () => Promise<Value>): Promise<Value> => {
  try {
    return await run();
  } catch (error) {
    if (error instanceof UnsupportedError) return stop(error.message);
    throw error;
  }
};

const showParam = (value: unknown) => (typeof value === "string" ? `'${value.replaceAll("'", "''")}'` : String(value));

const getLabel = (text: string, params: readonly unknown[]) =>
  text.replace(/\$(\d+)/g, (_match, position: string) => showParam(params[Number(position) - 1]));

const toObjects = (result: Result) =>
  result.rows.map((row) => Object.fromEntries(result.columns.map((column, index) => [column, row[index]])));

export class ModelSession extends PgAsyncSession<QueryResultHKT> {
  static override readonly [entityKind]: string = "DrizzleTlaSession";
  modelDialect: PgDialect;
  database: Database;
  current: Transaction | undefined;

  constructor(dialect: PgDialect, database: Database, current: Transaction | undefined) {
    super(dialect);
    this.modelDialect = dialect;
    this.database = database;
    this.current = current;
  }

  async run(text: string, params: readonly unknown[]): Promise<Result> {
    const { database, current } = this;
    return orStop(() =>
      send(getLabel(text, params), async () => {
        const transaction = current ?? database.begin();
        try {
          const result = await database.execute(transaction, text, params);
          if (current === undefined) database.commit(transaction);
          return result;
        } finally {
          forgetMatches(undefined);
        }
      }),
    );
  }

  override prepareQuery(
    query: Query,
    mode: Mode,
    _name: string | boolean,
    mapper?: (rows: any[]) => any,
  ): PgAsyncPreparedQuery<any> {
    const execute = async (params: unknown[] = []) => {
      const result = await this.run(query.sql, params);
      if (mode === "arrays") return result.rows;
      if (mode === "raw") return { command: result.command, rowCount: result.rowCount, rows: toObjects(result) };
      return toObjects(result);
    };
    const decode = mapper && ((rows: unknown[]) => forgetMatches(mapper(rows)));
    return new PgAsyncPreparedQuery(execute, query, decode, mode, new NoopLogger(), undefined);
  }

  override async transaction<Value>(
    body: (tx: ModelTransaction) => Promise<Value>,
    config: PgTransactionConfig = {},
  ): Promise<Value> {
    const { isolationLevel, ...others } = config;
    if (isolationLevel !== undefined && isolationLevel !== "read committed") {
      return stop(`drizzle-tla does not support the isolation level ${isolationLevel}`);
    }
    const other = Object.entries(others).find((entry) => entry[1] !== undefined);
    if (other !== undefined) return stop(`drizzle-tla does not support the transaction option ${other[0]}`);
    const { database, modelDialect } = this;
    const transaction = database.begin();
    const session = new ModelSession(modelDialect, database, transaction);
    try {
      const value = await body(new ModelTransaction(modelDialect, session, {}, undefined, false));
      forgetMatches(undefined);
      // Ending a transaction that holds nothing changes nothing for the others, so it needs no step of its own.
      if (database.isIdle(transaction)) database.commit(transaction);
      else await send("commit", () => void database.commit(transaction));
      return value;
    } catch (error) {
      forgetMatches(undefined);
      if (database.isIdle(transaction)) database.rollback(transaction);
      else await send("rollback", () => database.rollback(transaction));
      throw error;
    }
  }
}

export class ModelTransaction extends PgAsyncTransaction<QueryResultHKT> {
  static override readonly [entityKind]: string = "DrizzleTlaTransaction";
  override async transaction<Value>(): Promise<Value> {
    return stop("drizzle-tla does not support a transaction inside a transaction");
  }
}
