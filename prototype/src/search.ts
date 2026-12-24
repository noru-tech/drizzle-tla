// Runs the calls in every order of their statements, on a real Postgres. Started by cli.ts in a process of its own.
import crypto from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { calls as states, currentCall, holdStatements, isKnownClient, openings, problems, startCalls, type Statement } from "./hold.ts";
import { canAffect, getFootprint, merge, readCatalog, type Footprint } from "./footprint.ts";
import { describeOutcome, findRandom, takeSnapshot, type Snapshot } from "./state.ts";

export interface Job {
  url: string;
  bundle: string;
  pg: string[];
  concurrency: number;
  maxRuns: number;
  /** Checks each call only against itself, or only the groups given as a,b;c,d. */
  only: string;
  /** Skip orders that only swap unrelated statements, try them all, or do both and compare the outcomes. */
  mode: "reduced" | "full" | "compare";
  shard: number;
  shards: number;
  source: string;
}

export interface Report {
  verdict: "pass" | "race" | "invariant" | "incomplete" | "not checked";
  names: string[];
  message?: string;
  trace?: string[];
  /** What each call gives when they run one at a time, to show that the check reached the interesting code. */
  alone?: string[];
  runs: number;
  statements: number;
  waits: number;
  milliseconds: number;
}

type Call = () => unknown;

class NotChecked extends Error {}
class MoreRandom extends Error {}

const job: Job = await new Promise((resolve) => process.once("message", (message) => resolve(message as Job)));
const report = (message: Report | { done: true }) => new Promise<void>((resolve) => process.send!(message, () => resolve()));
const notChecked = async (error: unknown) => {
  const message = error instanceof NotChecked ? error.message : error instanceof Error ? (error.stack ?? error.message) : String(error);
  await report({ verdict: "not checked", names: [], message, runs: 0, statements: 0, waits: 0, milliseconds: 0 });
  process.exit(2);
};
process.on("uncaughtException", notChecked);
process.on("unhandledRejection", (error) => {
  // The app may drop a promise. Its statements still take part.
  if (error instanceof NotChecked) void notChecked(error);
});

// The app may reach the temporary database, and nothing else.
const target = new URL(job.url);
const { connect } = net.Socket.prototype;
net.Socket.prototype.connect = function (this: net.Socket, ...values: any[]) {
  const [first, second] = Array.isArray(values[0]) ? values[0] : values;
  const { port, host, path: socket } = typeof first === "object" ? first : { port: first, host: second, path: undefined };
  if (socket || Number(port) !== Number(target.port) || !["127.0.0.1", "localhost", target.hostname].includes(host)) {
    problems.push(`a connection to ${socket ?? `${host}:${port}`}, which is not the test database`);
    throw new Error("drizzle-tla: blocked a connection");
  }
  if (!isKnownClient()) {
    problems.push("a database driver other than pg");
    throw new Error("drizzle-tla: blocked a connection");
  }
  return connect.apply(this, values as any);
} as typeof connect;

