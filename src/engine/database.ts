import { PostgresError, UnsupportedError } from "./errors.ts";
import { type Column, coerce, compareForSort, evaluate, evaluateAs, findColumn, type Row, type Scope } from "./evaluate.ts";
import {
  type Assignment,
  type Expression,
  type LockMode,
  type Output,
  parseStatement,
  type Statement,
  type Value,
} from "./sql.ts";

export interface UniqueIndex {
  name: string;
  columns: string[];
  isPrimary: boolean;
  isNullsNotDistinct: boolean;
  where: Expression | undefined;
}

export type ReferentialAction = "no action" | "restrict" | "cascade" | "set null";

export interface ForeignKey {
  name: string;
  columns: string[];
  foreignTable: string;
  foreignColumns: string[];
  onDelete: ReferentialAction;
  onUpdate: ReferentialAction;
}

export interface TableDefinition {
  /** The name as SQL writes it, with its schema where it has one. */
  name: string;
  columns: Column[];
  uniques: UniqueIndex[];
  checks: { name: string; expression: Expression }[];
  foreignKeys: ForeignKey[];
}

/** One row. It is an object with no id, so a rolled back insert leaves no trace in the state. */
interface Cell {
  /** The committed version, or null before the insert commits. */
  committed: Row | null;
  /** The transaction with an uncommitted version, which is `pending`: null for a delete. */
  writer: Transaction | null;
  pending: Row | null;
  locks: { holder: Transaction; mode: LockMode }[];
}

interface Table {
  definition: TableDefinition;
  cells: Cell[];
}

export interface Transaction {
  status: "active" | "failed" | "ended";
  waitsFor: Transaction[];
}

export interface Result {
  command: string;
  columns: string[];
  rows: Value[][];
  rowCount: number;
}

const CONFLICTS: Record<LockMode, readonly LockMode[]> = {
  "key share": ["update"],
  share: ["no key update", "update"],
  "no key update": ["share", "no key update", "update"],
  update: ["key share", "share", "no key update", "update"],
};

const isLive = (row: Row | null): row is Row => row !== null;

const isSameKey = (columns: readonly string[], left: Row, right: Row) =>
  columns.every((column) => left[column] === right[column]);

/** Tables, row locks and constraints under Postgres's read committed isolation. */
export class Database {
  tables: Table[];
  waiters: (() => void)[] = [];

  constructor(definitions: readonly TableDefinition[]) {
    this.tables = definitions.map((definition) => ({ definition, cells: [] }));
  }

  getTable(name: string): Table {
    const table = this.tables.find((candidate) => candidate.definition.name === name);
    if (table === undefined) throw new UnsupportedError(`the table ${name}, which the schema passed to the model lacks`);
    return table;
  }

  /** The committed rows of a table. */
  getRows(name: string): Row[] {
    return this.getTable(name).cells.map((cell) => cell.committed).filter(isLive);
  }

  /** Adds a committed row before any transaction starts. `values` holds only the columns that are given. */
  seed(name: string, values: Row) {
    const table = this.getTable(name);
    const columns = Object.keys(values);
    const row = this.createRow(table, columns, columns.map((column) => ({ kind: "literal", value: values[column] })), []);
    this.checkRow(table, row);
    for (const index of table.definition.uniques) {
      if (!this.isIndexed(table, index, row)) continue;
      const others = this.getRows(name).filter((other) => this.isIndexed(table, index, other));
      if (others.some((other) => isSameKey(index.columns, row, other))) {
        throw new Error(`The seed repeats a key of ${index.name}: ${JSON.stringify(row)}`);
      }
    }
    for (const key of table.definition.foreignKeys) {
      if (key.columns.some((column) => row[column] === null)) continue;
      const isParent = (parent: Row) =>
        key.foreignColumns.every((column, index) => parent[column] === row[key.columns[index]]);
      const parents = key.foreignTable === name ? [...this.getRows(name), row] : this.getRows(key.foreignTable);
      if (!parents.some(isParent)) throw new Error(`The seed breaks ${key.name}: ${JSON.stringify(row)}`);
    }
    table.cells.push({ committed: row, writer: null, pending: null, locks: [] });
    this.sort(table);
  }

  begin(): Transaction {
    return { status: "active", waitsFor: [] };
  }

