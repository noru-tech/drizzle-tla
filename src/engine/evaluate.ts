import { PostgresError, UnsupportedError } from "./errors.ts";
import type { Expression, Value } from "./sql.ts";

export type Row = Record<string, Value>;

export interface ColumnType {
  kind: "integer" | "bigint" | "text" | "boolean" | "enum" | "uuid" | "timestamp" | "timestamptz";
  /** The SQL name, for messages. */
  name: string;
  maxLength?: number;
  values?: string[];
}

export interface Column {
  name: string;
  type: ColumnType;
  isNotNull: boolean;
  /** `sequence` numbers rows one past the largest number in the table, so rolled back inserts leave no gap. */
  default: Expression | "sequence" | undefined;
}

export interface Scope {
  params: readonly unknown[];
  columns: readonly Column[];
  /** The names that may qualify a column of `row`. */
  tables: readonly string[];
  row: Row;
  excluded?: Row;
}

/** The model's clock stands still. */
export const NOW = "2000-01-01 00:00:00+00";

const RANGES = { integer: 2 ** 31, bigint: Number.MAX_SAFE_INTEGER + 1 };

export const coerce = (type: ColumnType, value: unknown): Value => {
  if (value === null || value === undefined) return null;
  if (type.kind === "integer" || type.kind === "bigint") {
    if (typeof value === "string" && !/^\s*-?\d+\s*$/.test(value)) {
      throw new PostgresError("22P02", `invalid input syntax for type ${type.name}: "${value}"`);
    }
    if (typeof value !== "number" && typeof value !== "string" && typeof value !== "bigint") {
      throw new UnsupportedError(`the value ${String(value)} in a column of type ${type.name}`);
    }
    const number = Number(value);
    if (!Number.isInteger(number)) {
      throw new PostgresError("22P02", `invalid input syntax for type ${type.name}: "${value}"`);
    }
    const limit = RANGES[type.kind];
    if (number >= limit || number < -limit) {
      if (type.kind === "bigint") throw new UnsupportedError(`a bigint past 2^53`);
      throw new PostgresError("22003", `value "${value}" is out of range for type ${type.name}`);
    }
    return number;
  }
  if (type.kind === "boolean") {
    if (value === true || value === "true" || value === "t") return true;
    if (value === false || value === "false" || value === "f") return false;
    throw new UnsupportedError(`the value ${String(value)} in a boolean column`);
  }
  if (type.kind === "timestamp" || type.kind === "timestamptz") {
    const match = /^(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d:\d\d)(\.\d+)?(Z|\+00(?::?00)?)?$/.exec(String(value));
    if (match === null) throw new UnsupportedError(`the timestamp ${String(value)}: write it in UTC`);
    const fraction = (match[3] ?? "").replace(/\.?0+$/, "");
    return `${match[1]} ${match[2]}${fraction}${type.kind === "timestamptz" ? "+00" : ""}`;
  }
  if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
    throw new UnsupportedError(`the value ${String(value)} in a column of type ${type.name}`);
  }
  const text = String(value);
  if (type.kind === "enum" && !type.values?.includes(text)) {
    throw new PostgresError("22P02", `invalid input value for enum ${type.name}: "${text}"`);
  }
  if (type.kind === "uuid") {
    if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(text)) {
      throw new PostgresError("22P02", `invalid input syntax for type uuid: "${text}"`);
    }
    return text.toLowerCase();
  }
  if (type.maxLength !== undefined && text.length > type.maxLength) {
    throw new PostgresError("22001", `value too long for type ${type.name}`);
  }
  return text;
};

const INTEGER: ColumnType = { kind: "integer", name: "integer" };
const BIGINT: ColumnType = { kind: "bigint", name: "bigint" };
const BOOLEAN: ColumnType = { kind: "boolean", name: "boolean" };

export const findColumn = (columns: readonly Column[], name: string): Column => {
  const column = columns.find((candidate) => candidate.name === name);
  if (column === undefined) throw new PostgresError("42703", `column "${name}" does not exist`);
  return column;
};

const getType = (expression: Expression, scope: Scope): ColumnType | undefined => {
  switch (expression.kind) {
    case "column":
      return findColumn(scope.columns, expression.name).type;
    case "literal":
      return typeof expression.value === "number" ? INTEGER : typeof expression.value === "boolean" ? BOOLEAN : undefined;
    case "arithmetic": {
      const types = [getType(expression.left, scope), getType(expression.right, scope)];
      return types.some((type) => type?.kind === "bigint") ? BIGINT : INTEGER;
    }
    case "coalesce":
      return expression.items.map((item) => getType(item, scope)).find((type) => type !== undefined);
    case "now":
      return { kind: "timestamptz", name: "timestamp with time zone" };
    case "count":
      return BIGINT;
    case "param":
    case "default":
      return undefined;
    default:
      return BOOLEAN;
  }
};

