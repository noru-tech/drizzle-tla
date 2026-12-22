#!/usr/bin/env node
import { spawn } from "node:child_process";
import { existsSync, realpathSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getReport } from "./report.ts";

const USAGE = `Usage: drizzle-tla check <directory> [--replace <file>=<model>]... [--raw] [--workers <count>]

Runs the async functions that the directory's files export, at most two calls of each at once,
in every order their SQL statements can take.

  --replace <file>=<model>
                     Load the second file wherever the code imports the first,
                     such as src/db.ts=model/db.ts
  --raw              Print tla-ts's own output
  --workers <count>  Search with this many worker threads

Exit status: 0 no race found, 1 a race or a broken invariant, 2 the check could not cover the code
`;

const main = async (args: string[]): Promise<number> => {
  let directory: string | undefined;
  let isRaw = false;
  const options: string[] = [];
  const replacements: [string, string][] = [];
  const [command, ...rest] = args;
  if (command === undefined || command === "--help" || command === "-h") {
    console.log(USAGE);
    return command === undefined ? 2 : 0;
  }
  for (let index = 0; index < rest.length; index++) {
    const argument = rest[index];
    if (argument === "--raw") isRaw = true;
    else if (argument === "--workers" && /^\d+$/.test(rest[index + 1] ?? "")) options.push("-workers", rest[++index]);
    else if (argument === "--replace" && (rest[index + 1] ?? "").includes("=")) {
      const [file, model] = rest[++index].split("=");
      const missing = [file, model].find((path) => !existsSync(path));
      if (missing !== undefined) {
        console.error(`--replace names ${missing}, which does not exist`);
        return 2;
      }
      replacements.push([realpathSync(file), realpathSync(model)]);
    } else if (directory === undefined && !argument.startsWith("-")) directory = argument;
    else {
      console.error(`Unknown argument: ${argument}\n\n${USAGE}`);
      return 2;
    }
  }
  if (command !== "check" || directory === undefined) {
    console.error(USAGE);
    return 2;
  }
  if (!existsSync(directory) || !statSync(directory).isDirectory()) {
    console.error(`${directory} is not a directory`);
    return 2;
  }
  const tla = join(dirname(createRequire(import.meta.url).resolve("tla-ts/package.json")), "dist", "cli.js");
  const run = async (loaded: [string, string][]) => {
    const child = spawn(
      process.execPath,
      ["--import", new URL("./replace.js", import.meta.url).href, tla, directory, "-noTE", ...options],
      { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, DRIZZLE_TLA_REPLACE: JSON.stringify(loaded) } },
    );
    let output = "";
    let errors = "";
    child.stdout.setEncoding("utf8").on("data", (text: string) => {
      output += text;
      if (isRaw) process.stdout.write(text);
    });
    child.stderr.setEncoding("utf8").on("data", (text: string) => {
      errors += text;
      if (isRaw) process.stderr.write(text);
    });
    const status = await new Promise<number>((resolve, reject) => {
      child.on("error", reject);
      child.on("close", (code) => resolve(code ?? 255));
    });
    return getReport(status, output, errors);
  };
  let report = await run(replacements);
  if (report.isUncertain) {
    console.error("Found a violation. Searching again for a trace that shows which call sent each statement...");
    // Search again with labels that tell equal statements apart, and show that trace if it is the clearer one.
    const getPath = (name: string) => realpathSync(fileURLToPath(new URL(name, import.meta.url)));
    const second = await run([...replacements, [getPath("./labels.js"), getPath("./labels-numbered.js")]]);
    if (second.status === 1 && !second.isUncertain) report = second;
  }
  console.log(isRaw ? `\n${report.text}` : report.text);
  return report.status;
};

process.exitCode = await main(process.argv.slice(2));