  /** Whether ending the transaction is invisible to every other transaction. */
  isIdle(transaction: Transaction) {
    return !this.tables.some((table) =>
      table.cells.some(
        (cell) => cell.writer === transaction || cell.locks.some((lock) => lock.holder === transaction),
      ),
    );
  }

  /** Commits, or rolls back a failed transaction as Postgres does. Returns whether it committed. */
  commit(transaction: Transaction) {
    const isCommitted = transaction.status === "active";
    if (isCommitted) this.release(transaction, true);
    transaction.status = "ended";
    return isCommitted;
  }

  rollback(transaction: Transaction) {
    if (transaction.status === "active") this.release(transaction, false);
    transaction.status = "ended";
  }

  /** Runs one statement. The promise stays pending while the statement waits for a lock. */
  async execute(transaction: Transaction, text: string, params: readonly unknown[]): Promise<Result> {
    if (transaction.status === "failed") {
      throw new PostgresError("25P02", "current transaction is aborted, commands ignored until end of transaction block");
    }
    try {
      return await this.run(transaction, parseStatement(text), params);
    } catch (error) {
      if (error instanceof PostgresError) {
        // Postgres drops a failed transaction's locks and writes at once, before the client rolls back.
        this.release(transaction, false);
        transaction.status = "failed";
      }
      throw error;
    }
  }

  release(transaction: Transaction, isCommit: boolean) {
    for (const table of this.tables) {
      for (const cell of table.cells) {
        cell.locks = cell.locks.filter((lock) => lock.holder !== transaction);
        if (cell.writer !== transaction) continue;
        if (isCommit) cell.committed = cell.pending;
        cell.writer = null;
        cell.pending = null;
      }
      table.cells = table.cells.filter((cell) => cell.committed !== null || cell.writer !== null);
      if (isCommit) this.sort(table);
    }
    const woken = this.waiters;
    this.waiters = [];
    for (const wake of woken) wake();
  }

  /** Keeps rows in primary key order, so two orders of the same inserts end in the same state. */
  sort(table: Table) {
    const key = table.definition.uniques.find((index) => index.isPrimary);
    if (key === undefined) return;
    table.cells.sort((left, right) => {
      const [a, b] = [left.committed ?? left.pending, right.committed ?? right.pending];
      if (a === null || b === null) return 0;
      const column = key.columns.find((name) => a[name] !== b[name]);
      return column === undefined ? 0 : a[column]! < b[column]! ? -1 : 1;
    });
  }

  getVisible(transaction: Transaction, cell: Cell): Row | null {
    return cell.writer === transaction ? cell.pending : cell.committed;
  }

  async wait(transaction: Transaction, holders: Transaction[]) {
    const seen = new Set<Transaction>();
    const reaches = (from: Transaction): boolean => {
      if (from === transaction) return true;
      if (seen.has(from)) return false;
      seen.add(from);
      return from.waitsFor.some(reaches);
    };
    if (holders.some(reaches)) throw new PostgresError("40P01", "deadlock detected");
    transaction.waitsFor = holders;
    await new Promise<void>((resolve) => {
      this.waiters.push(resolve);
    });
    transaction.waitsFor = [];
  }

  getBlockers(transaction: Transaction, cell: Cell, mode: LockMode) {
    return cell.locks
      .filter((lock) => lock.holder !== transaction && CONFLICTS[mode].includes(lock.mode))
      .map((lock) => lock.holder);
  }

  async lock(transaction: Transaction, cell: Cell, mode: LockMode) {
    for (;;) {
      // A row whose delete committed during the wait can't be locked, and no commit would release such a lock.
      if (cell.committed === null && cell.writer === null) return;
      const blockers = this.getBlockers(transaction, cell, mode);
      if (blockers.length === 0) break;
      await this.wait(transaction, blockers);
    }
    if (!cell.locks.some((lock) => lock.holder === transaction && lock.mode === mode)) {
      cell.locks.push({ holder: transaction, mode });
    }
  }

  getScope(table: Table, row: Row, params: readonly unknown[], excluded?: Row): Scope {
    const name = table.definition.name;
    const tables = [name, name.slice(name.lastIndexOf(".") + 1)];
    return { params, columns: table.definition.columns, tables, row, excluded };
  }