/** Evaluates with the type that Postgres would infer for an untyped parameter or string. */
export const evaluateAs = (expression: Expression, type: ColumnType | undefined, scope: Scope): Value => {
  const value = evaluate(expression, scope);
  if (type === undefined) {
    throw new UnsupportedError("a parameter or string whose type no column gives");
  }
  return coerce(type, value);
};

const compareOrdered = (left: Value, right: Value, type: ColumnType): number => {
  if (type.kind === "text" || type.kind === "uuid") throw new UnsupportedError(`an order of ${type.name} values`);
  if (type.kind === "enum") return type.values!.indexOf(String(left)) - type.values!.indexOf(String(right));
  return left! < right! ? -1 : left! > right! ? 1 : 0;
};

/** Sorts as Postgres does by default: nulls last ascending, first descending. */
export const compareForSort = (expression: Expression, left: Scope, right: Scope): number => {
  const leftValue = evaluate(expression, left);
  const rightValue = evaluate(expression, right);
  if (leftValue === null || rightValue === null) return Number(leftValue === null) - Number(rightValue === null);
  const type = getType(expression, left);
  if (type === undefined) throw new UnsupportedError("an order by something other than a column");
  return compareOrdered(leftValue, rightValue, type);
};

export const evaluate = (expression: Expression, scope: Scope): Value => {
  switch (expression.kind) {
    case "literal":
      return expression.value;
    case "param": {
      const value = scope.params[expression.index];
      if (value === undefined || value === null) return null;
      if (typeof value === "bigint") return String(value);
      if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
        throw new UnsupportedError(`a parameter that is ${Array.isArray(value) ? "an array" : `a ${typeof value}`}`);
      }
      return value;
    }
    case "column": {
      findColumn(scope.columns, expression.name);
      if (expression.table === "excluded" && scope.excluded !== undefined) return scope.excluded[expression.name];
      if (expression.table !== undefined && !scope.tables.includes(expression.table)) {
        throw new PostgresError("42P01", `missing FROM-clause entry for table "${expression.table}"`);
      }
      return scope.row[expression.name];
    }
    case "and":
    case "or": {
      const decisive = expression.kind === "or";
      let hasNull = false;
      for (const item of expression.items) {
        const value = evaluate(item, scope);
        if (value === decisive) return decisive;
        if (value === null) hasNull = true;
      }
      return hasNull ? null : !decisive;
    }
    case "not": {
      const value = evaluate(expression.item, scope);
      return value === null ? null : !value;
    }
    case "isNull":
      return (evaluate(expression.item, scope) === null) !== expression.negated;
    case "in": {
      let hasNull = false;
      for (const item of expression.list) {
        const isEqual = evaluate({ kind: "compare", operator: "=", left: expression.item, right: item }, scope);
        if (isEqual === true) return !expression.negated;
        if (isEqual === null) hasNull = true;
      }
      return hasNull ? null : expression.negated;
    }
    case "compare": {
      const type = getType(expression.left, scope) ?? getType(expression.right, scope);
      const rightType = getType(expression.right, scope) ?? type;
      const isNumeric = (kind: string | undefined) => kind === "integer" || kind === "bigint";
      if (type?.kind !== rightType?.kind && !(isNumeric(type?.kind) && isNumeric(rightType?.kind))) {
        throw new UnsupportedError(`a comparison of ${type?.name} with ${rightType?.name}`);
      }
      const left = evaluateAs(expression.left, type, scope);
      const right = evaluateAs(expression.right, rightType, scope);
      if (left === null || right === null) return null;
      if (expression.operator === "=") return left === right;
      if (expression.operator === "<>") return left !== right;
      const order = compareOrdered(left, right, type!);
      if (expression.operator === "<") return order < 0;
      if (expression.operator === "<=") return order <= 0;
      if (expression.operator === ">") return order > 0;
      return order >= 0;
    }
    case "arithmetic": {
      const type = getType(expression, scope)!;
      const left = evaluateAs(expression.left, type, scope);
      const right = evaluateAs(expression.right, type, scope);
      if (left === null || right === null) return null;
      const [a, b] = [Number(left), Number(right)];
      const result = expression.operator === "+" ? a + b : expression.operator === "-" ? a - b : a * b;
      if (type.kind === "integer" && (result >= 2 ** 31 || result < -(2 ** 31))) {
        throw new PostgresError("22003", "integer out of range");
      }
      return coerce(type, result);
    }
    case "coalesce": {
      const type = getType(expression, scope);
      for (const item of expression.items) {
        const value = evaluateAs(item, type, scope);
        if (value !== null) return value;
      }
      return null;
    }
    case "now":
      return NOW;
    case "count":
      throw new UnsupportedError("count() outside a select list");
    case "default":
      throw new UnsupportedError("default outside insert values");
  }
};
