import pg from "pg";
import { PgDialect } from "drizzle-orm/pg-core";
import { Database, type Transaction } from "../../src/engine/database.ts";
import { PostgresError } from "../../src/engine/errors.ts";
import { introspect } from "../../src/engine/introspect.ts";
import type { Step } from "./programs.ts";
import { DDL, FINAL, SEED, tables } from "./schema.ts";

/** One session index per step, in the order the steps start. */
export interface Schedule {
  name: string;
  programs: Step[][];
  order: number[];
  /** Runs a blocked session's steps later, where the order can't be kept, and logs only what each session saw. */
  isFlexible?: boolean;
}

export type Log = string[];

const describeRows = (text: string, rows: unknown[][]) => {
  const lines = rows.map((row) => JSON.stringify(row));
  return `[${(text.includes("order by") ? lines : lines.sort()).join(" ")}]`;
};
const describeError = (error: { code?: string; constraint?: string }) =>
  `error ${error.code}${error.constraint === undefined ? "" : ` ${error.constraint}`}`;

/** Splits a run into steps, and logs what each step finishes and what it leaves blocked. */
const drive = async (
  schedule: Schedule,
  start: (session: number, step: Step) => Promise<string>,
  settle: (open: Set<number>) => Promise<void>,
): Promise<{ log: Log; isPossible: boolean }> => {
  const log: Log = [];
  const next = schedule.programs.map(() => 0);
  const open = new Set<number>();
  let finished: string[] = [];
  if (schedule.isFlexible === true) {
    const remaining = [...schedule.order];
    const seen: string[][] = schedule.programs.map(() => []);
    for (let stalls = 0; remaining.length > 0 || open.size > 0; ) {
      const position = remaining.findIndex((session) => !open.has(session));
      if (position === -1) {
        if (++stalls > 40) {
          throw new Error(`stuck: ${schedule.name} order ${schedule.order.join("")}: ${JSON.stringify(seen)} open ${[...open]} left ${remaining}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
        await settle(open);
        continue;
      }
      const [session] = remaining.splice(position, 1);
      open.add(session);
      void start(session, schedule.programs[session][next[session]++]).then((outcome) => {
        open.delete(session);
        seen[session].push(outcome);
      });
      await settle(open);
    }
    return { log: seen.map((outcomes, session) => `${session}: ${outcomes.join(", ")}`), isPossible: true };
  }
  for (const session of schedule.order) {
    // A blocked session can't start its next step, so this order never happens.
    if (open.has(session)) return { log, isPossible: false };
    const step = schedule.programs[session][next[session]++];
    open.add(session);
    void start(session, step).then((outcome) => {
      open.delete(session);
      finished.push(`${session}: ${outcome}`);
    });
    await settle(open);
    log.push(
      `${session} ${typeof step === "string" ? step : `${step.sql} [${step.params.join(", ")}]`} -> ${finished.sort().join("; ")}${open.size > 0 ? ` (blocked: ${[...open].sort().join(", ")})` : ""}`,
    );
    finished = [];
  }
  return { log, isPossible: true };
};

const dialect = new PgDialect();
const definitions = tables.map((table) => introspect(table, dialect));

export const runModel = async (schedule: Schedule): Promise<Log | undefined> => {
  const database = new Database(definitions);
  const runAlone = async (text: string) => {
    const transaction = database.begin();
    const result = await database.execute(transaction, text, []);
    database.commit(transaction);
    return result.rows;
  };
  for (const text of SEED) await runAlone(text);
  const sessions = schedule.programs.map((): Transaction | undefined => undefined);
  let failure: unknown;
  const start = async (session: number, step: Step): Promise<string> => {
    try {
      const current = sessions[session];
      if (step === "begin") {
        sessions[session] = database.begin();
        return "ok";
      }
      if (step === "commit" || step === "rollback") {
        sessions[session] = undefined;
        if (step === "rollback") database.rollback(current!);
        else return database.commit(current!) ? "COMMIT" : "ROLLBACK";
        return "ROLLBACK";
      }
      const transaction = current ?? database.begin();
      const result = await database.execute(transaction, step.sql, step.params);
      if (current === undefined) database.commit(transaction);
      return `${result.rowCount} ${describeRows(step.sql, result.rows)}`;
    } catch (error) {
      if (error instanceof PostgresError) return describeError(error);
      failure = error;
      return String(error);
    }
  };
  const { log, isPossible } = await drive(schedule, start, () => new Promise((resolve) => setImmediate(resolve)));
  if (failure !== undefined) throw failure;
  if (!isPossible) return undefined;
  if (database.waiters.length > 0 || database.tables.some((table) => table.cells.some((cell) => cell.locks.length > 0))) {
    throw new Error(`the model leaves a lock or a waiter behind: ${schedule.name} order ${schedule.order.join("")}`);
  }
  for (const text of FINAL) log.push(describeRows(text, await runAlone(text)));
  return log;
};

export class PostgresRunner {
  monitor: pg.Client;
  clients: pg.Client[] = [];
  pids: number[] = [];
  options: pg.ClientConfig;

  constructor(options: pg.ClientConfig) {
    this.options = options;
    this.monitor = new pg.Client(options);
  }
  async open(sessions: number) {
    await this.monitor.connect();
    await this.monitor.query(DDL);
    for (let index = 0; index < sessions; index++) {
      const client = new pg.Client(this.options);
      await client.connect();
      // Each waiter looks for a deadlock once. This short timeout makes the session that closes a cycle fail.
      await client.query("set deadlock_timeout = '15ms'");
      this.pids.push((await client.query("select pg_backend_pid() as pid")).rows[0].pid);
      this.clients.push(client);
    }
  }
  async close() {
    for (const client of [this.monitor, ...this.clients]) await client.end();
  }
  async run(schedule: Schedule): Promise<Log> {
    await this.monitor.query(
      `truncate accounts, users, bookings, posts restart identity; ${SEED.join("; ")}`,
    );
    const waiting = new Map<number, number>();
    const start = async (session: number, step: Step): Promise<string> => {
      try {
        const result = await this.clients[session].query({
          text: typeof step === "string" ? step : step.sql,
          values: typeof step === "string" ? [] : step.params,
          rowMode: "array",
        });
        if (step === "begin") return "ok";
        return typeof step === "string" ? result.command : `${result.rowCount} ${describeRows(step.sql, result.rows)}`;
      } catch (error) {
        return describeError(error as { code?: string; constraint?: string });
      } finally {
        waiting.delete(session);
      }
    };
    const settle = async (open: Set<number>) => {
      let still = 0;
      while (open.size > 0) {
        const sessions = [...open];
        const { rows } = await this.monitor.query(
          "select pid from unnest($1::int[]) pid where cardinality(pg_blocking_pids(pid)) > 0",
          [sessions.map((session) => this.pids[session])],
        );
        const blocked = new Set(rows.map((row) => row.pid));
        still = [...open].every((session) => blocked.has(this.pids[session])) ? still + 1 : 0;
        if (still >= 2 && [...open].every((session) => waiting.has(session))) return;
        if (still >= 2) {
          for (const session of open) waiting.set(session, 1);
          await new Promise((resolve) => setTimeout(resolve, 25));
          still = 0;
        }
      }
    };
    const { log, isPossible } = await drive(schedule, start, settle);
    // Leave no transaction open for the next schedule.
    if (!isPossible) {
      const ended = this.clients.map((client) => client.query("rollback").catch(() => {}));
      await Promise.all(ended);
      return [...log, "the next session is blocked"];
    }
    for (const text of FINAL) {
      const { rows } = await this.monitor.query({ text, rowMode: "array" });
      log.push(describeRows(text, rows));
    }
    return log;
  }
}

const getOrders = (lengths: number[]): number[][] => {
  if (lengths.every((length) => length === 0)) return [[]];
  return lengths.flatMap((length, session) =>
    length === 0
      ? []
      : getOrders(lengths.map((other, index) => (index === session ? other - 1 : other))).map((rest) => [session, ...rest]),
  );
};

/** Every order of the programs, less the ones that differ only in where a transaction begins. */
const getSchedulesOf = (names: string[], programs: Record<string, Step[]>): Schedule[] => {
  const chosen = names.map((name) => programs[name]);
  const starts = chosen.map((program) => (program[0] === "begin" ? 1 : 0));
  return getOrders(chosen.map((program, session) => program.length - starts[session])).map((order) => ({
    name: names.join(" | "),
    programs: chosen,
    order: [...starts.flatMap((has, session) => (has === 1 ? [session] : [])), ...order],
  }));
};

export const getPairs = (programs: Record<string, Step[]>): Schedule[] => {
  const names = Object.keys(programs);
  return names.flatMap((left, index) => names.slice(index).flatMap((right) => getSchedulesOf([left, right], programs)));
};

/** Three sessions, to compare the order in which waiting sessions get a lock. */
export const getTriples = (names: string[], programs: Record<string, Step[]>): Schedule[] =>
  names.flatMap((first, i) =>
    names.slice(i).flatMap((second, j) =>
      names.slice(i + j).flatMap((third) => getSchedulesOf([first, second, third], programs)),
    ),
  );
