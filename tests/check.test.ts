import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { describe, it } from "node:test";

const check = async (directory: string) => {
  const example = directory.split("/").slice(0, 2).join("/");
  const replace = existsSync(`${example}/model/db.ts`) ? ["--replace", `${example}/src/db.ts=${example}/model/db.ts`] : [];
  const child = spawn(process.execPath, ["dist/cli.js", "check", directory, ...replace]);
  let output = "";
  child.stdout.on("data", (text) => (output += text));
  let errors = "";
  child.stderr.on("data", (text) => (errors += text));
  const status = await new Promise<number | null>((resolve) => child.on("close", resolve));
  return { status, output, errors };
};

const CASES: [directory: string, status: number, ...expected: RegExp[]][] = [
  ["examples/write-skew/checks/fixed", 0, /^PASS/],
  ["examples/write-skew/checks/broken", 1, /^BROKEN INVARIANT: doctors\.someoneIsOnCall/],
  ["examples/oversell/checks/broken", 1, /^RACE/, /B waits for a lock/, /-> A returns true[^]*-> B returns true/],
  ["examples/oversell/checks/fixed", 0, /^PASS/],
  ["examples/signup/checks/broken", 1, /^RACE/, /B throws Failed query: insert into "users"/],
  ["examples/signup/checks/fixed", 0, /^PASS/],
  ["tests/fixtures/mixed", 0, /^PASS/],
  ["tests/fixtures/cascade", 0, /^PASS/],
  [
    "tests/fixtures/deadlock",
    1,
    /^RACE/,
    /A {2}update .* = 1\n.*B {2}update .* = 2\n.*B {2}update .* = 1\n.*B waits for a lock\n.*A {2}update .* = 2\n.*A throws|A {2}update .* = 1\n.*B {2}update .* = 2\n.*A {2}update .* = 2\n.*A waits for a lock\n.*B {2}update .* = 1\n.*B throws/,
  ],
  ["tests/fixtures/progress", 1, /^BROKEN INVARIANT: index\.neverPaid/],
  ["tests/fixtures/swallowed", 2, /^NOT CHECKED: drizzle-tla does not support .*pg_advisory_xact_lock/],
  ["tests/fixtures/isolation", 2, /^NOT CHECKED: drizzle-tla does not support the isolation level serializable/],
  ["tests/fixtures/skipped", 2, /^NOT CHECKED: tla-ts skipped/, /index\.pay|calls no .*pay/],
];

describe("drizzle-tla check", { concurrency: 3 }, () => {
  for (const [directory, status, ...expected] of CASES) {
    it(`exits with ${status} for ${directory}`, async () => {
      const result = await check(directory);
      assert.equal(result.status, status, result.output + result.errors);
      for (const pattern of expected) assert.match(result.output, pattern);
    });
  }
});
