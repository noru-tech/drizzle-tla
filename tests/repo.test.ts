// Checks the claims that the README, SECURITY.md and CONTRIBUTING.md make about this repository.
import assert from "node:assert/strict";
import { existsSync, globSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { it } from "node:test";

const read = (path: string) => readFileSync(path, "utf8");
const manifest = JSON.parse(read("package.json")) as {
  version: string;
  dependencies: Record<string, string>;
  files: string[];
};
const workflows = globSync(".github/workflows/*.yml");

it("pins every action to a commit", () => {
  assert.ok(workflows.length > 0);
  for (const path of workflows) {
    for (const [, action] of read(path).matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)) {
      assert.match(action, /@[0-9a-f]{40}$/, `${path}: ${action}`);
    }
  }
});

it("gives workflows read-only permissions at the top", () => {
  for (const path of workflows) assert.match(read(path), /^permissions:\n  contents: read\n(?! )/m, path);
});

it("has tla-ts as its only dependency, at an exact version", () => {
  assert.deepEqual(Object.keys(manifest.dependencies), ["tla-ts"]);
  assert.match(manifest.dependencies["tla-ts"], /^\d+\.\d+\.\d+$/);
});

it("publishes only the build, so not the script that drops databases", () => assert.deepEqual(manifest.files, ["dist"]));

it("makes no network request of its own", () => {
  for (const path of globSync("src/**/*.ts")) {
    assert.doesNotMatch(read(path), /\bfetch\(|["'](node:)?(https?|http2|net|tls|dgram)["']|WebSocket/, path);
  }
});

it("links only to files that exist", () => {
  for (const path of ["*.md", "docs/*.md"].flatMap((pattern) => globSync(pattern))) {
    for (const [, target] of read(path).matchAll(/\]\((?!https?:|#|mailto:)([^)#\s]+)/g)) {
      assert.ok(existsSync(join(dirname(path), target)), `${path}: ${target}`);
    }
  }
});

it("describes this version in the changelog", () => {
  assert.match(read("CHANGELOG.md"), new RegExp(`^## ${manifest.version.replaceAll(".", "\\.")} — \\d{4}-\\d\\d-\\d\\d$`, "m"));
});