  isMatch(table: Table, where: Expression | undefined, row: Row, params: readonly unknown[], excluded?: Row) {
    return where === undefined || evaluate(where, this.getScope(table, row, params, excluded)) === true;
  }

  /** The rows a statement sees as it starts. A lock wait does not refresh them. */
  getSnapshot(transaction: Transaction, table: Table, where: Expression | undefined, params: readonly unknown[]) {
    const found: { cell: Cell; row: Row }[] = [];
    for (const cell of table.cells) {
      const row = this.getVisible(transaction, cell);
      if (row !== null && this.isMatch(table, where, row, params)) found.push({ cell, row });
    }
    return found;
  }

  async run(transaction: Transaction, statement: Statement, params: readonly unknown[]): Promise<Result> {
    const table = this.getTable(statement.table);
    if (statement.kind === "select") return this.select(transaction, table, statement, params);
    const changed: Row[] = [];
    if (statement.kind === "insert") {
      const checks: (() => Promise<void>)[] = [];
      const own: Cell[] = [];
      for (const expressions of statement.rows) {
        const row = this.createRow(table, statement.columns, expressions, params);
        const written = await this.insert(transaction, table, row, statement, params, own, checks);
        if (written !== undefined) changed.push(written);
      }
      for (const check of checks) await check();
    } else {
      const checks: (() => Promise<void>)[] = [];
      for (const { cell, row } of this.getSnapshot(transaction, table, statement.where, params)) {
        const written =
          statement.kind === "update"
            ? await this.update(transaction, table, cell, row, statement.set, statement.where, params, undefined, checks)
            : await this.delete(transaction, table, cell, row, statement.where, params, checks);
        if (written !== undefined) changed.push(written);
      }
      for (const check of checks) await check();
    }
    return {
      command: statement.kind.toUpperCase(),
      columns: statement.returning.map((output) => output.name),
      rows: statement.returning.length === 0 ? [] : changed.map((row) => this.project(table, statement.returning, row, params)),
      rowCount: changed.length,
    };
  }

  project(table: Table, outputs: readonly Output[], row: Row, params: readonly unknown[]): Value[] {
    const scope = this.getScope(table, row, params);
    return outputs.map((output) => {
      if (output.expression.kind === "param") throw new UnsupportedError("a bare parameter in a select list");
      const value = evaluate(output.expression, scope);
      const isBigint =
        output.expression.kind === "column" &&
        findColumn(table.definition.columns, output.expression.name).type.kind === "bigint";
      return isBigint && value !== null ? String(value) : value;
    });
  }

  async select(
    transaction: Transaction,
    table: Table,
    statement: Statement & { kind: "select" },
    params: readonly unknown[],
  ): Promise<Result> {
    const { outputs, lock } = statement;
    let found = this.getSnapshot(transaction, table, statement.where, params);
    const isCount = outputs.some((output) => output.expression.kind === "count");
    const scopeOf = (row: Row) => this.getScope(table, row, params);
    if (isCount) {
      if (lock !== undefined) {
        throw new PostgresError("0A000", `FOR ${lock.mode.toUpperCase()} is not allowed with aggregate functions`);
      }
      if (statement.orderBy.length > 0 || statement.limit !== undefined || statement.offset !== undefined) {
        throw new UnsupportedError("count() with order by, limit or offset");
      }
      const row = outputs.map(({ expression }): Value => {
        if (expression.kind !== "count") throw new UnsupportedError("a select list that mixes count() with columns");
        const item = expression.item;
        return String(
          item === undefined ? found.length : found.filter(({ row }) => evaluate(item, scopeOf(row)) !== null).length,
        );
      });
      return { command: "SELECT", columns: outputs.map((output) => output.name), rows: [row], rowCount: 1 };
    }
    if (statement.orderBy.length > 0) {
      found = found.toSorted((left, right) => {
        for (const { expression, descending } of statement.orderBy) {
          const order = compareForSort(expression, scopeOf(left.row), scopeOf(right.row));
          if (order !== 0) return descending ? -order : order;
        }
        return 0;
      });
    }
    const getCount = (expression: Expression | undefined) =>
      expression === undefined
        ? undefined
        : evaluateAs(expression, { kind: "integer", name: "integer" }, this.getScope(table, {}, params));
    const offset = Number(getCount(statement.offset) ?? 0);
    const limit = getCount(statement.limit) ?? undefined;
    const end = limit === undefined ? Infinity : offset + Number(limit);
    let rows: Row[];
    if (lock === undefined) rows = found.map(({ row }) => row).slice(0, end);
    else {
      rows = [];
      // The limit stops the scan, so Postgres locks only the rows it reaches.
      for (const { cell, row } of found) {
        if (rows.length >= end) break;
        if (lock.wait !== "block" && this.getBlockers(transaction, cell, lock.mode).length > 0) {
          if (lock.wait === "skip locked") continue;
          throw new PostgresError("55P03", `could not obtain lock on row in relation "${table.definition.name}"`);
        }
        await this.lock(transaction, cell, lock.mode);
        const latest = this.getVisible(transaction, cell);
        if (latest === null || (latest !== row && !this.isMatch(table, statement.where, latest, params))) continue;
        rows.push(latest);
      }
    }
    const projected = rows.slice(offset).map((row) => this.project(table, outputs, row, params));
    return { command: "SELECT", columns: outputs.map((output) => output.name), rows: projected, rowCount: projected.length };
  }