// The same random values in every run, and different ones for each call.
let counters: number[] = [];
const nextNumber = () => {
  const call = currentCall.getStore();
  return call === undefined ? undefined : call * 1_000_000 + ++counters[call];
};
const { randomUUID, randomFillSync, randomBytes } = crypto;
const { random } = Math;
const fill = (bytes: Uint8Array) => {
  let state = nextNumber()! * 2654435761;
  for (const index of bytes.keys()) {
    state = (Math.imul(state ^ (state >>> 15), 2246822519) + index) >>> 0;
    bytes[index] = state >>> 11;
  }
};
const viewBytes = (view: ArrayBufferView) => new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
Math.random = () => {
  const number = nextNumber();
  return number === undefined ? random() : (Math.imul(number, 2654435761) >>> 0) / 2 ** 32;
};
crypto.randomUUID = ((options?: any) => {
  const number = nextNumber();
  return number === undefined ? randomUUID(options) : `00000000-0000-4000-8000-${number.toString(16).padStart(12, "0")}`;
}) as typeof randomUUID;
crypto.randomFillSync = ((view: any, ...rest: any[]) => {
  if (currentCall.getStore() === undefined) return randomFillSync(view, ...rest);
  fill(viewBytes(view));
  return view;
}) as typeof randomFillSync;
crypto.randomBytes = ((size: number, callback?: any) => {
  if (currentCall.getStore() === undefined) return randomBytes(size, callback);
  const bytes = Buffer.alloc(size);
  fill(bytes);
  return callback ? void process.nextTick(callback, null, bytes) : bytes;
}) as typeof randomBytes;
const { getRandomValues } = crypto.webcrypto;
Object.getPrototypeOf(crypto.webcrypto).getRandomValues = function (view: any) {
  if (currentCall.getStore() === undefined) return getRandomValues.call(crypto.webcrypto, view);
  fill(viewBytes(view));
  return view;
};
Object.getPrototypeOf(crypto.webcrypto).randomUUID = () => crypto.randomUUID();
syncBuiltinESMExports();

const copies = await Promise.all(job.pg.map(async (file) => (await import(pathToFileURL(file).href)).default));
const [pg] = copies;
const monitor = new pg.Client(job.url);

for (const copy of copies) holdStatements(copy);
await monitor.connect();

const check: {
  calls: Record<string, Call>;
  setup?: string;
  /** A folder of drizzle-kit migrations, relative to the check file. */
  migrations?: string;
  invariants?: Record<string, string>;
  allow?: string[];
  before?: () => unknown;
} = await import(pathToFileURL(job.bundle).href);
if (check.migrations) {
  const folder = path.resolve(check.migrations);
  const files = existsSync(path.join(folder, "meta/_journal.json"))
    ? JSON.parse(readFileSync(path.join(folder, "meta/_journal.json"), "utf8")).entries.map((entry: { tag: string }) => `${entry.tag}.sql`)
    : (readdirSync(folder, { recursive: true }) as string[]).filter((name) => name.endsWith(".sql")).sort();
  for (const name of files) {
    for (const text of readFileSync(path.join(folder, name), "utf8").split("--> statement-breakpoint")) {
      if (text.trim() !== "") await monitor.query(text);
    }
  }
}
if (check.setup) await monitor.query(check.setup);
await check.before?.();
const snapshot: Snapshot = await takeSnapshot(monitor, job.source);
let rows = snapshot.rows;
const catalog = await readCatalog(monitor);
const { rows: [{ isolation }] } = await monitor.query("select current_setting('default_transaction_isolation') as isolation");
const allowed = new Set(check.allow ?? []);

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
const LETTERS = "ABCDEFGH";

const show = (value: unknown): string => {
  if (value === undefined) return "nothing";
  if (value instanceof Error) return `throws ${value.message}`;
  return JSON.stringify(value, (_key, item) => (typeof item === "bigint" ? `${item}n` : item instanceof Map || item instanceof Set ? [...item] : item)) ?? String(value);
};
const getCode = (error: any): string => error?.cause?.code ?? error?.code ?? error?.message ?? String(error);
const label = (statement: Statement) =>
  statement.text.replaceAll(/\s+/g, " ").replace(/\$(\d+)/g, (_match, index) => {
    const value = statement.params[Number(index) - 1];
    return typeof value === "string" ? `'${value}'` : value instanceof Date ? "'<date>'" : String(value);
  });

let statementCount = 0;
let waits = 0;

