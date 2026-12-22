import { getTableConfig, type PgColumn, PgDialect, type PgTable } from "drizzle-orm/pg-core";
import { is, SQL } from "drizzle-orm";
import type { ReferentialAction, TableDefinition, UniqueIndex } from "./database.ts";
import { UnsupportedError } from "./errors.ts";
import type { Column, ColumnType } from "./evaluate.ts";
import { type Expression, parseExpression } from "./sql.ts";

const getName = (schema: string | undefined, name: string) => (schema === undefined ? name : `${schema}.${name}`);

const getType = (table: string, column: PgColumn): ColumnType => {
  const name = column.getSQLType();
  const base = name.replace(/\s*\(.*?\)/, "");
  if (base === "integer" || base === "serial") return { kind: "integer", name: "integer" };
  if (base === "bigint" || base === "bigserial") return { kind: "bigint", name: "bigint" };
  if (base === "boolean" || base === "uuid") return { kind: base, name };
  if (base === "timestamp") return { kind: "timestamp", name };
  if (base === "timestamp with time zone") return { kind: "timestamptz", name };
  if (base === "text" || base === "varchar") {
    return { kind: "text", name: name.replace("varchar", "character varying"), maxLength: column.length };
  }
  if (column.columnType === "PgEnumColumn") return { kind: "enum", name, values: [...(column.enumValues ?? [])] };
  throw new UnsupportedError(`the type ${name} of ${table}.${column.name}`);
};

const getAction = (key: string, action: string | undefined): ReferentialAction => {
  if (action === undefined) return "no action";
  if (action === "no action" || action === "restrict" || action === "cascade" || action === "set null") return action;
  throw new UnsupportedError(`the action ${action} of foreign key ${key}`);
};

/** Reads a Drizzle table's columns and constraints. */
export const introspect = (table: PgTable, dialect: PgDialect): TableDefinition => {
  const config = getTableConfig(table);
  const name = getName(config.schema, config.name);
  const parse = (sql: SQL): Expression => parseExpression(dialect.sqlToQuery(sql.inlineParams()).sql);
  const getDefault = (column: PgColumn): Column["default"] => {
    const { default: value } = column;
    if (/serial/.test(column.getSQLType()) || column.generatedIdentity !== undefined) return "sequence";
    if (column.generated !== undefined) throw new UnsupportedError(`the generated column ${name}.${column.name}`);
    if (value === undefined) return undefined;
    if (is(value, SQL)) return parse(value);
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean" || value === null) {
      return { kind: "literal", value };
    }
    if (typeof value === "bigint") return { kind: "literal", value: String(value) };
    if (value instanceof Date) return { kind: "literal", value: value.toISOString() };
    throw new UnsupportedError(`the default of ${name}.${column.name}`);
  };
  const createIndex = (indexName: string, columns: readonly string[], more: Partial<UniqueIndex> = {}): UniqueIndex => ({
    name: indexName,
    columns: [...columns],
    isPrimary: false,
    isNullsNotDistinct: false,
    where: undefined,
    ...more,
  });

  const primary = config.columns.filter((column) => column.primary).map((column) => column.name);
  const uniques: UniqueIndex[] = [];
  const primaryNames = [...primary];
  if (primary.length > 0) uniques.push(createIndex(`${config.name}_pkey`, primary, { isPrimary: true }));
  for (const key of config.primaryKeys) {
    const columns = key.columns.map((column) => column.name);
    primaryNames.push(...columns);
    uniques.push(createIndex(key.name ?? `${config.name}_pkey`, columns, { isPrimary: true }));
  }
  for (const column of config.columns) {
    if (!column.isUnique) continue;
    uniques.push(
      createIndex(column.uniqueName ?? `${config.name}_${column.name}_key`, [column.name], {
        isNullsNotDistinct: column.uniqueType === "not distinct",
      }),
    );
  }
  for (const constraint of config.uniqueConstraints) {
    const columns = constraint.columns.map((column) => column.name);
    uniques.push(
      createIndex(constraint.name ?? `${config.name}_${columns.join("_")}_unique`, columns, {
        isNullsNotDistinct: constraint.nullsNotDistinct,
      }),
    );
  }
  for (const index of config.indexes) {
    if (!index.config.unique) continue;
    const columns = index.config.columns.map((column) => {
      if (is(column, SQL) || typeof (column as { name?: unknown }).name !== "string") {
        throw new UnsupportedError(`the expression in unique index ${index.config.name} of ${name}`);
      }
      return (column as { name: string }).name;
    });
    uniques.push(
      createIndex(index.config.name ?? `${config.name}_${columns.join("_")}_index`, columns, {
        where: index.config.where === undefined ? undefined : parse(index.config.where),
      }),
    );
  }

  return {
    name,
    columns: config.columns.map((column) => ({
      name: column.name,
      type: getType(name, column),
      isNotNull: column.notNull || primaryNames.includes(column.name),
      default: getDefault(column),
    })),
    uniques,
    checks: config.checks
      .map((check) => ({ name: check.name, expression: parse(check.value) }))
      .sort((left, right) => (left.name < right.name ? -1 : 1)),
    foreignKeys: config.foreignKeys.map((key) => {
      const reference = key.reference();
      const foreign = getTableConfig(reference.foreignTable);
      // drizzle-kit names a foreign key with _fkey, where drizzle-orm's getName() still says _fk.
      const keyName = key.isNameExplicit() ? key.getName() : key.getName().replace(/_fk$/, "_fkey");
      return {
        name: keyName,
        columns: reference.columns.map((column) => column.name),
        foreignTable: getName(foreign.schema, foreign.name),
        foreignColumns: reference.foreignColumns.map((column) => column.name),
        onDelete: getAction(keyName, key.onDelete),
        onUpdate: getAction(keyName, key.onUpdate),
      };
    }),
  };
};