  createRow(table: Table, names: readonly string[], expressions: readonly Expression[], params: readonly unknown[]): Row {
    if (names.length !== expressions.length) throw new PostgresError("42601", "INSERT has mismatched columns and values");
    for (const name of names) findColumn(table.definition.columns, name);
    const row: Row = {};
    for (const column of table.definition.columns) {
      const position = names.indexOf(column.name);
      const given = position === -1 ? undefined : expressions[position];
      const isDefault = given === undefined || given.kind === "default";
      const expression = isDefault ? column.default : given;
      row[column.name] =
        expression === undefined
          ? null
          : expression === "sequence"
            ? this.getNextNumber(table, column.name)
            : evaluateAs(expression, column.type, this.getScope(table, {}, params));
    }
    return row;
  }

  getNextNumber(table: Table, column: string): number {
    let last = 0;
    for (const cell of table.cells) {
      last = Math.max(last, Number(cell.committed?.[column] ?? 0), Number(cell.pending?.[column] ?? 0));
    }
    return last + 1;
  }

  checkRow(table: Table, row: Row) {
    const { name, columns, checks } = table.definition;
    for (const column of columns) {
      if (column.isNotNull && row[column.name] === null) {
        throw new PostgresError(
          "23502",
          `null value in column "${column.name}" of relation "${name}" violates not-null constraint`,
        );
      }
    }
    for (const check of checks) {
      if (evaluate(check.expression, this.getScope(table, row, [])) === false) {
        throw new PostgresError("23514", `new row for relation "${name}" violates check constraint "${check.name}"`, check.name);
      }
    }
  }

  isIndexed(table: Table, index: UniqueIndex, row: Row) {
    return (
      (index.isNullsNotDistinct || index.columns.every((column) => row[column] !== null)) &&
      this.isMatch(table, index.where, row, [])
    );
  }

  /** Reads the rows with the same key in order, as an index scan does: waits out an unfinished one, returns a live one. */
  async findDuplicate(transaction: Transaction, table: Table, index: UniqueIndex, row: Row, except: Cell | undefined) {
    if (!this.isIndexed(table, index, row)) return undefined;
    const hasKey = (other: Row | null) =>
      other !== null && this.isIndexed(table, index, other) && isSameKey(index.columns, row, other);
    for (;;) {
      const found = table.cells.find((cell) => {
        if (cell === except) return false;
        const isUnfinished = cell.writer !== null && cell.writer !== transaction;
        return hasKey(this.getVisible(transaction, cell)) || (isUnfinished && hasKey(cell.pending));
      });
      if (found === undefined || found.writer === null || found.writer === transaction) return found;
      await this.wait(transaction, [found.writer]);
    }
  }

  async checkUniques(transaction: Transaction, table: Table, indexes: readonly UniqueIndex[], row: Row, cell: Cell) {
    for (const index of indexes) {
      if ((await this.findDuplicate(transaction, table, index, row, cell)) !== undefined) {
        throw new PostgresError("23505", `duplicate key value violates unique constraint "${index.name}"`, index.name);
      }
    }
  }

