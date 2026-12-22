// Compares the model with real Postgres. Usage: node tests/conformance/compare.ts [part/parts]
// It connects as PGHOST, PGUSER and so on say, to the databases drizzle_tla_1, drizzle_tla_2, ..., which it drops and creates.
import pg from "pg";
import { accountPrograms, userPrograms } from "./programs.ts";
import { getPairs, getTriples, PostgresRunner, runModel, type Schedule } from "./run.ts";

const WORKERS = Number(process.env.WORKERS ?? 8);
const [part, parts] = (process.argv[2] ?? "1/1").split("/").map(Number);
const isInPart = (_schedule: unknown, index: number) => index % parts === part - 1;
const pairs = [...getPairs(accountPrograms), ...getPairs(userPrograms)].filter(isInPart);
const triples = [
  ...getTriples(["read for update, set", "read for share, add", "conditional charge", "delete", "upsert 1", "take richest, skip locked"], accountPrograms),
  ...getTriples(["sign up c", "sign up c or nothing", "sign up c, roll back", "delete user 2", "post by 2"], userPrograms),
].map((schedule) => ({ ...schedule, isFlexible: true }));

/** Compares one run, and returns what differs. */
interface Case {
  schedule: Schedule;
  expected: string[];
  compare: (actual: string[]) => string | undefined;
}
const cases: Case[] = [];

// Two sessions: each step must return, block and wake as in Postgres.
for (const schedule of pairs) {
  const expected = await runModel(schedule);
  if (expected === undefined) continue;
  cases.push({
    schedule,
    expected,
    compare: (actual) => {
      const position = expected.findIndex((line, index) => line !== actual[index]);
      if (position === -1) return undefined;
      return `${actual.slice(0, position).map((line) => `    ${line}\n`).join("")}  model    ${expected[position]}\n  postgres ${actual[position]}`;
    },
  });
}
const pairCount = cases.length;

// Three sessions: Postgres lets waiters race and picks a deadlock's victim by timing, so the model can't predict a run.
// What a model check needs is that the model reaches every outcome that Postgres does, in some order of the same steps.
const outcomes = new Map<string, Set<string>>();
for (const schedule of triples) {
  const outcome = JSON.stringify(await runModel(schedule));
  outcomes.set(schedule.name, (outcomes.get(schedule.name) ?? new Set()).add(outcome));
}
let knownGaps = 0;
const reached = new Map<string, Set<string>>();
for (const schedule of triples.filter(isInPart)) {
  cases.push({
    schedule,
    expected: [],
    compare: (actual) => {
      const outcome = JSON.stringify(actual);
      reached.set(schedule.name, (reached.get(schedule.name) ?? new Set()).add(outcome));
      if (outcomes.get(schedule.name)!.has(outcome)) return undefined;
      // The model runs a statement in one piece between its lock waits. Postgres can let two inserts pass the check of
      // ON CONFLICT (email) together, and then one fails on the primary key, which the conflict target leaves out.
      const isKnownGap = schedule.programs.some(
        (program, session) =>
          program.some((step) => typeof step !== "string" && step.sql.includes("on conflict (")) &&
          actual[session].includes("error 23505 users_pkey"),
      );
      if (isKnownGap) {
        knownGaps += 1;
        return undefined;
      }
      return `  the model never reaches this outcome:\n${actual.map((line) => `    ${line}\n`).join("")}`;
    },
  });
}

const admin = new pg.Client({ database: "postgres" });
await admin.connect();
const databases = Array.from({ length: WORKERS }, (_value, index) => `${process.env.PREFIX ?? "drizzle_tla"}_${index + 1}`);
for (const database of databases) {
  await admin.query(`drop database if exists ${database}`);
  await admin.query(`create database ${database}`);
}
const { rows } = await admin.query("show server_version");
await admin.end();

let at = 0;
const differences: string[] = [];
await Promise.all(
  databases.map(async (database) => {
    const runner = new PostgresRunner({ database });
    await runner.open(3);
    while (at < cases.length) {
      const { schedule, compare } = cases[at++];
      const difference = compare(await runner.run(schedule));
      if (difference !== undefined) differences.push(`${schedule.name}  order ${schedule.order.join("")}\n${difference}`);
    }
    await runner.close();
  }),
);
const count = (sets: Map<string, Set<string>>) => [...sets.values()].reduce((sum, set) => sum + set.size, 0);
const waits = cases.filter(({ expected }) => expected.some((line) => line.includes("(blocked"))).length;
if (differences.length > 0) console.log(`${differences.slice(0, Number(process.env.SHOWN ?? 12)).join("\n\n")}\n`);
console.log(`Postgres ${rows[0].server_version}
${pairCount} two-session schedules compared step by step, ${waits} with a lock wait
${cases.length - pairCount} three-session schedules compared by outcome: Postgres reached ${count(reached)}, the model ${count(outcomes)}
${knownGaps} hit the known gap with ON CONFLICT and a second unique index
${differences.length} differ`);
process.exit(differences.length === 0 ? 0 : 1);
