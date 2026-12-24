// Starts a temporary Postgres from the binaries that embedded-postgres ships.
import { execFileSync, spawn } from "node:child_process";
import { chownSync, cpSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import pg from "pg";

const getFreePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer().once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });

export interface Server {
  url: string;
  stop: () => Promise<void>;
}

export const startServer = async (): Promise<Server> => {
  let binaries: { initdb: string; postgres: string } = await import(
    `@embedded-postgres/${process.platform === "win32" ? "windows" : process.platform}-${process.arch}`
  );
  const directory = mkdtempSync(path.join(os.tmpdir(), "drizzle-tla-"));
  // Postgres refuses to run as root, so a root user (as in many containers) hands it to an unprivileged one.
  const isRoot = process.getuid?.() === 0;
  const user = isRoot ? { uid: Number(execFileSync("id", ["-u", "nobody"])), gid: Number(execFileSync("id", ["-g", "nobody"])) } : {};
  if (isRoot) chownSync(directory, user.uid!, user.gid!);
  try {
    execFileSync(binaries.postgres, ["--version"], { ...user, cwd: directory, stdio: "pipe" });
  } catch {
    // That user can't read a project under /root, for example.
    const native = path.join(directory, "native");
    cpSync(path.dirname(path.dirname(binaries.postgres)), native, { recursive: true, verbatimSymlinks: true });
    binaries = { initdb: path.join(native, "bin", "initdb"), postgres: path.join(native, "bin", "postgres") };
  }
  const data = path.join(directory, "data");
  try {
    execFileSync(binaries.initdb, ["-D", data, "-U", "postgres", "-A", "trust", "-E", "UTF8", "--locale=C", "--no-sync"], { ...user, cwd: directory, stdio: "pipe" });
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
  const port = await getFreePort();
  const settings = [
    "listen_addresses=127.0.0.1", "unix_socket_directories=", "fsync=off", "full_page_writes=off",
    "synchronous_commit=off", "autovacuum=off", "shared_buffers=64MB", "max_connections=200",
  ];
  const child = spawn(binaries.postgres, ["-D", data, "-p", String(port), ...settings.flatMap((s) => ["-c", s])], { ...user, cwd: directory, stdio: ["ignore", "ignore", "pipe"] });
  let log = "";
  child.stderr.on("data", (chunk) => (log = (log + chunk).slice(-4000)));
  const ended = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  const stop = async () => {
    child.kill("SIGINT");
    await ended;
    rmSync(directory, { recursive: true, force: true });
  };
  const url = `postgres://postgres@127.0.0.1:${port}/postgres`;
  for (let attempt = 0; ; attempt++) {
    const client = new pg.Client(url);
    try {
      await client.connect();
      await client.end();
      return { url, stop };
    } catch (error) {
      if (attempt > 200 || child.exitCode !== null) {
        await stop();
        throw new Error(`Postgres did not start: ${String(error)}\n${log}`);
      }
      await sleep(25);
    }
  }
};