  getArbiters(table: Table, conflict: NonNullable<(Statement & { kind: "insert" })["conflict"]>): UniqueIndex[] {
    const { uniques } = table.definition;
    const columns = conflict.columns;
    if (columns === undefined) {
      if (conflict.set !== undefined) throw new PostgresError("42601", "ON CONFLICT DO UPDATE requires a conflict target");
      return uniques;
    }
    const where = JSON.stringify(conflict.targetWhere);
    const found = uniques.filter(
      (index) =>
        index.columns.length === columns.length &&
        columns.every((column) => index.columns.includes(column)) &&
        (index.where === undefined || JSON.stringify(index.where) === where),
    );
    if (found.length === 0) {
      throw new PostgresError("42P10", "there is no unique or exclusion constraint matching the ON CONFLICT specification");
    }
    return found;
  }

  async insert(
    transaction: Transaction,
    table: Table,
    row: Row,
    statement: Statement & { kind: "insert" },
    params: readonly unknown[],
    own: Cell[],
    checks: (() => Promise<void>)[],
  ): Promise<Row | undefined> {
    this.checkRow(table, row);
    const conflict = statement.conflict;
    const arbiters = conflict === undefined ? [] : this.getArbiters(table, conflict);
    retry: for (;;) {
      for (const index of arbiters) {
        const existing = await this.findDuplicate(transaction, table, index, row, undefined);
        if (existing === undefined) continue;
        if (conflict?.set === undefined) return undefined;
        if (own.includes(existing)) {
          throw new PostgresError("21000", "ON CONFLICT DO UPDATE command cannot affect row a second time");
        }
        const before = this.getVisible(transaction, existing)!;
        const isKeyUpdate = this.getKeyColumns(table).some((column) => conflict.set!.some((set) => set.column === column));
        await this.lock(transaction, existing, isKeyUpdate ? "update" : "no key update");
        if (this.getVisible(transaction, existing) !== before) continue retry;
        if (!this.isMatch(table, conflict.where, before, params, row)) return undefined;
        own.push(existing);
        return this.update(transaction, table, existing, before, conflict.set, undefined, params, row, checks);
      }
      break;
    }
    const cell: Cell = { committed: null, writer: transaction, pending: row, locks: [{ holder: transaction, mode: "update" }] };
    table.cells.push(cell);
    own.push(cell);
    await this.checkUniques(transaction, table, table.definition.uniques, row, cell);
    for (const key of table.definition.foreignKeys) checks.push(() => this.checkReference(transaction, table, key, row));
    return row;
  }

  /** The columns a foreign key could point at. Changing one takes the strongest row lock. */
  getKeyColumns(table: Table) {
    return table.definition.uniques.filter((index) => index.where === undefined).flatMap((index) => index.columns);
  }

  assign(table: Table, row: Row, set: readonly Assignment[], params: readonly unknown[], excluded?: Row): Row {
    const next = { ...row };
    for (const { column, expression } of set) {
      const target = findColumn(table.definition.columns, column);
      if (expression.kind === "default") {
        if (target.default === "sequence") throw new UnsupportedError("set to the default of a serial column");
        next[column] =
          target.default === undefined ? null : evaluateAs(target.default, target.type, this.getScope(table, {}, params));
      } else next[column] = evaluateAs(expression, target.type, this.getScope(table, row, params, excluded));
    }
    return next;
  }

  /** Locks a row, then rechecks a version that changed during the wait. Returns the version to change. */
  async lockLatest(
    transaction: Transaction,
    table: Table,
    cell: Cell,
    row: Row,
    where: Expression | undefined,
    params: readonly unknown[],
    getMode: (row: Row) => LockMode,
  ): Promise<Row | undefined> {
    let current = row;
    for (;;) {
      await this.lock(transaction, cell, getMode(current));
      const latest = this.getVisible(transaction, cell);
      if (latest === current) return current;
      if (latest === null || !this.isMatch(table, where, latest, params)) return undefined;
      current = latest;
    }
  }