/** Whether the statements wait for locks, and not only for each other: Postgres is about to end such a deadlock. */
const areWaiting = async (statements: Statement[]) => {
  const { rows: found } = await monitor.query({ name: "waits", text: "select pid, pg_blocking_pids(pid) as by from unnest($1::int[]) pid", values: [statements.map((s) => s.pid)] });
  const blockers = new Map<number, number[]>(found.map((row: any) => [row.pid, row.by]));
  if ([...blockers.values()].some((by) => by.length === 0)) return false;
  return !statements.some((statement) => {
    const seen = new Set<number>();
    const todo = [...blockers.get(statement.pid)!];
    for (let pid = todo.pop(); pid !== undefined; pid = todo.pop()) {
      if (pid === statement.pid) return true;
      if (!seen.has(pid)) todo.push(...(blockers.get(pid) ?? []));
      seen.add(pid);
    }
    return false;
  });
};

/** Waits until every call has ended, or waits for the search or for a lock. */
const settle = async (names: string[]) => {
  const deadline = Date.now() + 10_000;
  let calm = 0;
  let known = "";
  while (calm < 3) {
    await tick();
    if (problems.length > 0) throw new NotChecked(`The code uses ${problems[0]}.`);
    const isReady = states.every((state) => state.isSettled || (state.busy === 0 && state.held.length + state.sent.length > 0));
    const sent = states.flatMap((state) => state.sent);
    if (isReady && sent.length > 0 && known !== sent.map((s) => s.pid).join()) {
      // Most statements end at once. Ask Postgres about one only when it did not.
      const before = sent.map((s) => s.pid).join();
      await sleep(1);
      if (states.flatMap((state) => state.sent).map((s) => s.pid).join() !== before) continue;
      if (await areWaiting(sent)) {
        // Lets a deadlock timer that started now run out before the next step, so the same call always loses.
        await sleep(2);
        waits++;
        known = before;
      }
      calm = 0;
      if (known !== before && Date.now() < deadline) continue;
    }
    calm = isReady ? calm + 1 : 0;
    if (Date.now() > deadline) {
      const stuck = states.findIndex((state) => !state.isSettled && (state.busy > 0 || state.held.length + state.sent.length === 0));
      throw new NotChecked(`${names[Math.max(stuck, 0)]} waits for something other than the database, or for a free connection.`);
    }
  }
};

/** One statement that a run let go. */
interface Event {
  key: string;
  call: number;
  text: string;
  /** What it touched. The end of a transaction, or an error in one, touches all that the transaction did. */
  footprint: Footprint;
  /** Whether it may have changed the committed rows. */
  publishes: boolean;
  /** The calls whose wait it ended. */
  woke: number[];
}

interface Run {
  events: Event[];
  outcome: string;
  results: string[];
  rows: string[][];
  trace: string[];
  aborted: number[];
  broken: string | undefined;
}

type Choose = (held: Statement[], events: Event[]) => Statement;

