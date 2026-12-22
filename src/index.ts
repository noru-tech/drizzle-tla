import { and, asc, count, desc, entityKind, eq, getColumns, gt, gte, inArray, type InferInsertModel, type InferSelectModel, isNotNull, isNull, lt, lte, ne, not, notInArray, or, sql } from "drizzle-orm";
import { nodePgCodecs } from "drizzle-orm/node-postgres/codecs";
import { getTableConfig, PgDialect, type PgTable } from "drizzle-orm/pg-core";
import { PgAsyncDatabase } from "drizzle-orm/pg-core/async";
import { Database } from "./engine/database.ts";
import type { Row } from "./engine/evaluate.ts";
import { introspect } from "./engine/introspect.ts";
import type { Value } from "./engine/sql.ts";
import { ModelSession, type QueryResultHKT } from "./session.ts";

export type { QueryResult, QueryResultHKT } from "./session.ts";

export type Insert = <Table extends PgTable>(table: Table, rows: InferInsertModel<Table>[]) => void;

export interface ModelConfig {
  /** Every table that the checked code or a foreign key names. A record such as `import * as schema` works too. */
  tables: readonly PgTable[] | Record<string, unknown>;
  /** Adds the rows that exist before the first call. */
  seed?: (insert: Insert) => void;
}

export class ModelDatabase extends PgAsyncDatabase<QueryResultHKT> {
  static override readonly [entityKind]: string = "DrizzleTlaDatabase";
  model: Database;

  constructor(dialect: PgDialect, model: Database) {
    super(dialect, new ModelSession(dialect, model, undefined), {});
    this.model = model;
  }

  /** The committed rows of a table, for an invariant to read. It isn't a query, so it takes no step. */
  committed<Table extends PgTable>(table: Table): InferSelectModel<Table>[] {
    const columns = Object.entries(getColumns(table));
    return this.model.getRows(getModelName(table)).map((row) =>
      Object.fromEntries(
        columns.map(([key, column]) => {
          const value = row[column.name];
          if (value === null) return [key, null];
          if (column.columnType === "PgTimestamp") return [key, toDate(String(value))];
          return [key, /^PgBig(Int|Serial)64$/.test(column.columnType) ? BigInt(value as number) : value];
        }),
      ) as InferSelectModel<Table>,
    );
  }
}

/** Reads Postgres's text form. tla-ts parses only ISO dates, so this rewrites the text before parsing. */
const toDate = (text: string): Date => {
  const [day, time] = text.replace("+00", "").split(" ");
  const [seconds, fraction = ""] = time.split(".");
  return new Date(`${day}T${seconds}.${fraction.slice(0, 3).padEnd(3, "0")}Z`);
};

const CODECS = {
  ...nodePgCodecs,
  timestamp: { ...nodePgCodecs.timestamp, normalize: toDate },
  timestamptz: { ...nodePgCodecs.timestamptz, normalize: toDate },
};

const getModelName = (table: PgTable) => {
  const { schema, name } = getTableConfig(table);
  return schema === undefined ? name : `${schema}.${name}`;
};

const isTable = (value: unknown): value is PgTable =>
  typeof value === "object" && value !== null && Symbol.for("drizzle:IsDrizzleTable") in value;

/**
 * Drizzle fills caches as it first meets a class or a name. The check compares whole program states, so a cache filled
 * in another order would look like another result. Building every kind of statement once fills them before any call.
 */
const fillCaches = (db: ModelDatabase, tables: readonly PgTable[]) => {
  for (const table of tables) {
    const columns = Object.values(getColumns(table));
    const [column] = columns;
    const every = and(
      or(eq(column, null), ne(column, null), gt(column, null), gte(column, null), lt(column, null), lte(column, null)),
      not(isNull(column)),
      isNotNull(column),
      inArray(column, [null, null]),
      notInArray(column, [null]),
      sql`${column} = ${sql.param(null)}`,
    );
    const values = Object.fromEntries(Object.keys(getColumns(table)).map((key) => [key, sql`null`]));
    const statements = [
      db.select().from(table).where(every).orderBy(asc(column), desc(column)).limit(1).offset(1).for("update"),
      db.select({ count: count(), other: count(column), raw: sql<number>`1`.as("raw") }).from(table),
      db.insert(table).values(values).onConflictDoNothing().returning(),
      db.insert(table).values([values, values]).onConflictDoUpdate({ target: column, set: values }),
      db.update(table).set(values).where(eq(column, null)).returning(),
      db.delete(table).where(eq(column, null)).returning(),
    ];
    for (const statement of statements) statement.toSQL();
  }
};

/** Creates a Drizzle database that tla-ts can check: an in-memory model of Postgres at read committed isolation. */
export const drizzle = (config: ModelConfig): ModelDatabase => {
  // DrizzleQueryError calls it, and tla-ts stops a check that does.
  Error.captureStackTrace = () => {};
  const dialect = new PgDialect({ codecs: CODECS });
  const tables = (Array.isArray(config.tables) ? config.tables : Object.values(config.tables)).filter(isTable);
  const model = new Database(tables.map((table) => introspect(table, dialect)));
  config.seed?.((table, rows) => {
    const columns = getColumns(table);
    for (const row of rows) {
      const values: Row = {};
      for (const [key, value] of Object.entries(row as Record<string, unknown>)) {
        const column = columns[key];
        if (value === undefined || column === undefined) continue;
        values[column.name] = (value === null ? null : column.mapToDriverValue(value)) as Value;
      }
      model.seed(getModelName(table), values);
    }
  });
  const db = new ModelDatabase(dialect, model);
  fillCaches(db, tables);
  return db;
};