  async update(
    transaction: Transaction,
    table: Table,
    cell: Cell,
    row: Row,
    set: readonly Assignment[],
    where: Expression | undefined,
    params: readonly unknown[],
    excluded: Row | undefined,
    checks: (() => Promise<void>)[],
  ): Promise<Row | undefined> {
    const keyColumns = this.getKeyColumns(table);
    const getNext = (from: Row) => {
      const next = this.assign(table, from, set, params, excluded);
      this.checkRow(table, next);
      return next;
    };
    const latest = await this.lockLatest(transaction, table, cell, row, where, params, (from) =>
      isSameKey(keyColumns, from, getNext(from)) ? "no key update" : "update",
    );
    if (latest === undefined) return undefined;
    const next = getNext(latest);
    cell.writer = transaction;
    cell.pending = next;
    const changed = table.definition.uniques.filter(
      (index) =>
        !isSameKey(index.columns, latest, next) ||
        this.isIndexed(table, index, latest) !== this.isIndexed(table, index, next),
    );
    await this.checkUniques(transaction, table, changed, next, cell);
    for (const key of table.definition.foreignKeys) {
      if (!isSameKey(key.columns, latest, next)) checks.push(() => this.checkReference(transaction, table, key, next));
    }
    for (const child of this.tables) {
      for (const key of child.definition.foreignKeys) {
        if (key.foreignTable !== table.definition.name || isSameKey(key.foreignColumns, latest, next)) continue;
        checks.push(() => this.changeChildren(transaction, table, child, key, key.onUpdate, latest, next, checks));
      }
    }
    return next;
  }

  async delete(
    transaction: Transaction,
    table: Table,
    cell: Cell,
    row: Row,
    where: Expression | undefined,
    params: readonly unknown[],
    checks: (() => Promise<void>)[],
  ): Promise<Row | undefined> {
    const latest = await this.lockLatest(transaction, table, cell, row, where, params, () => "update");
    if (latest === undefined) return undefined;
    cell.writer = transaction;
    cell.pending = null;
    for (const child of this.tables) {
      for (const key of child.definition.foreignKeys) {
        if (key.foreignTable !== table.definition.name) continue;
        checks.push(() => this.changeChildren(transaction, table, child, key, key.onDelete, latest, undefined, checks));
      }
    }
    return latest;
  }

  async checkReference(transaction: Transaction, table: Table, key: ForeignKey, row: Row) {
    if (key.columns.some((column) => row[column] === null)) return;
    const parent = this.getTable(key.foreignTable);
    const isParent = (candidate: Row | null) =>
      candidate !== null && key.foreignColumns.every((column, index) => candidate[column] === row[key.columns[index]]);
    const cell = parent.cells.find((candidate) => isParent(this.getVisible(transaction, candidate)));
    if (cell !== undefined) {
      await this.lock(transaction, cell, "key share");
      if (isParent(this.getVisible(transaction, cell))) return;
    }
    throw new PostgresError(
      "23503",
      `insert or update on table "${table.definition.name}" violates foreign key constraint "${key.name}"`,
      key.name,
    );
  }

  async changeChildren(
    transaction: Transaction,
    parent: Table,
    child: Table,
    key: ForeignKey,
    action: ReferentialAction,
    before: Row,
    after: Row | undefined,
    checks: (() => Promise<void>)[],
  ) {
    const isChild = (row: Row | null) =>
      row !== null && key.columns.every((column, index) => row[column] === before[key.foreignColumns[index]]);
    for (const cell of [...child.cells]) {
      const row = this.getVisible(transaction, cell);
      if (row === null || !isChild(row)) continue;
      if (action === "no action" || action === "restrict") {
        await this.lock(transaction, cell, "key share");
        if (!isChild(this.getVisible(transaction, cell))) continue;
        throw new PostgresError(
          "23503",
          `update or delete on table "${parent.definition.name}" violates foreign key constraint "${key.name}" on table "${child.definition.name}"`,
          key.name,
        );
      }
      const where: Expression = {
        kind: "and",
        items: key.columns.map((column, index) => ({
          kind: "compare",
          operator: "=",
          left: { kind: "column", table: undefined, name: column },
          right: { kind: "literal", value: before[key.foreignColumns[index]] },
        })),
      };
      if (action === "cascade" && after === undefined) await this.delete(transaction, child, cell, row, where, [], checks);
      else {
        const set = key.columns.map((column, index): Assignment => ({
          column,
          expression: { kind: "literal", value: action === "cascade" ? after![key.foreignColumns[index]] : null },
        }));
        await this.update(transaction, child, cell, row, set, where, [], undefined, checks);
      }
    }
  }
}