const run = async (fns: Call[], names: string[], choose: Choose | undefined, serial?: number[]): Promise<Run> => {
  await snapshot.reset(rows);
  startCalls(fns.length);
  counters = fns.map(() => 0);
  const startedAt = Date.now();
  const results: string[] = fns.map(() => "aborted");
  const aborted: number[] = [];
  const trace: string[] = [];
  const events: Event[] = [];
  const transactions = new Map<number, Footprint>();
  openings.clear();
  let broken: string | undefined;
  const start = (index: number) =>
    currentCall.run(index, () => {
      void (async () => fns[index]())().then(
        async (value) => {
          if (value instanceof Response) value = { status: value.status, body: await value.clone().text() };
          results[index] = show(value);
          trace.push(`     ${LETTERS[index]}  returns ${results[index]}`);
        },
        (error) => {
          const code = getCode(error);
          if (allowed.has(code)) aborted.push(index);
          results[index] = allowed.has(code) ? "aborted" : `throws ${code}`;
          trace.push(`     ${LETTERS[index]}  throws ${error?.cause?.message ?? error?.message ?? error}`);
        },
      ).finally(() => (states[index].isSettled = true));
    });
  const step = async (statement: Statement) => {
    statementCount++;
    const number = String(events.length + 1).padStart(3);
    const line = trace.push(`${number}  ${LETTERS[statement.call]}  ${label(statement)}`) - 1;
    const earlier = states.flatMap((state) => state.sent);
    statement.send();
    await settle(names);
    if (states[statement.call].sent.includes(statement)) trace[line] += "   [waits for a lock]";
    else if (statement.outcome) trace[line] += `   -> ${statement.outcome}`;
    for (const other of earlier) {
      if (!states[other.call].sent.includes(other)) trace.push(`     ${LETTERS[other.call]}  continues${other.outcome ? ` -> ${other.outcome}` : ""}`);
    }
    const own = getFootprint(catalog, statement.text);
    const opening = openings.get(statement.pid);
    const isEnd = /^\s*(commit|end|rollback|abort)\b/i.test(statement.text);
    const all = isEnd ? (transactions.get(statement.pid) ?? new Map()) : merge(transactions.get(statement.pid) ?? new Map(), own);
    const isReadCommitted = (/isolation\s+level\s+([a-z ]+)/i.exec(opening ?? "")?.[1] ?? isolation).trim().toLowerCase().startsWith("read ");
    let footprint = own;
    // Later snapshots keep every table of the first statement in view, so there is nothing to skip.
    if (!isReadCommitted) footprint = undefined;
    // Ending a transaction shows its writes and lets go of its locks. What it only read doesn't matter.
    else if (isEnd) footprint = all && new Map([...all].filter(([, access]) => access !== "read"));
    else if (opening !== undefined && statement.outcome?.startsWith("fails")) footprint = all;
    if (isEnd) {
      transactions.delete(statement.pid);
      openings.delete(statement.pid);
    } else if (opening !== undefined) transactions.set(statement.pid, all);
    const isWrite = footprint === undefined || [...footprint.values()].includes("write");
    events.push({
      key: statement.key, call: statement.call, text: statement.text, footprint, publishes: isWrite && (isEnd || opening === undefined),
      woke: earlier.filter((other) => !states[other.call].sent.includes(other)).map((other) => other.call),
    });
    for (const [name, text] of Object.entries(check.invariants ?? {})) {
      const { rows: found } = await monitor.query(text);
      if (Object.values(found[0] ?? {})[0] !== true) broken ??= name;
    }
  };
  if (serial) {
    for (const index of serial) {
      startCalls(0);
      states.length = 0;
      states.push(...fns.map(() => ({ busy: 0, held: [], sent: [], isSettled: true, count: 0 })));
      states[index].isSettled = false;
      start(index);
      await settle(names);
      for (let next = states[index].held[0]; next !== undefined; next = states[index].held[0]) await step(next);
      if (!states[index].isSettled) throw new NotChecked(`${names[index]} waits for itself.`);
    }
  } else {
    for (const index of fns.keys()) start(index);
    await settle(names);
    for (;;) {
      const held = states.flatMap((state) => state.held);
      if (held.length === 0) {
        if (states.every((state) => state.isSettled)) break;
        // Only a deadlock or a lock timeout can go on from here.
        throw new NotChecked("Every call waits for a lock.");
      }
      if (events.length > 300) throw new NotChecked("A run took more than 300 statements.");
      await step(choose!(held, events));
    }
  }
  rows = await snapshot.read();
  const kept = results.map((result, index) => (aborted.includes(index) ? "aborted" : result));
  return { events, outcome: describeOutcome(snapshot, kept, rows, startedAt, randomPlaces), results: kept, rows, trace, aborted, broken };
};

/** Where the calls being checked leave random strings. */
let randomPlaces = new Set<string>();

const permute = (items: number[]): number[][] =>
  items.length < 2 ? [items] : items.flatMap((item, index) => permute(items.toSpliced(index, 1)).map((rest) => [item, ...rest]));

