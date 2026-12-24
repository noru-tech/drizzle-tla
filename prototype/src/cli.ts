// node src/cli.ts <check file> [--replace file=other]... [--stub module]... [--env NAME] [--calls 2] [--workers 1] [--max-runs 20000]
import { type ChildProcess, fork } from "node:child_process";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { parseArgs } from "node:util";
import { build } from "esbuild";
import pg from "pg";
import { startServer } from "./server.ts";
import type { Job, Report } from "./search.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    replace: { type: "string", multiple: true, default: [] },
    stub: { type: "string", multiple: true, default: [] },
    env: { type: "string", default: "DATABASE_URL" },
    calls: { type: "string", default: "2" },
    workers: { type: "string", default: "1" },
    "max-runs": { type: "string", default: "20000" },
    server: { type: "string" },
    mode: { type: "string", default: "reduced" },
    show: { type: "boolean", default: false },
    only: { type: "string", default: "" },
  },
});
const file = path.resolve(positionals[0]);
const appRequire = createRequire(file);
/** The copies of pg that the app and its drizzle-orm load. */
const findPg = () => {
  const requires = [appRequire, createRequire(appRequire.resolve("drizzle-orm"))];
  return [...new Set(requires.flatMap((require) => { try { return [require.resolve("pg")]; } catch { return []; } }))];
};
const replacements = new Map(values.replace.map((pair): [string, string] => {
    // The first part is a file, or the name of a package such as next/headers.
    const [from, to] = pair.split("=");
    return [/^[./]/.test(from) ? path.resolve(from) : from, path.resolve(to)];
  }));
const folder = path.join(path.dirname(file), "node_modules", ".drizzle-tla", String(process.pid));
mkdirSync(folder, { recursive: true });
const bundle = path.join(folder, "check.mjs");
const startedAt = performance.now();
let server: Awaited<ReturnType<typeof startServer>> | undefined;
let admin: pg.Client | undefined;
const databases: string[] = [];
const children: ChildProcess[] = [];
let status = 2;
let isStopping = false;
/** Ends everything this command started. Runs once, whether the checks end or a signal does. */
const cleanUp = async () => {
  if (isStopping) return;
  isStopping = true;
  for (const child of children) child.kill("SIGKILL");
  // A server of our own goes away with its databases.
  if (server === undefined) for (const name of databases) await admin?.query(`drop database if exists ${name} with (force)`);
  await server?.stop();
  rmSync(folder, { recursive: true, force: true });
};
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    // What the checks still do fails once the server is gone, and says nothing.
    process.on("uncaughtException", () => {});
    process.on("unhandledRejection", () => {});
    void cleanUp().finally(() => process.exit(2));
  });
}
try {
  await build({
    entryPoints: [file], outfile: bundle, bundle: true, platform: "node", format: "esm", mainFields: ["main"], conditions: [], sourcemap: "inline", logLevel: "error", jsx: "automatic", loader: { ".sql": "text" },
    banner: { js: `import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);` },
    plugins: [{
      name: "drizzle-tla",
      setup(context) {
        context.onResolve({ filter: /.*/ }, async (request) => {
          if (replacements.has(request.path)) return { path: replacements.get(request.path) };
          if (values.stub.includes(request.path)) return { path: request.path, namespace: "stub" };
          if (request.pluginData === "seen") return undefined;
          const { importer, namespace, resolveDir, kind } = request;
          const found = await context.resolve(request.path, { importer, namespace, resolveDir, kind, pluginData: "seen" });
          const replacement = replacements.get(found.path);
          if (replacement !== undefined) return { path: replacement };
          if (found.errors.length > 0 || found.external) return undefined;
          // Installed packages load as they are. Links to packages of the same repository lead out of node_modules.
          return found.path.includes("/node_modules/") ? { path: found.path, external: true } : found;
        });
        context.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: "const stub = new Proxy(function () {}, { get: (_t, key) => (key === 'then' || key === '__esModule' || typeof key === 'symbol' ? undefined : stub), apply: () => stub }); module.exports = stub;", loader: "js" }));
      },
    }],
  });
  if (values.server === undefined) server = await startServer();
  const adminUrl = values.server ?? server!.url;
  admin = new pg.Client(adminUrl);
  // The server ends its connections when it stops.
  admin.on("error", () => {});
  await admin.connect();
  const started = performance.now();
  const shards = Number(values.workers);
  const reports: Report[] = [];
  const TITLES = { pass: "PASS", race: "RACE", invariant: "BROKEN INVARIANT", incomplete: "INCOMPLETE", "not checked": "NOT CHECKED" };
  const show = (report: Report) => {
    reports.push(report);
    console.log(`${TITLES[report.verdict]}  ${report.names.join("  |  ")}  (${report.runs} orders, ${report.statements} statements, ${report.waits} waits, ${report.milliseconds} ms)`);
    for (const [index, result] of (report.alone ?? []).entries()) {
      if (values.show || /^throws (?!.* or )/.test(result)) console.log(`  ${report.names[index]} alone: ${result.slice(0, 160)}`);
    }
    if (report.message) console.log(`  ${report.message}`);
    for (const line of report.trace ?? []) console.log(`  ${line}`);
  };
  await Promise.all(
    Array.from({ length: shards }, async (_item, shard) => {
      const name = `drizzle_tla_run_${process.pid}_${shard}`;
      await admin!.query(`create database ${name} template template0`);
      databases.push(name);
      for (const setting of ["deadlock_timeout = '1ms'", "timezone = 'UTC'", "synchronous_commit = off"]) {
        await admin!.query(`alter database ${name} set ${setting}`);
      }
      const url = new URL(adminUrl);
      url.pathname = name;
      const child = fork(path.join(import.meta.dirname, "search.ts"), [], {
        cwd: path.dirname(file),
        env: { PATH: process.env.PATH, NODE_ENV: "test", TZ: "UTC", [values.env]: url.href },
        // The app can't write files or start programs.
        execArgv: ["--permission", "--allow-fs-read=*", ...(process.allowedNodeEnvironmentFlags.has("--allow-net") ? ["--allow-net"] : []), "--allow-addons", "--enable-source-maps", "--disable-warning=ExperimentalWarning", "--no-deprecation", "--disable-warning=SecurityWarning"],
        serialization: "json",
      });
      const job: Job = {
        url: url.href, bundle, pg: findPg(), concurrency: Number(values.calls), maxRuns: Number(values["max-runs"]), only: values.only, mode: values.mode as Job["mode"], shard, shards, source: readFileSync(file, "utf8"),
      };
      children.push(child);
      child.send(job);
      let isDone = false;
      child.on("message", (message: Report | { done: true }) => ("done" in message ? (isDone = true) : show(message)));
      await new Promise<void>((resolve) => child.once("exit", () => resolve()));
      if (!isDone && !reports.some((report) => report.verdict === "not checked")) {
        show({ verdict: "not checked", names: [], message: "The search ended early.", runs: 0, statements: 0, waits: 0, milliseconds: 0 });
      }
    }),
  );
  status = reports.some((r) => r.verdict === "race" || r.verdict === "invariant") ? 1 : reports.length > 0 && reports.every((r) => r.verdict === "pass") ? 0 : 2;
  console.log(`\nSearch ${Math.round(performance.now() - started)} ms, everything ${Math.round(performance.now() - startedAt)} ms.`);
} finally {
  if (isStopping) await new Promise(() => {});
  if (server === undefined) await cleanUp();
  await admin?.end();
  await cleanUp();
}
process.exitCode = status;