const search = async (names: string[]): Promise<Report> => {
  const startedAt = performance.now();
  const [statementsBefore, waitsBefore] = [statementCount, waits];
  let runs = 0;
  const fns = names.map((name) => check.calls[name]);
  const alone = names.map(() => new Set<string>());
  const finish = (verdict: Report["verdict"], more: Partial<Report> = {}): Report => ({
    verdict, names, runs, statements: statementCount - statementsBefore, waits: waits - waitsBefore, milliseconds: Math.round(performance.now() - startedAt), alone: alone.map((results) => [...results].join(" or ")), ...more,
  });
  // What each order of running the calls one at a time gives, without the calls that Postgres may tell to try again.
  const serial = new Map<string, Set<string>>();
  const getSerial = async (aborted: number[]) => {
    const key = [...aborted].sort().join();
    let outcomes = serial.get(key);
    if (outcomes === undefined) {
      outcomes = new Set();
      for (const order of permute([...fns.keys()].filter((index) => !aborted.includes(index)))) {
        const used = fns.map((fn, index) => (aborted.includes(index) ? () => "aborted" : fn));
        const result = await run(used, names, undefined, order);
        for (const index of order) alone[index].add(result.results[index]);
        const again = await run(used, names, undefined, order);
        const found = findRandom(result, again).filter((place) => !randomPlaces.has(place));
        if (found.length > 0) {
          // Outcomes are only comparable when they hide the same places, so start over.
          for (const place of found) randomPlaces.add(place);
          throw new MoreRandom();
        }
        outcomes.add(result.outcome);
        if (result.broken) throw new NotChecked(`The invariant ${result.broken} fails without any concurrency, in ${names.join(" then ")}.`);
      }
      serial.set(key, outcomes);
    }
    return outcomes;
  };
  await getSerial([]);

  interface Node {
    held: string[];
    signature: string;
    chosen: string;
    /** Statements to try here, and those tried, with what they touched. */
    todo: Set<string>;
    done: Map<string, Footprint>;
    /** Statements that another branch tried first, and that nothing since then could have affected. */
    asleep: Map<string, Footprint>;
  }

  /** Tries the orders. Returns the outcomes that it saw, or a report when it stops early. */
  const explore = async (isReduced: boolean, stopsAtRace: boolean): Promise<Set<string> | Report> => {
    const outcomes = new Set<string>();
    const hasInvariants = Object.keys(check.invariants ?? {}).length > 0;
    const areDependent = (left: Event, right: Event) =>
      left.call === right.call || canAffect(left.footprint, right.footprint) || (hasInvariants && left.publishes && right.publishes);
    const stack: Node[] = [];
    let limit = job.maxRuns;
    for (;;) {
      if (limit-- <= 0) return finish("incomplete");
      let result: Run;
      let isRedundant: boolean;
      for (let attempt = 0; ; attempt++) {
        runs++;
        const known = stack.length;
        let hasDiverged = false;
        isRedundant = false;
        result = await run(fns, names, (held, events) => {
          const depth = events.length;
          const signature = held.map((statement) => `${statement.key} ${statement.text}`).join("\n");
          if (isRedundant || hasDiverged) return held[0];
          if (depth < known) {
            const found = held.find((statement) => statement.key === stack[depth].chosen);
            if (found !== undefined && signature === stack[depth].signature) return found;
            hasDiverged = true;
            return held[0];
          }
          const asleep = new Map<string, Footprint>();
          const parent = stack.at(-1);
          const event = events.at(-1);
          if (isReduced && parent !== undefined && event !== undefined) {
            for (const [key, footprint] of [...parent.asleep, ...parent.done]) {
              if (Number(key.split(":")[0]) === event.call || !held.some((statement) => statement.key === key)) continue;
              if (event.woke.length === 0 && !canAffect(footprint, event.footprint) && !(hasInvariants && event.publishes)) asleep.set(key, footprint);
            }
          }
          const chosen = held.find((statement) => !asleep.has(statement.key));
          if (chosen === undefined) {
            isRedundant = true;
            return held[0];
          }
          const keys = held.map((statement) => statement.key);
          stack.push({ held: keys, signature, chosen: chosen.key, todo: new Set(isReduced ? [chosen.key] : keys), done: new Map(), asleep });
          return chosen;
        });
        if (!hasDiverged) break;
        // The same choices must lead to the same statements. Otherwise the search would skip orders.
        if (attempt === 3) throw new NotChecked("The code does not send the same statements when it runs again in the same order.");
      }
      const { events } = result;
      if (stopsAtRace && result.broken) return finish("invariant", { message: result.broken, trace: result.trace });
      if (stopsAtRace && !(await getSerial(result.aborted)).has(result.outcome)) return finish("race", { trace: result.trace });
      outcomes.add(`${result.broken ?? ""} ${result.outcome}`);

      if (isReduced) {
        // For each two neighbours that can affect each other, also try the later one first.
        const before: Set<number>[] = [];
        for (const [index, event] of events.entries()) {
          const earlier = new Set<number>();
          for (let other = index - 1; other >= 0; other--) {
            const isDependent = areDependent(events[other], event);
            if (!isDependent && !events[other].woke.includes(event.call)) continue;
            const isNeighbour = !earlier.has(other);
            for (const item of before[other]) earlier.add(item);
            earlier.add(other);
            const node = stack[other];
            if (!isNeighbour || !isDependent || node === undefined) continue;
            if (events[other].call === event.call && !node.held.includes(event.key)) continue;
            const candidates = node.held.filter((key) => {
              const position = events.findIndex((item) => item.key === key);
              return key === event.key || (position > other && position < index && (earlier.has(position) || events[position].call === event.call));
            });
            const [candidate] = candidates.includes(event.key) ? [event.key] : candidates;
            for (const key of candidate === undefined ? node.held : [candidate]) node.todo.add(key);
          }
          before.push(earlier);
        }
      }
      for (;;) {
        const node = stack.at(-1);
        if (node === undefined) return outcomes;
        if (!node.done.has(node.chosen)) node.done.set(node.chosen, events[stack.length - 1].footprint);
        const next = [...node.todo].find((key) => !node.done.has(key) && !node.asleep.has(key));
        if (next !== undefined) {
          node.chosen = next;
          break;
        }
        stack.pop();
      }
    }
  };

  if (job.mode === "compare") {
    const full = await explore(false, false);
    const fullRuns = runs;
    const reduced = await explore(true, false);
    if (!(full instanceof Set) || !(reduced instanceof Set)) return finish("incomplete");
    const isSame = full.size === reduced.size && [...full].every((outcome) => reduced.has(outcome));
    return finish(isSame ? "pass" : "not checked", { message: `${isSame ? "SAME" : "DIFFERENT"}: ${full.size} outcomes in ${fullRuns} orders, ${reduced.size} in ${runs - fullRuns}` });
  }
  const outcomes = await explore(job.mode === "reduced", true);
  return outcomes instanceof Set ? finish("pass") : outcomes;
};

const names = Object.keys(check.calls);
const combine = (size: number, from = 0): string[][] =>
  size === 0 ? [[]] : names.slice(from).flatMap((name, index) => combine(size - 1, from + index).map((rest) => [name, ...rest]));

const groups =
  job.only === "same" ? names.map((name) => Array.from({ length: job.concurrency }, () => name))
  : job.only !== "" ? job.only.split(";").map((group) => group.split(","))
  : combine(job.concurrency);
for (const [index, group] of groups.entries()) {
  if (index % job.shards !== job.shard) continue;
  try {
    randomPlaces = new Set();
    for (;;) {
      try {
        await report(await search(group));
        break;
      } catch (error) {
        if (!(error instanceof MoreRandom)) throw error;
      }
    }
  } catch (error) {
    if (!(error instanceof NotChecked)) throw error;
    await report({ verdict: "not checked", names: group, message: error.message, runs: 0, statements: 0, waits: 0, milliseconds: 0 });
    // Calls may still be running, so nothing after this can be trusted.
    process.exit(2);
  }
}
await report({ done: true });
process.exit(0);
